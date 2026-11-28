/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] ระบบจัดการฐานข้อมูล ความปลอดภัยระดับ Production และเครื่องยนต์ออกเลขทะเบียน
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Hardening V1.0)
 * ============================================================================
 *
 * คุณสมบัติสำคัญระดับ Production (Phase 5 & Phase 6):
 * 1. แยกขั้นตอน Startup ออกจาก Migration/Seed/Backfill อย่างเด็ดขาด:
 *    - ในโหมด Production (`NODE_ENV=production`) ระบบจะทำงานแบบ Fail-Closed:
 *      * บังคับใช้ `PROCUREMENT_DB_ENGINE=mysql` เท่านั้น (ห้าม Fallback ไป SQLite และห้ามใช้ Mock Data)
 *      * ห้ามรัน Auto-Migration, Auto-Seed หรือ Auto-Backfill ระหว่างเริ่มต้นระบบ
 *      * ตรวจสอบโครงสร้างตารางและคอลัมน์แบบ Read-Only ผ่าน `INFORMATION_SCHEMA`
 *      * หาก Schema ไม่ตรงกับที่ระบบต้องการ จะหยุดทำงานทันทีพร้อมสร้าง Compatibility Report
 * 2. ความปลอดภัยในการออกเลขทะเบียนพร้อมกันบน MySQL (Database-Level Concurrency Safety):
 *    - ใช้ `INSERT IGNORE INTO document_sequences` เพื่อสร้างแถวลำดับเริ่มต้นแบบ Atomic
 *      ก่อนสั่ง `SELECT current_seq ... FOR UPDATE` ป้องกันปัญหา Gap Lock Deadlock เมื่อยังไม่มีแถวเริ่มต้น
 *    - รองรับการลองใหม่อัตโนมัติ (Automatic Deadlock/Lock-Wait Retry) เมื่อเกิด `ER_LOCK_DEADLOCK` (1213)
 *    - ไม่ลดค่า `current_seq` และไม่นำเลขทะเบียนที่ถูกลบกลับมาใช้ซ้ำ (No Deleted Number Reuse)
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
import { logger } from './logger';

export interface DbRow {
  [key: string]: any;
}

export interface DbTransaction {
  query<T = DbRow>(sql: string, params?: any[]): Promise<T[]>;
  execute(sql: string, params?: any[]): Promise<{ affectedRows: number }>;
}

/**
 * โครงสร้างรายงานผลการตรวจสอบความเข้ากันได้ของฐานข้อมูล (Read-Only Schema Compatibility Report)
 */
export interface DatabaseCompatibilityReport {
  compatible: boolean;
  engine: 'mysql' | 'sqlite';
  databaseName: string;
  checkedAt: string;
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  engineWarnings: string[];
  charsetWarnings: string[];
  summaryCounts?: {
    usersCount: number;
    procurementsCount: number;
    sequencesCount: number;
  };
}

/**
 * บัญชีรายชื่อตารางและคอลัมน์ที่จำเป็นต้องมีในฐานข้อมูล
 */
export const REQUIRED_SCHEMA_DEFINITION: Record<string, string[]> = {
  work_groups: ['id', 'name', 'prefix', 'is_active', 'created_at', 'updated_at'],
  departments: [
    'id',
    'name',
    'prefix',
    'request_prefix',
    'work_group_id',
    'is_active',
    'created_at',
    'updated_at',
  ],
  procurement_categories: [
    'id',
    'name',
    'department_id',
    'is_active',
    'created_at',
    'updated_at',
  ],
  users: [
    'id',
    'username',
    'password',
    'name',
    'email',
    'role',
    'department_id',
    'status',
    'provider_id',
    'position',
    'license_no',
    'approved_by',
    'approved_at',
    'created_at',
    'updated_at',
  ],
  procurements: [
    'id',
    'request_id',
    'request_date',
    'fiscal_year',
    'category',
    'item_count',
    'amount',
    'company',
    'remarks',
    'official_number',
    'type',
    'department_id',
    'created_by',
    'created_at',
    'updated_at',
    'is_deleted',
    'deleted_at',
    'deleted_by',
    'delete_reason',
    'is_locked',
    'locked_at',
    'locked_by',
    'lock_reason',
  ],
  considerations: [
    'id',
    'procurement_id',
    'request_id',
    'consideration_number',
    'consideration_date',
    'created_by',
    'created_at',
    'updated_at',
  ],
  receivings: [
    'id',
    'procurement_id',
    'request_id',
    'delivery_note_no',
    'receive_date',
    'created_by',
    'created_at',
    'updated_at',
  ],
  audit_logs: [
    'id',
    'timestamp',
    'user_id',
    'user_name',
    'action',
    'record_id',
    'request_id',
    'details',
    'changes',
  ],
  document_sequences: [
    'scope_type',
    'fiscal_year',
    'scope_key',
    'current_seq',
    'updated_at',
  ],
  sessions: [
    'token_hash',
    'user_id',
    'expires_at',
    'created_at',
    'revoked_at',
    'ip_address',
    'user_agent',
  ],
  app_settings: ['setting_key', 'setting_value', 'updated_at', 'updated_by'],
  backup_history: [
    'id',
    'filename',
    'created_at',
    'created_by',
    'checksum_sha256',
    'size_bytes',
    'record_counts',
    'notes',
  ],
};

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

const txMutex = new AsyncMutex();

let sqliteDb: Database.Database | null = null;
let mysqlPool: mysql.Pool | null = null;
let activeEngine: 'mysql' | 'sqlite' = 'sqlite';
let dbInitialized = false;
let lastCompatibilityReport: DatabaseCompatibilityReport | null = null;

export function getActiveDbEngine(): 'mysql' | 'sqlite' {
  return activeEngine;
}

export function getLastCompatibilityReport(): DatabaseCompatibilityReport | null {
  return lastCompatibilityReport;
}

function normalizeSqlForSqlite(sql: string): string {
  return sql
    .replace(/\bFOR UPDATE\b/gi, '')
    .replace(/INSERT IGNORE INTO/gi, 'INSERT OR IGNORE INTO');
}

/**
 * ตรวจสอบความถูกต้องของ Environment Variables ด้านฐานข้อมูลก่อนเชื่อมต่อในโหมด Production
 * หากพบการตั้งค่าที่ไม่ปลอดภัย ระบบจะหยุดทำงานทันที (Fail-Closed)
 */
export function validateProductionDatabaseEnv(env: NodeJS.ProcessEnv = process.env): void {
  const isProd = env.NODE_ENV === 'production';
  if (!isProd) return;

  if (env.USE_MOCK_DATA === 'true') {
    throw new Error(
      '[FAIL-CLOSED] USE_MOCK_DATA=true is strictly forbidden in production.'
    );
  }

  if (env.ALLOW_SQLITE_FALLBACK === 'true') {
    throw new Error(
      '[FAIL-CLOSED] ALLOW_SQLITE_FALLBACK=true is strictly forbidden in production. Production must connect exclusively to MySQL/MariaDB.'
    );
  }

  const requestedEngine = (env.PROCUREMENT_DB_ENGINE || '').toLowerCase();
  if (requestedEngine !== 'mysql') {
    throw new Error(
      `[FAIL-CLOSED] Invalid PROCUREMENT_DB_ENGINE="${env.PROCUREMENT_DB_ENGINE || ''}" in production. Production requires PROCUREMENT_DB_ENGINE=mysql.`
    );
  }

  if (!env.PROCUREMENT_DB_HOST || !env.PROCUREMENT_DB_NAME || !env.PROCUREMENT_DB_USER) {
    throw new Error(
      '[FAIL-CLOSED] Missing required production database configuration (PROCUREMENT_DB_HOST, PROCUREMENT_DB_NAME, PROCUREMENT_DB_USER).'
    );
  }

  if (env.AUTO_MIGRATE === 'true') {
    throw new Error(
      '[FAIL-CLOSED] AUTO_MIGRATE=true is forbidden during production startup. Run migrations explicitly via scripts/db-migrate.ts with --approve-migrations.'
    );
  }

  if (env.AUTO_BACKFILL === 'true') {
    throw new Error(
      '[FAIL-CLOSED] AUTO_BACKFILL=true is forbidden during production startup.'
    );
  }

  if (env.SKIP_INITIAL_SEED === 'false') {
    throw new Error(
      '[FAIL-CLOSED] SKIP_INITIAL_SEED=false is forbidden in production. Production must never auto-seed sample data.'
    );
  }
}

/**
 * ตรวจสอบโครงสร้างตารางและคอลัมน์ในฐานข้อมูลแบบ Read-Only 100%
 * ไม่มีการแก้ไขโครงสร้างตารางหรือข้อมูลใดๆ ทั้งสิ้น
 */
export async function validateDatabaseCompatibility(): Promise<DatabaseCompatibilityReport> {
  const missingTables: string[] = [];
  const missingColumns: Array<{ table: string; column: string }> = [];
  const engineWarnings: string[] = [];
  const charsetWarnings: string[] = [];
  const dbName =
    activeEngine === 'mysql'
      ? process.env.PROCUREMENT_DB_NAME || 'unknown_mysql_db'
      : 'sqlite_local_db';

  if (activeEngine === 'mysql' && mysqlPool) {
    const [tableRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = DATABASE()`
    );

    const existingTables = new Map<
      string,
      { engine: string; collation: string }
    >();
    for (const row of tableRows) {
      existingTables.set(String(row.TABLE_NAME).toLowerCase(), {
        engine: String(row.ENGINE || ''),
        collation: String(row.TABLE_COLLATION || ''),
      });
    }

    const [colRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()`
    );

    const colsByTable = new Map<string, Set<string>>();
    for (const row of colRows) {
      const tName = String(row.TABLE_NAME).toLowerCase();
      const cName = String(row.COLUMN_NAME).toLowerCase();
      if (!colsByTable.has(tName)) {
        colsByTable.set(tName, new Set());
      }
      colsByTable.get(tName)!.add(cName);
    }

    for (const [reqTable, reqCols] of Object.entries(REQUIRED_SCHEMA_DEFINITION)) {
      const tableMeta = existingTables.get(reqTable.toLowerCase());
      if (!tableMeta) {
        missingTables.push(reqTable);
        continue;
      }
      if (tableMeta.engine && tableMeta.engine.toUpperCase() !== 'INNODB') {
        engineWarnings.push(
          `Table "${reqTable}" uses storage engine "${tableMeta.engine}" instead of transactional InnoDB.`
        );
      }
      if (
        tableMeta.collation &&
        !tableMeta.collation.toLowerCase().startsWith('utf8mb4')
      ) {
        charsetWarnings.push(
          `Table "${reqTable}" uses collation "${tableMeta.collation}" instead of utf8mb4.`
        );
      }

      const actualCols = colsByTable.get(reqTable.toLowerCase()) || new Set();
      for (const reqCol of reqCols) {
        if (!actualCols.has(reqCol.toLowerCase())) {
          missingColumns.push({ table: reqTable, column: reqCol });
        }
      }
    }
  } else if (sqliteDb) {
    const tableRows = sqliteDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>;
    const existingTables = new Set(tableRows.map((r) => r.name.toLowerCase()));

    for (const [reqTable, reqCols] of Object.entries(REQUIRED_SCHEMA_DEFINITION)) {
      if (!existingTables.has(reqTable.toLowerCase())) {
        missingTables.push(reqTable);
        continue;
      }
      const colInfo = sqliteDb
        .prepare(`PRAGMA table_info(${reqTable})`)
        .all() as Array<{ name: string }>;
      const actualCols = new Set(colInfo.map((c) => c.name.toLowerCase()));
      for (const reqCol of reqCols) {
        if (!actualCols.has(reqCol.toLowerCase())) {
          missingColumns.push({ table: reqTable, column: reqCol });
        }
      }
    }
  }

  let summaryCounts: DatabaseCompatibilityReport['summaryCounts'] | undefined;
  const compatible = missingTables.length === 0 && missingColumns.length === 0;

  if (compatible) {
    try {
      const [uRows, pRows, sRows] = await Promise.all([
        rawQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM users`),
        rawQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`),
        rawQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM document_sequences`),
      ]);
      summaryCounts = {
        usersCount: Number(uRows[0]?.cnt ?? 0),
        procurementsCount: Number(pRows[0]?.cnt ?? 0),
        sequencesCount: Number(sRows[0]?.cnt ?? 0),
      };
    } catch {
      // ignore count error during audit
    }
  }

  const report: DatabaseCompatibilityReport = {
    compatible,
    engine: activeEngine,
    databaseName: dbName,
    checkedAt: new Date().toISOString(),
    missingTables,
    missingColumns,
    engineWarnings,
    charsetWarnings,
    summaryCounts,
  };

  lastCompatibilityReport = report;
  return report;
}

async function rawQuery<T = DbRow>(sql: string, params: any[] = []): Promise<T[]> {
  if (activeEngine === 'mysql' && mysqlPool) {
    const [rows] = await mysqlPool.query(sql, params);
    return rows as T[];
  }
  if (!sqliteDb) throw new Error('Database not initialized');
  const stmt = sqliteDb.prepare(normalizeSqlForSqlite(sql));
  return stmt.all(...params) as T[];
}

/**
 * ฟังก์ชันเริ่มต้นการเชื่อมต่อฐานข้อมูล (Database Startup)
 * - ในโหมด Production: เชื่อมต่อ MySQL ที่มีอยู่แล้ว และตรวจ Schema แบบ Read-Only เท่านั้น (Fail-Closed)
 * - ในโหมด Development / Test: รองรับ SQLite หรือ MySQL และรัน Migration/Seed เฉพาะเมื่อไม่ได้ถูกปิดไว้
 */
export async function initDatabase(customSqlitePath?: string): Promise<void> {
  if (dbInitialized && !customSqlitePath) return;

  const isProd = process.env.NODE_ENV === 'production';

  // 1. บังคับตรวจสอบกฎความปลอดภัย Production Fail-Closed
  if (isProd) {
    validateProductionDatabaseEnv(process.env);
  }

  const requestedEngine = (process.env.PROCUREMENT_DB_ENGINE || '').toLowerCase();
  const autoMigrateAllowed =
    !isProd && process.env.AUTO_MIGRATE !== 'false';
  const seedAllowed =
    !isProd && process.env.SKIP_INITIAL_SEED !== 'true';
  const backfillAllowed =
    !isProd && process.env.AUTO_BACKFILL !== 'false';

  // 2. กรณีเชื่อมต่อฐานข้อมูล MySQL / MariaDB
  if (!customSqlitePath && requestedEngine === 'mysql' && process.env.PROCUREMENT_DB_HOST) {
    try {
      const pool = mysql.createPool({
        host: process.env.PROCUREMENT_DB_HOST,
        port: Number(process.env.PROCUREMENT_DB_PORT || 3306),
        user: process.env.PROCUREMENT_DB_USER || 'root',
        password: process.env.PROCUREMENT_DB_PASSWORD || '',
        database: process.env.PROCUREMENT_DB_NAME || 'procurement_standalone_test',
        waitForConnections: true,
        connectionLimit: Number(process.env.PROCUREMENT_DB_CONNECTION_LIMIT || 10),
        charset: 'utf8mb4',
        decimalNumbers: false,
      });
      const conn = await pool.getConnection();
      conn.release();
      mysqlPool = pool;
      activeEngine = 'mysql';
      dbInitialized = true;

      if (autoMigrateAllowed) {
        await runSafeMigrations();
      }

      const compat = await validateDatabaseCompatibility();
      if (!compat.compatible) {
        logger.error('Database schema compatibility check failed', compat);
        throw new Error(
          `[FAIL-CLOSED] Database schema is incompatible. Missing tables: [${compat.missingTables.join(
            ', '
          )}], Missing columns: [${compat.missingColumns
            .map((c) => `${c.table}.${c.column}`)
            .join(', ')}]`
        );
      }

      if (seedAllowed) {
        await seedInitialTestEnvironmentIfEmpty();
      }
      if (backfillAllowed) {
        await backfillOtherOfficialNumbersIfNeeded();
      }

      logger.info('Connected to MySQL database and verified schema compatibility', {
        engine: 'mysql',
        host: process.env.PROCUREMENT_DB_HOST,
        database: process.env.PROCUREMENT_DB_NAME,
      });
      return;
    } catch (err: any) {
      dbInitialized = false;
      if (mysqlPool) {
        try {
          await mysqlPool.end();
        } catch {
          // ignore
        }
        mysqlPool = null;
      }
      if (isProd || process.env.ALLOW_SQLITE_FALLBACK === 'false') {
        throw new Error(
          `[FAIL-CLOSED] MySQL connection or schema validation failed (${
            err?.message || 'unknown error'
          }). Refusing to start or fallback to SQLite.`
        );
      }
      console.warn(
        `[Database] MySQL at ${process.env.PROCUREMENT_DB_HOST} not reachable in local sandbox; using transactional SQLite database for development/testing.`
      );
    }
  }

  if (isProd) {
    throw new Error(
      '[FAIL-CLOSED] Production strictly requires a valid MySQL database connection. SQLite is forbidden in production.'
    );
  }

  // 3. กรณี Development / Automated Testing ด้วย SQLite 3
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
  sqliteDb.pragma('journal_mode = WAL');
  sqliteDb.pragma('foreign_keys = ON');
  sqliteDb.pragma('busy_timeout = 5000');
  activeEngine = 'sqlite';
  dbInitialized = true;

  if (autoMigrateAllowed) {
    await runSafeMigrations();
  }

  const compat = await validateDatabaseCompatibility();
  if (!compat.compatible) {
    dbInitialized = false;
    throw new Error(
      `[FAIL-CLOSED] Database schema is incompatible. Missing tables: [${compat.missingTables.join(
        ', '
      )}]`
    );
  }

  if (seedAllowed) {
    await seedInitialTestEnvironmentIfEmpty();
  }
  if (backfillAllowed) {
    await backfillOtherOfficialNumbersIfNeeded();
  }
}

/**
 * ปิดการเชื่อมต่อฐานข้อมูลอย่างปลอดภัยเมื่อหยุดบริการ (Graceful Shutdown)
 */
export async function closeDatabase(): Promise<void> {
  if (mysqlPool) {
    try {
      await mysqlPool.end();
    } catch {
      // ignore
    }
    mysqlPool = null;
  }
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch {
      // ignore
    }
    sqliteDb = null;
  }
  dbInitialized = false;
}

/**
 * รีเซ็ตฐานข้อมูลสำหรับการทดสอบอัตโนมัติ (ห้ามรันในโหมด Production เด็ดขาด)
 */
export async function resetTestDatabase(sqlitePath = ':memory:'): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[FAIL-CLOSED] resetTestDatabase is forbidden in production.');
  }
  await closeDatabase();
  await initDatabase(sqlitePath);
}

export async function dbQuery<T = DbRow>(sql: string, params: any[] = []): Promise<T[]> {
  if (!dbInitialized) {
    await initDatabase();
  }
  return rawQuery<T>(sql, params);
}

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
 * ตรวจสอบว่า Error จากฐานข้อมูลเป็น Deadlock หรือ Lock Wait Timeout ชั่วคราวที่สามารถ Retry ได้หรือไม่
 */
function isTransientLockError(err: any): boolean {
  const code = String(err?.code || '');
  const errno = Number(err?.errno || 0);
  return (
    code === 'ER_LOCK_DEADLOCK' ||
    code === 'ER_LOCK_WAIT_TIMEOUT' ||
    code === 'SQLITE_BUSY' ||
    errno === 1213 ||
    errno === 1205
  );
}

/**
 * รันชุดคำสั่ง SQL ภายใต้ Transaction เดียวกันแบบ Atomic
 * - บน MySQL: ใช้ Database-Level Row Locking (`SELECT ... FOR UPDATE` + `INSERT IGNORE`)
 *   พร้อมระบบ Automatic Retry เมื่อเกิด Deadlock (สูงสุด 5 ครั้ง)
 * - บน SQLite: ใช้ `BEGIN IMMEDIATE TRANSACTION` ร่วมกับ `txMutex`
 */
export async function withTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (!dbInitialized) {
    await initDatabase();
  }

  if (activeEngine === 'mysql' && mysqlPool) {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
      } catch (err: any) {
        try {
          await conn.rollback();
        } catch {
          // ignore rollback error
        }
        if (attempt < maxAttempts && isTransientLockError(err)) {
          const backoffMs = 20 * attempt + Math.floor(Math.random() * 25);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      } finally {
        conn.release();
      }
    }
  }

  return txMutex.runExclusive(async () => {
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
 * สร้างโครงสร้างตารางฐานข้อมูลทั้ง 12 ตารางอย่างปลอดภัย (Safe Non-Destructive Schema Migration)
 * หมายเหตุ: ในโหมด Production ฟังก์ชันนี้จะไม่ถูกรันอัตโนมัติตอน Startup แต่จะรันผ่าน `scripts/db-migrate.ts --approve-migrations`
 */
export async function runSafeMigrations(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS work_groups (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      prefix VARCHAR(30) NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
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
    `CREATE TABLE IF NOT EXISTS procurement_categories (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      department_id VARCHAR(50) NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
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
    `CREATE TABLE IF NOT EXISTS document_sequences (
      scope_type VARCHAR(50) NOT NULL,
      fiscal_year INTEGER NOT NULL,
      scope_key VARCHAR(120) NOT NULL,
      current_seq INTEGER NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (scope_type, fiscal_year, scope_key)
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash VARCHAR(128) NOT NULL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      revoked_at BIGINT NULL,
      ip_address VARCHAR(64) NULL,
      user_agent VARCHAR(255) NULL
    )`,
    `CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at BIGINT NOT NULL,
      updated_by VARCHAR(50) NULL
    )`,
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
 * ความปลอดภัยระดับ Database Concurrency บน MySQL:
 *   - สร้างแถวเริ่มต้นด้วย `INSERT IGNORE INTO document_sequences` ก่อนเสมอ
 *   - ล็อกแถวด้วย `SELECT current_seq ... FOR UPDATE`
 *   - คำนวณ `nextSeq = Math.max(maxNum, storedSeq) + 1` (ไม่ลดค่า current_seq และไม่นำเลขที่ลบแล้วกลับมาใช้ซ้ำ)
 */
export async function generateMasterSequenceTx(
  tx: DbTransaction,
  options: {
    deptId?: string | null;
    explicitPrefix?: string | null;
    requestDate?: string | null;
  }
): Promise<string> {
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
  const now = Date.now();

  // 1. สร้างแถวเริ่มต้นใน document_sequences แบบ Atomic (หากยังไม่มีแถวสำหรับปีงบประมาณและคำนำหน้านี้)
  // เพื่อให้คำสั่ง SELECT ... FOR UPDATE ด้านล่างสามารถล็อกแถวจริงบน MySQL ได้ทันทีโดยไม่เกิด Gap Lock Deadlock
  await tx.execute(
    `INSERT IGNORE INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
     VALUES ('MASTER_SEQ', ?, ?, 0, ?)`,
    [fy, formattedPrefix, now]
  );

  // 2. ล็อกแถวลำดับเลขในระดับฐานข้อมูล (Row-Level Exclusive Lock)
  const seqRows = await tx.query<{ current_seq: number }>(
    `SELECT current_seq FROM document_sequences
     WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
    [fy, formattedPrefix]
  );

  const pattern = `${prefix}%`;

  // 3. ตรวจสอบค่าลำดับสูงสุดที่มีอยู่ในทั้ง 3 ตาราง (procurements, considerations, receivings)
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

  const storedSeq = seqRows[0] ? Number(seqRows[0].current_seq) : 0;
  const nextSeq = Math.max(maxNum, storedSeq) + 1;

  // 4. อัปเดตค่าลำดับล่าสุดโดยห้ามลดค่า current_seq เด็ดขาด
  await tx.execute(
    `UPDATE document_sequences
     SET current_seq = ?, updated_at = ?
     WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? AND current_seq < ?`,
    [nextSeq, now, fy, formattedPrefix, nextSeq]
  );

  return formatMasterSequenceNumber(formattedPrefix, nextSeq);
}

/**
 * ฟังก์ชันออกเลขทะเบียนสั่งซื้อ (PO) / สั่งจ้าง (HO) / เลขอ้างอิง (OTHER) ภายใน Transaction
 * - สร้างแถวลำดับเริ่มต้นด้วย `INSERT IGNORE INTO document_sequences` ก่อนสั่ง `SELECT ... FOR UPDATE`
 * - ป้องกันเลขซ้ำในระดับฐานข้อมูล MySQL แม้มีการส่งคำขอพร้อมกัน 100 รายการ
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
  const scopeType = `OFFICIAL_${options.type}`;
  const scopeKey = `${wgId}:${resolvedPrefix}`;
  const now = Date.now();

  // 1. สร้างแถวลำดับเริ่มต้นแบบ Atomic หากยังไม่มีแถวใน document_sequences
  await tx.execute(
    `INSERT IGNORE INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
     VALUES (?, ?, ?, 0, ?)`,
    [scopeType, fy, scopeKey, now]
  );

  // 2. ล็อกแถวลำดับเลขด้วย SELECT ... FOR UPDATE
  const seqRows = await tx.query<{ current_seq: number }>(
    `SELECT current_seq FROM document_sequences
     WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
    [scopeType, fy, scopeKey]
  );

  // 3. ตรวจสอบเลขลำดับสูงสุดที่มีอยู่ในตาราง procurements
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

  const storedSeq = seqRows[0] ? Number(seqRows[0].current_seq) : 0;
  const nextSeq = Math.max(maxNum, storedSeq) + 1;

  // 4. บันทึกค่าลำดับใหม่โดยห้ามลดค่า current_seq
  await tx.execute(
    `UPDATE document_sequences
     SET current_seq = ?, updated_at = ?
     WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? AND current_seq < ?`,
    [nextSeq, now, scopeType, fy, scopeKey, nextSeq]
  );

  return formatOfficialNumber(options.type, resolvedPrefix, nextSeq, fy);
}

/**
 * ฟังก์ชันตรวจสอบการลงวันที่ย้อนหลัง (Backdated Chronology Warning Guard)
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
 * ฟังก์ชันสร้างข้อมูลเริ่มต้นสำหรับสภาพแวดล้อมทดสอบ (Development / Test Only)
 * ห้ามทำงานในโหมด Production เด็ดขาด
 */
async function seedInitialTestEnvironmentIfEmpty(): Promise<void> {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.SKIP_INITIAL_SEED === 'true'
  ) {
    return;
  }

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
        amount: null,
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
        amount: 0,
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
        amount: null,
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

async function backfillOtherOfficialNumbersIfNeeded(): Promise<void> {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.AUTO_BACKFILL === 'false'
  ) {
    return;
  }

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
