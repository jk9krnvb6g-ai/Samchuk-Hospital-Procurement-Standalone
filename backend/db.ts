/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] ระบบจัดการฐานข้อมูลและเครื่องยนต์ออกเลขทะเบียนอัตโนมัติ (Database & Sequence Engine)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้ทำหน้าที่หลัก 4 ส่วนสำหรับฝั่ง Backend:
 * 1. เชื่อมต่อฐานข้อมูลแบบ Dual-Engine: รองรับทั้ง SQLite 3 (WAL Mode) และ MySQL/MariaDB
 * 2. จัดการธุรกรรมแบบปลอดภัย (Atomic Transaction ด้วย AsyncMutex) ป้องกันการออกเลขซ้ำ
 *    เมื่อเจ้าหน้าที่กดบันทึกพร้อมกันหลายเครื่อง (Zero Race Condition)
 * 3. สร้างและอัปเดตโครงสร้างตารางทั้ง 12 ตารางอัตโนมัติ (Safe Schema Migration)
 * 4. คำนวณและออกเลขทะเบียนราชการ 2 ระบบ:
 *    - Unified Master Sequence (เลขไทย): เลขคำขอ, เลขรายงานขอซื้อ/จ้าง, เลขใบตรวจรับ
 *    - Official Number (เลขอารบิก): เลขสั่งซื้อ (PO), เลขสั่งจ้าง (HO), เลขอ้างอิง (OTHER)
 */

import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  extractMasterSequencePrefix,
  formatMasterSequenceNumber,
  formatOfficialNumber,
  getFiscalYear,
  getFiscalYearDateRange,
  parseMasterSequenceNumber,
  parseOfficialRunningNumber,
  resolveWorkGroupPrefix,
  shouldIssueOfficialNumber,
} from '../src/shared/numbering';
import { RecordType } from '../src/types';

/**
 * โครงสร้างแถวข้อมูลทั่วไปที่ดึงมาจากฐานข้อมูล
 */
export interface DbRow {
  [key: string]: any;
}

/**
 * อินเทอร์เฟซสำหรับอ็อบเจกต์ Transaction ที่ส่งเข้าไปใน `withTransaction(async (tx) => ...)`
 * ช่วยให้โค้ดสามารถรันคำสั่ง SQL หลายคำสั่งต่อเนื่องกันแบบ Atomic (สำเร็จทั้งหมด หรือยกเลิกทั้งหมด)
 */
export interface DbTransaction {
  query<T = DbRow>(sql: string, params?: any[]): Promise<T[]>;
  execute(sql: string, params?: any[]): Promise<{ affectedRows: number }>;
}

/**
 * คลาส AsyncMutex (Asynchronous Mutual Exclusion Lock)
 * ใช้สำหรับจัดคิวการทำงานของ Transaction ในระดับโปรเซส Node.js ให้ทำงานทีละ 1 งานตามลำดับก่อน-หลัง
 * ประโยชน์: ป้องกันกรณีเจ้าหน้าที่ 2 เครื่องกดปุ่ม "บันทึก" ในเสี้ยววินาทีเดียวกันแล้วได้เลขทะเบียนซ้ำกัน
 */
class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.queue;
    this.queue = this.queue.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

// ตัวแปรล็อกคิวธุรกรรมกลางของระบบ
const txMutex = new AsyncMutex();

// ตัวแปรเก็บสถานะการเชื่อมต่อฐานข้อมูล
let sqliteDb: Database.Database | null = null;
let mysqlPool: mysql.Pool | null = null;
let activeEngine: 'mysql' | 'sqlite' = 'sqlite';
let dbInitialized = false;

/**
 * คืนค่าชนิดของฐานข้อมูลที่กำลังทำงานอยู่ในปัจจุบัน ('mysql' หรือ 'sqlite')
 */
export function getActiveDbEngine(): 'mysql' | 'sqlite' {
  return activeEngine;
}

/**
 * แปลงคำสั่ง SQL บางส่วนให้เข้ากันได้ระหว่างไวยากรณ์ MySQL และ SQLite
 * เช่น SQLite ไม่ใช้คำสั่ง `FOR UPDATE` ท้าย SELECT (เพราะล็อกด้วย `BEGIN IMMEDIATE` แล้ว)
 * และแปลง `INSERT IGNORE INTO` เป็น `INSERT OR IGNORE INTO`
 */
function normalizeSqlForSqlite(sql: string): string {
  return sql
    .replace(/\bFOR UPDATE\b/gi, '')
    .replace(/INSERT IGNORE INTO/gi, 'INSERT OR IGNORE INTO');
}

/**
 * ฟังก์ชันเริ่มต้นการเชื่อมต่อฐานข้อมูล (Database Initialization)
 * - หากตั้งค่า `PROCUREMENT_DB_ENGINE=mysql` ระบบจะเชื่อมต่อเข้ากับ MySQL Server
 * - หากไม่ได้ตั้งค่า หรือใช้งานแบบ Standalone ระบบจะใช้ฐานข้อมูล SQLite ที่โฟลเดอร์ `/data`
 */
export async function initDatabase(customSqlitePath?: string): Promise<void> {
  if (dbInitialized && !customSqlitePath) return;

  const requestedEngine = (process.env.PROCUREMENT_DB_ENGINE || '').toLowerCase();
  const isProd = process.env.NODE_ENV === 'production';

  // กรณีที่ 1: เชื่อมต่อฐานข้อมูล MySQL / MariaDB
  if (!customSqlitePath && requestedEngine === 'mysql' && process.env.PROCUREMENT_DB_HOST) {
    try {
      const pool = mysql.createPool({
        host: process.env.PROCUREMENT_DB_HOST,
        port: Number(process.env.PROCUREMENT_DB_PORT || 3306),
        user: process.env.PROCUREMENT_DB_USER || 'root',
        password: process.env.PROCUREMENT_DB_PASSWORD || '',
        database: process.env.PROCUREMENT_DB_NAME || 'procurement_standalone_test',
        waitForConnections: true,
        connectionLimit: 10,
        charset: 'utf8mb4',
        decimalNumbers: false,
      });
      const conn = await pool.getConnection();
      conn.release();
      mysqlPool = pool;
      activeEngine = 'mysql';
      dbInitialized = true;
      await runSafeMigrations();
      await seedInitialTestEnvironmentIfEmpty();
      await backfillOtherOfficialNumbersIfNeeded();
      return;
    } catch (err: any) {
      if (isProd && process.env.ALLOW_SQLITE_FALLBACK !== 'true') {
        throw new Error(
          `[FAIL-CLOSED] MySQL connection failed in production (${err?.message || 'unknown error'}). Refusing to use mock data.`
        );
      }
      console.warn(
        `[Database] MySQL at ${process.env.PROCUREMENT_DB_HOST} not reachable in sandbox; using persistent transactional SQLite database.`
      );
    }
  }

  // กรณีที่ 2: ใช้ฐานข้อมูล SQLite 3 (เปิดโหมด WAL เพื่อความเร็วและความปลอดภัยของข้อมูล)
  const dbFilePath =
    customSqlitePath ||
    process.env.PROCUREMENT_SQLITE_PATH ||
    path.resolve(process.cwd(), 'data', 'procurement_standalone_test.sqlite');

  if (dbFilePath !== ':memory:') {
    const dir = path.dirname(dbFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  sqliteDb = new Database(dbFilePath);
  sqliteDb.pragma('journal_mode = WAL'); // เปิด Write-Ahead Logging ให้พร้อมอ่าน-เขียนความเร็วสูง
  sqliteDb.pragma('foreign_keys = ON'); // บังคับตรวจสอบความสัมพันธ์ของ Foreign Key
  sqliteDb.pragma('busy_timeout = 5000'); // รอสูงสุด 5 วินาทีหากฐานข้อมูลกำลังเขียนอยู่
  activeEngine = 'sqlite';
  dbInitialized = true;

  await runSafeMigrations();
  await seedInitialTestEnvironmentIfEmpty();
  await backfillOtherOfficialNumbersIfNeeded();
}

/**
 * ฟังก์ชันรีเซ็ตฐานข้อมูลสำหรับการรันชุดทดสอบอัตโนมัติ (Automated Testing ใน `/tests`)
 */
export async function resetTestDatabase(sqlitePath = ':memory:'): Promise<void> {
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch (_) {
      // ข้ามกรณีปิดซ้ำ
    }
    sqliteDb = null;
  }
  dbInitialized = false;
  await initDatabase(sqlitePath);
}

/**
 * ฟังก์ชันดึงข้อมูลจากฐานข้อมูล (SELECT Query)
 * ใช้ Parameterized Query (`?`) เสมอเพื่อป้องกัน SQL Injection 100%
 */
export async function dbQuery<T = DbRow>(sql: string, params: any[] = []): Promise<T[]> {
  if (!dbInitialized) {
    await initDatabase();
  }
  if (activeEngine === 'mysql' && mysqlPool) {
    const [rows] = await mysqlPool.query(sql, params);
    return rows as T[];
  }
  if (!sqliteDb) throw new Error('Database not initialized');
  const stmt = sqliteDb.prepare(normalizeSqlForSqlite(sql));
  return stmt.all(...params) as T[];
}

/**
 * ฟังก์ชันสั่งเปลี่ยนแปลงข้อมูลในฐานข้อมูล (INSERT / UPDATE / DELETE)
 * คืนค่าจำนวนแถวที่ได้รับผลกระทบ (`affectedRows`)
 */
export async function dbExecute(
  sql: string,
  params: any[] = []
): Promise<{ affectedRows: number }> {
  if (!dbInitialized) {
    await initDatabase();
  }
  if (activeEngine === 'mysql' && mysqlPool) {
    const [res]: any = await mysqlPool.execute(sql, params);
    return { affectedRows: res?.affectedRows ?? 0 };
  }
  if (!sqliteDb) throw new Error('Database not initialized');
  const stmt = sqliteDb.prepare(normalizeSqlForSqlite(sql));
  const info = stmt.run(...params);
  return { affectedRows: info.changes };
}

/**
 * ฟังก์ชันรันชุดคำสั่ง SQL ภายใต้ Transaction เดียวกันแบบ Atomic
 * - ล็อกคิวด้วย `txMutex.runExclusive`
 * - หากเกิด Error ใดๆ ขึ้นกลางคัน ระบบจะสั่ง `ROLLBACK` ย้อนกลับข้อมูลทั้งหมดทันที
 */
export async function withTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (!dbInitialized) {
    await initDatabase();
  }

  return txMutex.runExclusive(async () => {
    if (activeEngine === 'mysql' && mysqlPool) {
      const conn = await mysqlPool.getConnection();
      try {
        await conn.beginTransaction();
        const tx: DbTransaction = {
          query: async <R = DbRow>(sql: string, params: any[] = []) => {
            const [rows] = await conn.query(sql, params);
            return rows as R[];
          },
          execute: async (sql: string, params: any[] = []) => {
            const [res]: any = await conn.execute(sql, params);
            return { affectedRows: res?.affectedRows ?? 0 };
          },
        };
        const result = await fn(tx);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }

    if (!sqliteDb) throw new Error('SQLite database not initialized');
    sqliteDb.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      const tx: DbTransaction = {
        query: async <R = DbRow>(sql: string, params: any[] = []) => {
          const stmt = sqliteDb!.prepare(normalizeSqlForSqlite(sql));
          return stmt.all(...params) as R[];
        },
        execute: async (sql: string, params: any[] = []) => {
          const stmt = sqliteDb!.prepare(normalizeSqlForSqlite(sql));
          const info = stmt.run(...params);
          return { affectedRows: info.changes };
        },
      };
      const result = await fn(tx);
      sqliteDb.exec('COMMIT');
      return result;
    } catch (err) {
      if (sqliteDb.inTransaction) {
        sqliteDb.exec('ROLLBACK');
      }
      throw err;
    }
  });
}

/**
 * ฟังก์ชันสร้างและตรวจสอบโครงสร้างตารางฐานข้อมูลทั้ง 12 ตาราง (Safe Schema Migrations)
 * ใช้ `CREATE TABLE IF NOT EXISTS` เพื่อไม่ให้กระทบข้อมูลเดิมที่มีอยู่แล้วเมื่ออัพเดทระบบ
 */
async function runSafeMigrations(): Promise<void> {
  const statements = [
    // 1. ตารางกลุ่มงานของโรงพยาบาล (เช่น กลุ่มงานบริหารทั่วไป -> ตัวย่อ บท / พด.)
    `CREATE TABLE IF NOT EXISTS work_groups (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      prefix VARCHAR(30) NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 2. ตารางฝ่าย/งาน (สังกัดภายใต้กลุ่มงาน และเก็บคำนำหน้าหนังสือ request_prefix)
    `CREATE TABLE IF NOT EXISTS departments (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      prefix VARCHAR(50) NULL,
      request_prefix VARCHAR(100) NULL,
      work_group_id VARCHAR(50) NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 3. ตารางหมวดพัสดุ (เช่น วัสดุ, ครุภัณฑ์, ที่ดินและสิ่งก่อสร้าง, จ้างเหมาบริการ)
    `CREATE TABLE IF NOT EXISTS procurement_categories (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      department_id VARCHAR(50) NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 4. ตารางผู้ใช้งานระบบและสถานะการอนุมัติสิทธิ์ (RBAC: ADMIN, USER, EXECUTIVE)
    `CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      username VARCHAR(100) NOT NULL UNIQUE,
      password VARCHAR(255) NOT NULL,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NULL,
      role VARCHAR(30) NOT NULL DEFAULT 'USER',
      department_id VARCHAR(50) NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      provider_id VARCHAR(100) NULL,
      position VARCHAR(150) NULL,
      license_no VARCHAR(100) NULL,
      approved_by VARCHAR(50) NULL,
      approved_at BIGINT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 5. ตารางหลัก: ทะเบียนคุมพัสดุ (PO / HO / OTHER)
    // สังเกตว่าคอลัมน์ amount เป็น DECIMAL(15, 2) NULL เพื่อแยกแยะ NULL ("ไม่ระบุจำนวนเงิน") ออกจาก 0.00 บาท
    `CREATE TABLE IF NOT EXISTS procurements (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      request_id VARCHAR(100) NOT NULL,
      request_date VARCHAR(20) NOT NULL,
      fiscal_year INTEGER NOT NULL,
      category VARCHAR(255) NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 1,
      amount DECIMAL(15, 2) NULL DEFAULT NULL,
      company VARCHAR(255) NULL,
      remarks TEXT NULL,
      official_number VARCHAR(100) NULL,
      type VARCHAR(30) NOT NULL DEFAULT 'PURCHASE',
      department_id VARCHAR(50) NULL,
      created_by VARCHAR(50) NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at BIGINT NULL,
      deleted_by VARCHAR(100) NULL,
      delete_reason TEXT NULL,
      is_locked INTEGER NOT NULL DEFAULT 0,
      locked_at BIGINT NULL,
      locked_by VARCHAR(100) NULL,
      lock_reason TEXT NULL
    )`,
    // 6. ตารางข้อมูลขั้นตอนที่ 2: รายงานขอซื้อ/ขอจ้าง (ผลพิจารณา)
    `CREATE TABLE IF NOT EXISTS considerations (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      procurement_id VARCHAR(50) NOT NULL UNIQUE,
      request_id VARCHAR(100) NOT NULL,
      consideration_number VARCHAR(100) NOT NULL,
      consideration_date VARCHAR(20) NOT NULL,
      created_by VARCHAR(50) NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 7. ตารางข้อมูลขั้นตอนที่ 3: การตรวจรับพัสดุ / ใบส่งของ
    `CREATE TABLE IF NOT EXISTS receivings (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      procurement_id VARCHAR(50) NOT NULL UNIQUE,
      request_id VARCHAR(100) NOT NULL,
      delivery_note_no VARCHAR(100) NOT NULL,
      receive_date VARCHAR(20) NOT NULL,
      created_by VARCHAR(50) NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    // 8. ตารางบันทึกประวัติการใช้งานและการแก้ไขข้อมูลรายฟิลด์ (Audit Trail)
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      timestamp BIGINT NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      user_name VARCHAR(255) NOT NULL,
      action VARCHAR(50) NOT NULL,
      record_id VARCHAR(50) NULL,
      request_id VARCHAR(100) NULL,
      details TEXT NOT NULL,
      changes TEXT NULL
    )`,
    // 9. ตารางเก็บตัวนับลำดับเลขทะเบียนปัจจุบัน (ป้องกันการนำเลขที่ถูกลบกลับมาใช้ซ้ำ)
    `CREATE TABLE IF NOT EXISTS document_sequences (
      scope_type VARCHAR(50) NOT NULL,
      fiscal_year INTEGER NOT NULL,
      scope_key VARCHAR(120) NOT NULL,
      current_seq INTEGER NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (scope_type, fiscal_year, scope_key)
    )`,
    // 10. ตารางเก็บเซสชันผู้ใช้งานฝั่งเซิร์ฟเวอร์ (เก็บเฉพาะค่า Hash ของ Token เพื่อความปลอดภัย)
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash VARCHAR(128) NOT NULL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      revoked_at BIGINT NULL,
      ip_address VARCHAR(64) NULL,
      user_agent VARCHAR(255) NULL
    )`,
    // 11. ตารางเก็บการตั้งค่าระบบและวงเงินงบประมาณประจำปี
    `CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at BIGINT NOT NULL,
      updated_by VARCHAR(50) NULL
    )`,
    // 12. ตารางเก็บประวัติการสำรองข้อมูลพร้อมรหัสตรวจสอบ SHA-256 Checksum
    `CREATE TABLE IF NOT EXISTS backup_history (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      filename VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL,
      created_by VARCHAR(100) NOT NULL,
      checksum_sha256 VARCHAR(64) NOT NULL,
      size_bytes BIGINT NOT NULL,
      record_counts TEXT NOT NULL,
      notes TEXT NULL
    )`,
    // ตารางควบคุมเวอร์ชันของ Schema Migration
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) NOT NULL PRIMARY KEY,
      applied_at BIGINT NOT NULL,
      checksum VARCHAR(64) NOT NULL
    )`,
  ];

  for (const stmt of statements) {
    if (activeEngine === 'mysql' && mysqlPool) {
      await mysqlPool.execute(stmt);
    } else if (sqliteDb) {
      sqliteDb.exec(stmt);
    }
  }

  const migrationVersion = '001_schema_init';
  const checksum = crypto.createHash('sha256').update(migrationVersion).digest('hex');
  if (activeEngine === 'mysql' && mysqlPool) {
    await mysqlPool.execute(
      `INSERT IGNORE INTO schema_migrations (version, applied_at, checksum) VALUES (?, ?, ?)`,
      [migrationVersion, Date.now(), checksum]
    );
  } else if (sqliteDb) {
    sqliteDb
      .prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, applied_at, checksum) VALUES (?, ?, ?)`
      )
      .run(migrationVersion, Date.now(), checksum);
  }
}

/**
 * ฟังก์ชันออกเลข Unified Master Sequence (เลขไทย) ภายใน Transaction
 * ใช้สำหรับออกเลข 3 ขั้นตอนที่ใช้ตัวนับชุดเดียวกันในแต่ละฝ่าย/งาน และปีงบประมาณ:
 *   1. เลขที่คำขอ / กำหนดขอบเขตงาน (`request_id`)
 *   2. เลขที่รายงานขอซื้อ/ขอจ้าง (`consideration_number`)
 *   3. เลขที่ผลพิจารณา/ตรวจรับพัสดุ (`delivery_note_no`)
 *
 * ตัวอย่างผลลัพธ์: "สพ ๐๐๓๓.๐๖/๑๔/๑๕"
 */
export async function generateMasterSequenceTx(
  tx: DbTransaction,
  options: {
    deptId?: string | null;
    explicitPrefix?: string | null;
    requestDate?: string | null;
  }
): Promise<string> {
  // 1. ค้นหาคำนำหน้าเลขหนังสือ (request_prefix) ของฝ่าย/งาน
  let prefix = options.explicitPrefix?.trim() || '';
  if (!prefix) {
    let deptRows: DbRow[] = [];
    if (options.deptId) {
      deptRows = await tx.query(
        `SELECT request_prefix FROM departments WHERE id = ?`,
        [options.deptId]
      );
    }
    if (deptRows.length === 0) {
      deptRows = await tx.query(
        `SELECT request_prefix FROM departments WHERE request_prefix IS NOT NULL AND request_prefix != '' ORDER BY id LIMIT 1`
      );
    }
    prefix = deptRows[0]?.request_prefix?.trim() || 'สพ.';
  }

  const formattedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  const targetDate = options.requestDate || new Date().toISOString().split('T')[0];
  const fy = getFiscalYear(targetDate);
  const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);

  const pattern = `${prefix}%`;

  // 2. ตรวจสอบค่าลำดับสูงสุดที่มีอยู่ในทั้ง 3 ตาราง (procurements, considerations, receivings)
  const rowsP = await tx.query<{ val: string }>(
    `SELECT request_id AS val FROM procurements
     WHERE request_id LIKE ?
       AND (request_date BETWEEN ? AND ? OR request_date BETWEEN ? AND ? OR fiscal_year = ?)`,
    [pattern, start, end, thaiStart, thaiEnd, fy]
  );

  const rowsC = await tx.query<{ val: string }>(
    `SELECT consideration_number AS val FROM considerations
     WHERE consideration_number LIKE ?
       AND (consideration_date BETWEEN ? AND ? OR consideration_date BETWEEN ? AND ?)`,
    [pattern, start, end, thaiStart, thaiEnd]
  );

  const rowsR = await tx.query<{ val: string }>(
    `SELECT delivery_note_no AS val FROM receivings
     WHERE delivery_note_no LIKE ?
       AND (receive_date BETWEEN ? AND ? OR receive_date BETWEEN ? AND ?)`,
    [pattern, start, end, thaiStart, thaiEnd]
  );

  const linkedC = await tx.query<{ val: string }>(
    `SELECT c.consideration_number AS val
     FROM considerations c
     JOIN procurements p ON c.procurement_id = p.id
     WHERE c.consideration_number LIKE ?
       AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
    [pattern, start, end, thaiStart, thaiEnd, fy]
  );

  const linkedR = await tx.query<{ val: string }>(
    `SELECT r.delivery_note_no AS val
     FROM receivings r
     JOIN procurements p ON r.procurement_id = p.id
     WHERE r.delivery_note_no LIKE ?
       AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
    [pattern, start, end, thaiStart, thaiEnd, fy]
  );

  let maxNum = 0;
  for (const row of [...rowsP, ...rowsC, ...rowsR, ...linkedC, ...linkedR]) {
    const num = parseMasterSequenceNumber(row.val);
    if (num > maxNum) maxNum = num;
  }

  // 3. เปรียบเทียบกับค่าที่บันทึกไว้ในตาราง document_sequences (ป้องกันการนำเลขที่ถูกลบกลับมาใช้ซ้ำ)
  const seqRows = await tx.query<{ current_seq: number }>(
    `SELECT current_seq FROM document_sequences
     WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
    [fy, formattedPrefix]
  );

  const storedSeq = seqRows[0] ? Number(seqRows[0].current_seq) : 0;
  const nextSeq = Math.max(maxNum, storedSeq) + 1;
  const now = Date.now();

  // 4. บันทึกค่าลำดับล่าสุดลงในตาราง document_sequences
  if (seqRows.length > 0) {
    await tx.execute(
      `UPDATE document_sequences SET current_seq = ?, updated_at = ?
       WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ?`,
      [nextSeq, now, fy, formattedPrefix]
    );
  } else {
    await tx.execute(
      `INSERT INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
       VALUES ('MASTER_SEQ', ?, ?, ?, ?)`,
      [fy, formattedPrefix, nextSeq, now]
    );
  }

  // 5. แปลงเป็นรูปแบบเลขทะเบียนที่มีตัวเลขไทยต่อท้ายเครื่องหมายทับ
  return formatMasterSequenceNumber(formattedPrefix, nextSeq);
}

/**
 * ฟังก์ชันออกเลขทะเบียนสั่งซื้อ (PO) / สั่งจ้าง (HO) / เลขอ้างอิง (OTHER) ภายใน Transaction
 * กฎทางธุรกิจของโรงพยาบาลสามชุก:
 * - สำหรับ PO และ HO: จะออกเลขเมื่อจำนวนเงินตั้งแต่ 1.00 บาทขึ้นไปเท่านั้น (NULL หรือ 0 บาท จะยังไม่ออกเลข)
 * - สำหรับ OTHER (ทะเบียนคุมอื่นๆ): ออกเลขอ้างอิงให้ทันทีเสมอ ไม่ว่าจะระบุจำนวนเงินหรือไม่ก็ตาม
 * - แยกชุดตัวนับตาม: กลุ่มงานต้นสังกัด (Work Group) + ประเภททะเบียน (Type) + ปีงบประมาณ พ.ศ.
 */
export async function generateOfficialNumberTx(
  tx: DbTransaction,
  options: {
    type: RecordType | string;
    amount: number | null | undefined;
    requestDate: string;
    departmentId?: string | null;
  }
): Promise<string | null> {
  if (!shouldIssueOfficialNumber(options.amount, options.type)) {
    return null;
  }

  let wgId = 'default_wg';
  let wgPrefix: string | null = null;

  // ค้นหากลุ่มงาน (Work Group) และตัวย่อของกลุ่มงานจากรหัสฝ่าย/งานเจ้าของเรื่อง (departmentId)
  if (options.departmentId) {
    const wgRows = await tx.query<{ wg_id: string; wg_prefix: string }>(
      `SELECT w.id AS wg_id, w.prefix AS wg_prefix
       FROM departments d
       LEFT JOIN work_groups w ON d.work_group_id = w.id
       WHERE d.id = ?`,
      [options.departmentId]
    );
    if (wgRows.length > 0 && wgRows[0].wg_id) {
      wgId = wgRows[0].wg_id;
      wgPrefix = wgRows[0].wg_prefix;
    }
  }

  const resolvedPrefix = resolveWorkGroupPrefix(options.type, wgPrefix);
  const fy = getFiscalYear(options.requestDate);
  const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);

  // ค้นหาเลขลำดับสูงสุดที่มีอยู่แล้วในกลุ่มงานและปีงบประมาณนั้น
  const existingRows = await tx.query<{ official_number: string }>(
    `SELECT p.official_number
     FROM procurements p
     LEFT JOIN departments d ON p.department_id = d.id
     WHERE (d.work_group_id = ? OR ? = 'default_wg')
       AND p.type = ?
       AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)
       AND p.official_number LIKE ?`,
    [wgId, wgId, options.type, start, end, thaiStart, thaiEnd, fy, `${resolvedPrefix}%`]
  );

  let maxNum = 0;
  for (const row of existingRows) {
    const num = parseOfficialRunningNumber(row.official_number, resolvedPrefix);
    if (num > maxNum) maxNum = num;
  }

  const scopeType = `OFFICIAL_${options.type}`;
  const scopeKey = `${wgId}:${resolvedPrefix}`;

  const seqRows = await tx.query<{ current_seq: number }>(
    `SELECT current_seq FROM document_sequences
     WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
    [scopeType, fy, scopeKey]
  );

  const storedSeq = seqRows[0] ? Number(seqRows[0].current_seq) : 0;
  const nextSeq = Math.max(maxNum, storedSeq) + 1;
  const now = Date.now();

  if (seqRows.length > 0) {
    await tx.execute(
      `UPDATE document_sequences SET current_seq = ?, updated_at = ?
       WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ?`,
      [nextSeq, now, scopeType, fy, scopeKey]
    );
  } else {
    await tx.execute(
      `INSERT INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [scopeType, fy, scopeKey, nextSeq, now]
    );
  }

  return formatOfficialNumber(options.type, resolvedPrefix, nextSeq, fy);
}

/**
 * ฟังก์ชันตรวจสอบการลงวันที่ย้อนหลัง (Backdated Chronology Warning Guard)
 * แจ้งเตือนเจ้าหน้าที่หากกำลังจะออกเลขทะเบียนใหม่ แต่วันที่คำขอ (requestDate) ย้อนหลังกว่า
 * เลขที่สั่งซื้อ/สั่งจ้างล่าสุดของกลุ่มงานเดียวกันในปีงบประมาณนั้น
 */
export async function checkBackdatedChronologyTx(
  tx: DbTransaction,
  options: {
    type: RecordType | string;
    amount: number | null | undefined;
    requestDate: string;
    departmentId?: string | null;
  }
): Promise<{ valid: boolean; message?: string }> {
  if (!shouldIssueOfficialNumber(options.amount, options.type) || !options.departmentId) {
    return { valid: true };
  }

  const deptRows = await tx.query<{ work_group_id: string }>(
    `SELECT work_group_id FROM departments WHERE id = ?`,
    [options.departmentId]
  );
  const wgId = deptRows[0]?.work_group_id;
  if (!wgId) return { valid: true };

  const fy = getFiscalYear(options.requestDate);
  const rows = await tx.query<{ official_number: string; request_date: string }>(
    `SELECT p.official_number, p.request_date
     FROM procurements p
     JOIN departments d ON p.department_id = d.id
     WHERE d.work_group_id = ?
       AND p.type = ?
       AND p.fiscal_year = ?
       AND p.is_deleted = 0
       AND p.official_number IS NOT NULL`,
    [wgId, options.type, fy]
  );

  if (rows.length === 0) return { valid: true };

  let maxNum = 0;
  let latestRecord: { official_number: string; request_date: string } | null = null;
  for (const r of rows) {
    const num = parseOfficialRunningNumber(r.official_number);
    if (num > maxNum) {
      maxNum = num;
      latestRecord = r;
    }
  }

  if (latestRecord && options.requestDate < latestRecord.request_date) {
    return {
      valid: false,
      message: `วันที่คำขอ (${options.requestDate}) ย้อนหลังกว่าเลขที่ล่าสุดของกลุ่มงาน (${latestRecord.official_number} ลงวันที่ ${latestRecord.request_date}) ยืนยันการออกเลขทะเบียนหรือไม่?`,
    };
  }

  return { valid: true };
}

/**
 * ฟังก์ชันสร้างข้อมูลเริ่มต้นของโรงพยาบาลสามชุก (Initial Master Data & Sample Records)
 * จะทำงานเฉพาะเมื่อฐานข้อมูลยังว่างเปล่าเท่านั้น (ไม่มีการเขียนทับข้อมูลเดิมของโรงพยาบาล)
 */
async function seedInitialTestEnvironmentIfEmpty(): Promise<void> {
  if (process.env.SKIP_INITIAL_SEED === 'true') return;

  const existingUsers = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM users`
  );
  if ((existingUsers[0]?.cnt ?? 0) > 0) {
    return;
  }

  const now = Date.now();
  const workGroups = [
    ['wg_1', 'กลุ่มงานบริหารทั่วไป', 'พด.', 1, now, now],
    ['wg_2', 'กลุ่มงานการแพทย์และพยาบาล', 'พย.', 1, now, now],
    ['wg_3', 'กลุ่มงานเภสัชกรรมและคุ้มครองผู้บริโภค', 'ภส.', 1, now, now],
    ['wg_4', 'กลุ่มงานเทคนิคการแพทย์และรังสีวิทยา', 'ทพ.', 1, now, now],
  ];

  for (const wg of workGroups) {
    await dbExecute(
      `INSERT INTO work_groups (id, name, prefix, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      wg
    );
  }

  const departments = [
    ['dept_1', 'ฝ่ายบริหารทั่วไป (งานพัสดุ)', 'บห.01', 'สพ ๐๐๓๓.๐๖/๑๔/', 'wg_1', 1, now, now],
    ['dept_2', 'งานซ่อมบำรุงและอาคารสถานที่', 'บห.02', 'สพ ๐๐๓๓.๐๑/', 'wg_1', 1, now, now],
    ['dept_3', 'กลุ่มงานการพยาบาล', 'พย.01', 'สพ ๐๐๓๓.๐๒/', 'wg_2', 1, now, now],
    ['dept_4', 'กลุ่มงานบริการด้านปฐมภูมิและองค์รวม', 'พย.02', 'สพ ๐๐๓๓.๐๓/', 'wg_2', 1, now, now],
    ['dept_5', 'ฝ่ายเภสัชกรรม', 'ภส.01', 'สพ ๐๐๓๓.๐๔/', 'wg_3', 1, now, now],
    ['dept_6', 'งานห้องปฏิบัติการเทคนิคการแพทย์', 'ทพ.01', 'สพ ๐๐๓๓.๐๕/', 'wg_4', 1, now, now],
  ];

  for (const dept of departments) {
    await dbExecute(
      `INSERT INTO departments (id, name, prefix, request_prefix, work_group_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      dept
    );
  }

  const categories = [
    ['cat_1', 'ยาและเวชภัณฑ์มิใช่ยา', 'dept_5', 1, now, now],
    ['cat_2', 'วัสดุการแพทย์', 'dept_3', 1, now, now],
    ['cat_3', 'วัสดุวิทยาศาสตร์และการแพทย์', 'dept_6', 1, now, now],
    ['cat_4', 'วัสดุคอมพิวเตอร์', 'dept_1', 1, now, now],
    ['cat_5', 'วัสดุสำนักงาน', 'dept_1', 1, now, now],
    ['cat_6', 'วัสดุงานบ้านงานครัว', 'dept_1', 1, now, now],
    ['cat_7', 'วัสดุไฟฟ้าและวิทยุ', 'dept_2', 1, now, now],
    ['cat_8', 'จ้างเหมาบริการและซ่อมบำรุง', 'dept_1', 1, now, now],
    ['cat_9', 'ครุภัณฑ์การแพทย์และสิ่งก่อสร้าง', 'dept_1', 1, now, now],
  ];

  for (const cat of categories) {
    await dbExecute(
      `INSERT INTO procurement_categories (id, name, department_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      cat
    );
  }

  const adminPass = bcrypt.hashSync(
    process.env.INITIAL_ADMIN_PASSWORD || 'Samchuk@2570',
    10
  );
  const officerPass = bcrypt.hashSync('Officer@2570', 10);
  const execPass = bcrypt.hashSync('Executive@2570', 10);
  const pendingPass = bcrypt.hashSync('Pending@2570', 10);

  const initialUsers = [
    [
      'usr_admin',
      'admin',
      adminPass,
      'หัวหน้างานพัสดุ (ผู้ดูแลระบบ)',
      'procurement.admin@samchuk.moph.go.th',
      'ADMIN',
      'dept_1',
      'ACTIVE',
      'PRV-10738-0001',
      'นักวิชาการพัสดุชำนาญการ',
      'พด-10738-01',
      'SYSTEM_INIT',
      now,
      now,
      now,
    ],
    [
      'usr_officer',
      'officer',
      officerPass,
      'นางสาวกานดา พิทักษ์พัสดุ',
      'kanda.p@samchuk.moph.go.th',
      'USER',
      'dept_1',
      'ACTIVE',
      'PRV-10738-0002',
      'เจ้าพนักงานพัสดุปฏิบัติงาน',
      'พด-10738-02',
      'usr_admin',
      now,
      now,
      now,
    ],
    [
      'usr_nurse',
      'nurse_proc',
      officerPass,
      'นางสาวสุพรรณี วิชาการพยาบาล',
      'supannee.n@samchuk.moph.go.th',
      'USER',
      'dept_3',
      'ACTIVE',
      'PRV-10738-0003',
      'พยาบาลวิชาชีพชำนาญการ',
      'พย-10738-03',
      'usr_admin',
      now,
      now,
      now,
    ],
    [
      'usr_exec',
      'executive',
      execPass,
      'นพ.ผู้อำนวยการ โรงพยาบาลสามชุก',
      'director@samchuk.moph.go.th',
      'EXECUTIVE',
      'dept_1',
      'ACTIVE',
      'PRV-10738-0009',
      'ผู้อำนวยการโรงพยาบาลสามชุก',
      'ว-10738-09',
      'usr_admin',
      now,
      now,
      now,
    ],
    [
      'usr_pending_1',
      'pharm_staff',
      pendingPass,
      'ภก.ธนากร เภสัชกรรมคลินิก',
      'thanakorn.rx@samchuk.moph.go.th',
      'USER',
      'dept_5',
      'PENDING',
      'PRV-10738-0012',
      'เภสัชกรปฏิบัติการ',
      'ภ-29481',
      null,
      null,
      now - 3600_000 * 5,
      now - 3600_000 * 5,
    ],
  ];

  for (const u of initialUsers) {
    await dbExecute(
      `INSERT INTO users (
        id, username, password, name, email, role, department_id, status,
        provider_id, position, license_no, approved_by, approved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      u
    );
  }

  // ตั้งค่าระบบและวงเงินงบประมาณเริ่มต้น
  const defaultSettings = [
    ['allocated_budget_2570', '35000000.00'],
    ['allocated_budget_2569', '32000000.00'],
    ['hospital_name', 'โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี'],
    ['default_request_prefix', 'สพ ๐๐๓๓.๐๖/๑๔/'],
    ['allow_null_amount_types', 'PURCHASE,HIRING,OTHER'],
    ['permanent_delete_policy', 'ADMIN_MULTI_STEP_ONLY'],
  ];

  for (const [k, v] of defaultSettings) {
    await dbExecute(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at, updated_by)
       VALUES (?, ?, ?, 'usr_admin')`,
      [k, v, now]
    );
  }

  // สร้างรายการทะเบียนตัวอย่างผ่านเครื่องยนต์ Transaction จริง
  await withTransaction(async (tx) => {
    const sampleRecords: Array<{
      id: string;
      requestDate: string;
      category: string;
      itemCount: number;
      amount: number | null;
      company: string;
      remarks: string;
      type: RecordType;
      departmentId: string;
      createdBy: string;
      withConsideration?: { date: string };
      withReceiving?: { date: string };
      isLocked?: boolean;
      lockReason?: string;
      isDeleted?: boolean;
      deleteReason?: string;
    }> = [
      {
        id: 'proc_seed_1',
        requestDate: '2026-10-05',
        category: 'วัสดุสำนักงาน',
        itemCount: 12,
        amount: 24500.0,
        company: 'หจก. สุพรรณบุรี สเตชั่นเนอรี่ แอนด์ ซัพพลาย',
        remarks: 'กระดาษถ่ายเอกสาร A4 80 แกรม และวัสดุสำนักงานประจำไตรมาส 1/2570',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        createdBy: 'usr_officer',
        withConsideration: { date: '2026-10-07' },
        withReceiving: { date: '2026-10-14' },
        isLocked: true,
        lockReason: 'ตรวจรับพัสดุและส่งเบิกการเงินเรียบร้อยแล้ว',
      },
      {
        id: 'proc_seed_2',
        requestDate: '2026-10-12',
        category: 'วัสดุการแพทย์',
        itemCount: 8,
        amount: 645000.0,
        company: 'บริษัท เมดิคอล อินโนเวชั่น เฮลท์แคร์ จำกัด',
        remarks: 'ชุดสายให้สารละลายทางหลอดเลือดดำและเวชภัณฑ์ปลอดเชื้อสำหรับหอผู้ป่วยใน (วงเงินสูง)',
        type: RecordType.PURCHASE,
        departmentId: 'dept_3',
        createdBy: 'usr_nurse',
        withConsideration: { date: '2026-10-15' },
        withReceiving: { date: '2026-10-25' },
      },
      {
        id: 'proc_seed_3',
        requestDate: '2026-10-20',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 4,
        amount: 48900.5,
        company: 'บริษัท ไอที โซลูชั่น สุพรรณ จำกัด',
        remarks: 'หมึกพิมพ์เลเซอร์แท้และชุดสำรองไฟ UPS สำหรับห้องบัตรและห้องจ่ายยา',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        createdBy: 'usr_officer',
        withConsideration: { date: '2026-10-22' },
      },
      {
        id: 'proc_seed_4',
        requestDate: '2026-11-02',
        category: 'วัสดุสำนักงาน',
        itemCount: 5,
        amount: null, // ไม่ระบุจำนวนเงิน (ขออนุมัติกรอบขอบเขตงานก่อนสืบราคา)
        company: 'อยู่ระหว่างสืบราคาตลาด',
        remarks: 'ขออนุมัติกำหนดขอบเขตงานจัดซื้อแบบพิมพ์ทางการแพทย์ (ยังไม่ระบุวงเงิน)',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        createdBy: 'usr_officer',
      },
      {
        id: 'proc_seed_5',
        requestDate: '2026-11-05',
        category: 'วัสดุการแพทย์',
        itemCount: 3,
        amount: 0, // จำนวนเงิน 0.00 บาท (รับบริจาค/สนับสนุนจากเขตสุขภาพ)
        company: 'สำนักงานเขตสุขภาพที่ 5 (สนับสนุนเวชภัณฑ์)',
        remarks: 'รับเวชภัณฑ์สนับสนุนตามโครงการควบคุมโรคตามฤดูกาล (จำนวนเงิน 0.00 บาท)',
        type: RecordType.PURCHASE,
        departmentId: 'dept_3',
        createdBy: 'usr_nurse',
      },
      {
        id: 'proc_seed_6',
        requestDate: '2026-10-10',
        category: 'จ้างเหมาบริการและซ่อมบำรุง',
        itemCount: 1,
        amount: 185000.0,
        company: 'บริษัท สยาม เอ็นจิเนียริ่ง แอนด์ เมนเทนแนนซ์ จำกัด',
        remarks: 'จ้างเหมาบำรุงรักษาระบบปรับอากาศห้องผ่าตัดและระบบก๊าซทางการแพทย์ประจำปีงบ 2570',
        type: RecordType.HIRING,
        departmentId: 'dept_2',
        createdBy: 'usr_admin',
        withConsideration: { date: '2026-10-12' },
        withReceiving: { date: '2026-10-28' },
      },
      {
        id: 'proc_seed_7',
        requestDate: '2026-11-08',
        category: 'จ้างเหมาบริการและซ่อมบำรุง',
        itemCount: 1,
        amount: 32500.0,
        company: 'ร้านสามชุก แอร์แอนด์เซอร์วิส',
        remarks: 'จ้างซ่อมเครื่องซักผ้าอุตสาหกรรมขนาด 50 กิโลกรัม งานซักฟอก',
        type: RecordType.HIRING,
        departmentId: 'dept_2',
        createdBy: 'usr_officer',
        withConsideration: { date: '2026-11-10' },
      },
      {
        id: 'proc_seed_8',
        requestDate: '2026-11-01',
        category: 'ครุภัณฑ์การแพทย์และสิ่งก่อสร้าง',
        itemCount: 2,
        amount: null, // ทะเบียนคุมอื่นๆ ที่ไม่ระบุจำนวนเงิน
        company: 'คณะกรรมการกำหนดราคากลาง รพ.สามชุก',
        remarks: 'ทะเบียนคุมแต่งตั้งคณะกรรมการกำหนดรายละเอียดคุณลักษณะเฉพาะครุภัณฑ์การแพทย์',
        type: RecordType.OTHER,
        departmentId: 'dept_1',
        createdBy: 'usr_admin',
      },
      {
        id: 'proc_seed_9_deleted',
        requestDate: '2026-11-03',
        category: 'วัสดุสำนักงาน',
        itemCount: 2,
        amount: 4200.0,
        company: 'หจก. สุพรรณบุรี สเตชั่นเนอรี่ แอนด์ ซัพพลาย',
        remarks: 'รายการบันทึกซ้ำ ยกเลิกและย้ายเข้าถังขยะตามระเบียบ',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        createdBy: 'usr_officer',
        isDeleted: true,
        deleteReason: 'เจ้าหน้าที่แจ้งยกเลิกเนื่องจากออกใบคำขอซ้ำซ้อนกับรายการหลัก',
      },
    ];

    for (const item of sampleRecords) {
      const reqId = await generateMasterSequenceTx(tx, {
        deptId: item.departmentId,
        requestDate: item.requestDate,
      });
      const officialNo = await generateOfficialNumberTx(tx, {
        type: item.type,
        amount: item.amount,
        requestDate: item.requestDate,
        departmentId: item.departmentId,
      });
      const fy = getFiscalYear(item.requestDate);

      await tx.execute(
        `INSERT INTO procurements (
          id, request_id, request_date, fiscal_year, category, item_count, amount,
          company, remarks, official_number, type, department_id, created_by,
          created_at, updated_at, is_deleted, deleted_at, deleted_by, delete_reason,
          is_locked, locked_at, locked_by, lock_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          item.id,
          reqId,
          item.requestDate,
          fy,
          item.category,
          item.itemCount,
          item.amount === null ? null : item.amount.toFixed(2),
          item.company,
          item.remarks,
          officialNo,
          item.type,
          item.departmentId,
          item.createdBy,
          now,
          now,
          item.isDeleted ? 1 : 0,
          item.isDeleted ? now : null,
          item.isDeleted ? 'usr_officer' : null,
          item.deleteReason || null,
          item.isLocked ? 1 : 0,
          item.isLocked ? now : null,
          item.isLocked ? 'usr_admin' : null,
          item.lockReason || null,
        ]
      );

      if (item.withConsideration) {
        const prefix = extractMasterSequencePrefix(reqId);
        const consNo = await generateMasterSequenceTx(tx, {
          deptId: item.departmentId,
          explicitPrefix: prefix,
          requestDate: item.requestDate,
        });
        await tx.execute(
          `INSERT INTO considerations (
            id, procurement_id, request_id, consideration_number, consideration_date,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `cons_${item.id}`,
            item.id,
            reqId,
            consNo,
            item.withConsideration.date,
            item.createdBy,
            now,
            now,
          ]
        );
      }

      if (item.withReceiving) {
        const prefix = extractMasterSequencePrefix(reqId);
        const recvNo = await generateMasterSequenceTx(tx, {
          deptId: item.departmentId,
          explicitPrefix: prefix,
          requestDate: item.requestDate,
        });
        await tx.execute(
          `INSERT INTO receivings (
            id, procurement_id, request_id, delivery_note_no, receive_date,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `recv_${item.id}`,
            item.id,
            reqId,
            recvNo,
            item.withReceiving.date,
            item.createdBy,
            now,
            now,
          ]
        );
      }
    }

    await tx.execute(
      `INSERT INTO audit_logs (
        id, timestamp, user_id, user_name, action, record_id, request_id, details, changes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `audit_init_1`,
        now,
        'usr_admin',
        'หัวหน้างานพัสดุ (ผู้ดูแลระบบ)',
        'CREATE',
        'proc_seed_1',
        'สพ ๐๐๓๓.๐๖/๑๔/๑',
        'เริ่มต้นฐานข้อมูลทดสอบ Samchuk Hospital Procurement Standalone และสร้างรายการทะเบียนเริ่มต้น',
        JSON.stringify([]),
      ]
    );
  });
}

/**
 * ฟังก์ชันตรวจสอบและซ่อมแซมเลขที่อ้างอิงสำหรับทะเบียนคุมอื่นๆ (OTHER) อัตโนมัติ
 * เผื่อกรณีมีข้อมูลเก่าที่สร้างในหมวด OTHER แต่ยังไม่มีเลขที่อ้างอิง
 */
async function backfillOtherOfficialNumbersIfNeeded(): Promise<void> {
  const missingOther = await dbQuery<{
    id: string;
    type: string;
    amount: number | null;
    request_date: string;
    department_id: string | null;
  }>(
    `SELECT id, type, amount, request_date, department_id
     FROM procurements
     WHERE type = 'OTHER' AND (official_number IS NULL OR official_number = '')
     ORDER BY created_at ASC, id ASC`
  );

  if (missingOther.length === 0) return;

  await withTransaction(async (tx) => {
    for (const row of missingOther) {
      const issued = await generateOfficialNumberTx(tx, {
        type: row.type,
        amount: row.amount,
        requestDate: row.request_date,
        departmentId: row.department_id,
      });
      if (issued) {
        await tx.execute(
          `UPDATE procurements SET official_number = ?, updated_at = ? WHERE id = ?`,
          [issued, Date.now(), row.id]
        );
      }
    }
  });
}
