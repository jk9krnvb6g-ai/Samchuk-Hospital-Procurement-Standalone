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

import type BetterSqlite3 from 'better-sqlite3';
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
  toArabic,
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

export interface ColumnSchemaSpec {
  allowedTypes: string[];
  nullable: boolean;
  /** หากเป็น true ฐานข้อมูลต้องอนุญาตให้เก็บค่า NULL ได้ (เช่น procurements.amount, official_number) หากเป็น NOT NULL จะถือเป็น Critical Blocker */
  mustAllowNull?: boolean;
  /** หากเป็น true คอลัมน์นี้เป็นคอลัมน์ส่วนขยายในเวอร์ชัน Standalone (ไม่มีในฐานข้อมูล Legacy 8 ตารางเดิม) หากไม่มีจะแจ้งเป็น Warning และปรับ SQL อัตโนมัติ */
  optionalInLegacy?: boolean;
  minLength?: number;
  numericPrecision?: number;
  numericScale?: number;
}

export interface TableSchemaSpec {
  /** หากเป็น true ตารางนี้เป็นตารางเสริมของระบบ Standalone ใหม่ (document_sequences, sessions, app_settings, backup_history) */
  optionalInLegacy?: boolean;
  primaryKey: string[];
  uniqueIndexes: string[][];
  requiredIndexes: string[][];
  columns: Record<string, ColumnSchemaSpec>;
}

/**
 * โครงสร้างรายงานผลการตรวจสอบความเข้ากันได้ของฐานข้อมูลแบบละเอียด (P0-03 Strict Schema Compatibility Report)
 */
export interface DatabaseCompatibilityReport {
  compatible: boolean;
  legacyCompatibleMode?: boolean;
  engine: 'mysql' | 'sqlite';
  databaseName: string;
  checkedAt: string;
  criticalBlockers: string[];
  warnings: string[];
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  typeMismatches: string[];
  nullabilityMismatches: string[];
  primaryKeyIssues: string[];
  uniqueIndexIssues: string[];
  missingIndexes: string[];
  engineIssues: string[];
  charsetIssues: string[];
  collationIssues: string[];
  transactionCompatible: boolean;
  sequenceCompositePkValid: boolean;
  engineWarnings: string[];
  charsetWarnings: string[];
  summaryCounts?: {
    usersCount: number;
    procurementsCount: number;
    sequencesCount: number;
  };
}

const TEXT_TYPES = ['varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext', 'enum'];
const TIMESTAMP_TYPES = ['bigint', 'int', 'integer', 'datetime', 'timestamp', 'varchar', 'text'];
const DATE_TYPES = ['date', 'datetime', 'timestamp', 'varchar', 'text'];
const BOOL_TYPES = ['tinyint', 'smallint', 'int', 'integer', 'bit', 'boolean'];

/**
 * ข้อมูลจำเพาะของโครงสร้างตารางฐานข้อมูลแบบเข้มงวด (P0-03 Strict Schema Specification & Legacy 8-Table Compatibility)
 * - 8 ตารางหลักเดิม (`work_groups`, `departments`, `procurement_categories`, `users`, `procurements`, `considerations`, `receivings`, `audit_logs`)
 *   เป็นตารางบังคับ (Critical Blocker หากตารางหรือคอลัมน์หลักหายไป)
 * - 21 คอลัมน์ส่วนขยายที่เพิ่มใน Standalone ถูกระบุ `optionalInLegacy: true`
 * - 4 ตารางเสริมใหม่ (`document_sequences`, `sessions`, `app_settings`, `backup_history`) ถูกระบุ `optionalInLegacy: true`
 *   เพื่อให้ระบบสามารถ Startup บนฐานข้อมูล Legacy 8 ตารางได้โดยไม่บังคับ Auto-Migrate และแจ้งเตือนใน Warnings
 */
export const STRICT_SCHEMA_SPEC: Record<string, TableSchemaSpec> = {
  work_groups: {
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      name: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      prefix: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 10 },
      is_active: { allowedTypes: BOOL_TYPES, nullable: false, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  departments: {
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [['work_group_id']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      name: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      prefix: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 10 },
      request_prefix: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 20, optionalInLegacy: true },
      work_group_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
      is_active: { allowedTypes: BOOL_TYPES, nullable: false, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  procurement_categories: {
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [['department_id']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      name: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      department_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      is_active: { allowedTypes: BOOL_TYPES, nullable: false, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  users: {
    primaryKey: ['id'],
    uniqueIndexes: [['username']],
    requiredIndexes: [['department_id'], ['status', 'role']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      username: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      password: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 60 },
      name: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      email: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 100, optionalInLegacy: true },
      role: { allowedTypes: TEXT_TYPES, nullable: false },
      department_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
      status: { allowedTypes: TEXT_TYPES, nullable: false },
      provider_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 50, optionalInLegacy: true },
      position: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 50, optionalInLegacy: true },
      license_no: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 50, optionalInLegacy: true },
      approved_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      approved_at: { allowedTypes: TIMESTAMP_TYPES, nullable: true, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  procurements: {
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [
      ['type', 'fiscal_year', 'is_deleted'],
      ['request_date'],
      ['request_id'],
      ['department_id'],
    ],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      request_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      request_date: { allowedTypes: DATE_TYPES, nullable: false, minLength: 10 },
      fiscal_year: { allowedTypes: ['int', 'integer', 'smallint', 'bigint'], nullable: false, optionalInLegacy: true },
      category: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      item_count: { allowedTypes: ['int', 'integer', 'smallint', 'bigint'], nullable: false },
      amount: {
        allowedTypes: ['decimal', 'numeric', 'real', 'double', 'float'],
        nullable: true,
        mustAllowNull: true,
        numericPrecision: 15,
        numericScale: 2,
      },
      company: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 100 },
      remarks: { allowedTypes: TEXT_TYPES, nullable: true },
      official_number: { allowedTypes: TEXT_TYPES, nullable: true, mustAllowNull: true, minLength: 50 },
      type: { allowedTypes: TEXT_TYPES, nullable: false },
      department_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
      created_by: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
      is_deleted: { allowedTypes: BOOL_TYPES, nullable: false, optionalInLegacy: true },
      deleted_at: { allowedTypes: TIMESTAMP_TYPES, nullable: true, optionalInLegacy: true },
      deleted_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      delete_reason: { allowedTypes: TEXT_TYPES, nullable: true, optionalInLegacy: true },
      is_locked: { allowedTypes: BOOL_TYPES, nullable: false, optionalInLegacy: true },
      locked_at: { allowedTypes: TIMESTAMP_TYPES, nullable: true, optionalInLegacy: true },
      locked_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      lock_reason: { allowedTypes: TEXT_TYPES, nullable: true, optionalInLegacy: true },
    },
  },
  considerations: {
    primaryKey: ['id'],
    uniqueIndexes: [['procurement_id']],
    requiredIndexes: [['request_id'], ['consideration_date']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      procurement_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30, optionalInLegacy: true },
      request_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      consideration_number: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      consideration_date: { allowedTypes: DATE_TYPES, nullable: false, minLength: 10 },
      created_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  receivings: {
    primaryKey: ['id'],
    uniqueIndexes: [['procurement_id']],
    requiredIndexes: [['request_id'], ['receive_date']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      procurement_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30, optionalInLegacy: true },
      request_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      delivery_note_no: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      receive_date: { allowedTypes: DATE_TYPES, nullable: false, minLength: 10 },
      created_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30, optionalInLegacy: true },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false, optionalInLegacy: true },
    },
  },
  audit_logs: {
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [['timestamp'], ['record_id'], ['action']],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      timestamp: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      user_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      user_name: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      action: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 20 },
      record_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
      request_id: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 50 },
      details: { allowedTypes: TEXT_TYPES, nullable: false },
      changes: { allowedTypes: ['json', ...TEXT_TYPES], nullable: true },
    },
  },
  document_sequences: {
    optionalInLegacy: true,
    primaryKey: ['scope_type', 'fiscal_year', 'scope_key'],
    uniqueIndexes: [],
    requiredIndexes: [],
    columns: {
      scope_type: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      fiscal_year: { allowedTypes: ['int', 'integer', 'smallint', 'bigint'], nullable: false },
      scope_key: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      current_seq: { allowedTypes: ['int', 'integer', 'bigint'], nullable: false },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
    },
  },
  sessions: {
    optionalInLegacy: true,
    primaryKey: ['token_hash'],
    uniqueIndexes: [],
    requiredIndexes: [['user_id'], ['expires_at']],
    columns: {
      token_hash: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 64 },
      user_id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      expires_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      revoked_at: { allowedTypes: TIMESTAMP_TYPES, nullable: true },
      ip_address: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
      user_agent: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 100 },
    },
  },
  app_settings: {
    optionalInLegacy: true,
    primaryKey: ['setting_key'],
    uniqueIndexes: [],
    requiredIndexes: [],
    columns: {
      setting_key: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 50 },
      setting_value: { allowedTypes: TEXT_TYPES, nullable: false },
      updated_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      updated_by: { allowedTypes: TEXT_TYPES, nullable: true, minLength: 30 },
    },
  },
  backup_history: {
    optionalInLegacy: true,
    primaryKey: ['id'],
    uniqueIndexes: [],
    requiredIndexes: [],
    columns: {
      id: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      filename: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 100 },
      created_at: { allowedTypes: TIMESTAMP_TYPES, nullable: false },
      created_by: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 30 },
      checksum_sha256: { allowedTypes: TEXT_TYPES, nullable: false, minLength: 64 },
      size_bytes: { allowedTypes: ['bigint', 'int', 'integer'], nullable: false },
      record_counts: { allowedTypes: ['json', ...TEXT_TYPES], nullable: false },
      notes: { allowedTypes: TEXT_TYPES, nullable: true },
    },
  },
};

/**
 * บัญชีรายชื่อตารางและคอลัมน์ที่จำเป็นต้องมีในฐานข้อมูล (สร้างจาก STRICT_SCHEMA_SPEC)
 */
export const REQUIRED_SCHEMA_DEFINITION: Record<string, string[]> = Object.fromEntries(
  Object.entries(STRICT_SCHEMA_SPEC).map(([table, spec]) => [
    table,
    Object.keys(spec.columns),
  ])
);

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

class AsyncSemaphore {
  private active = 0;
  private waitQueue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }
}

const txMutex = new AsyncMutex();
const legacySeqMutex = new AsyncMutex();
const mysqlTxSemaphore = new AsyncSemaphore(15);
const initializedSequenceScopes = new Set<string>();
const sequenceInitInFlight = new Map<string, Promise<void>>();
const legacyInMemorySequences = new Map<string, number>();

/** แผนที่โครงสร้างตารางและคอลัมน์ที่มีอยู่จริงในฐานข้อมูล (อัปเดตอัตโนมัติระหว่าง validateDatabaseCompatibility) */
const liveTableColumns = new Map<string, Set<string>>();
const liveColumnTypes = new Map<string, Map<string, string>>();

export const MYSQL_REQUIRED_CHARSET = 'utf8mb4';
export const MYSQL_REQUIRED_COLLATION = 'utf8mb4_unicode_ci';
export const MYSQL_SESSION_INIT_SQL = 'SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci';

export interface MysqlSessionCharsetDiagnostics {
  characterSetClient: string;
  characterSetConnection: string;
  characterSetResults: string;
  collationConnection: string;
  verified: boolean;
}

const verifiedMysqlPhysicalConnections = new WeakSet<object>();
const mysqlSessionInitInFlight = new WeakMap<object, Promise<MysqlSessionCharsetDiagnostics>>();
const mysqlLifecycleHookedConnections = new WeakSet<object>();

function shouldDestroyMysqlConnectionOnError(err: any): boolean {
  if (!err) return false;
  if (err.fatal === true) return true;
  const code = String(err.code || '');
  const errno = Number(err.errno || 0);
  return (
    code === 'PROTOCOL_CONNECTION_LOST' ||
    code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === 'ER_OPTION_PREVENTS_STATEMENT' ||
    code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' ||
    code === 'ER_READ_ONLY_MODE' ||
    code === 'ER_SERVER_SHUTDOWN' ||
    errno === 1290 ||
    errno === 1792 ||
    errno === 1836 ||
    errno === 1053
  );
}

/**
 * ตั้งค่าและตรวจสอบ Character Set / Collation ของ Physical Connection ทุกเส้นบน MySQL/MariaDB
 * ให้เป็น `utf8mb4` / `utf8mb4_unicode_ci` อย่างสมบูรณ์ก่อนรันคำสั่งใดๆ
 * เพื่อป้องกัน `init_connect = 'SET NAMES tis620'` ของ MariaDB ทำให้ข้อความภาษาไทยเพี้ยน
 */
export async function initializeMysqlConnectionSession(
  conn: {
    query: (sql: any, values?: any) => Promise<any>;
    destroy?: () => any;
    connection?: any;
  }
): Promise<MysqlSessionCharsetDiagnostics> {
  if (!conn) {
    throw new Error('[FAIL-CLOSED] Cannot initialize null MySQL connection.');
  }
  const physicalConn: any = conn.connection || conn;

  if (verifiedMysqlPhysicalConnections.has(physicalConn)) {
    return {
      characterSetClient: MYSQL_REQUIRED_CHARSET,
      characterSetConnection: MYSQL_REQUIRED_CHARSET,
      characterSetResults: MYSQL_REQUIRED_CHARSET,
      collationConnection: MYSQL_REQUIRED_COLLATION,
      verified: true,
    };
  }

  const existingInFlight = mysqlSessionInitInFlight.get(physicalConn);
  if (existingInFlight) {
    return existingInFlight;
  }

  const initPromise = (async (): Promise<MysqlSessionCharsetDiagnostics> => {
    try {
      await conn.query(MYSQL_SESSION_INIT_SQL);

      const [rows] = await conn.query(
        `SELECT
           @@character_set_client AS character_set_client,
           @@character_set_connection AS character_set_connection,
           @@character_set_results AS character_set_results,
           @@collation_connection AS collation_connection`
      );
      const row = Array.isArray(rows) ? rows[0] : rows;
      const diagnostics: MysqlSessionCharsetDiagnostics = {
        characterSetClient: String(row?.character_set_client || '').trim().toLowerCase(),
        characterSetConnection: String(row?.character_set_connection || '').trim().toLowerCase(),
        characterSetResults: String(row?.character_set_results || '').trim().toLowerCase(),
        collationConnection: String(row?.collation_connection || '').trim().toLowerCase(),
        verified: false,
      };

      if (
        diagnostics.characterSetClient !== MYSQL_REQUIRED_CHARSET ||
        diagnostics.characterSetConnection !== MYSQL_REQUIRED_CHARSET ||
        diagnostics.characterSetResults !== MYSQL_REQUIRED_CHARSET ||
        diagnostics.collationConnection !== MYSQL_REQUIRED_COLLATION
      ) {
        throw new Error(
          `[FAIL-CLOSED] MySQL/MariaDB session charset verification failed after '${MYSQL_SESSION_INIT_SQL}': ` +
            `character_set_client=${diagnostics.characterSetClient || 'unknown'}, ` +
            `character_set_connection=${diagnostics.characterSetConnection || 'unknown'}, ` +
            `character_set_results=${diagnostics.characterSetResults || 'unknown'}, ` +
            `collation_connection=${diagnostics.collationConnection || 'unknown'}`
        );
      }

      diagnostics.verified = true;

      if (!mysqlLifecycleHookedConnections.has(physicalConn)) {
        mysqlLifecycleHookedConnections.add(physicalConn);
        if (typeof physicalConn.once === 'function') {
          const invalidate = () => {
            verifiedMysqlPhysicalConnections.delete(physicalConn);
          };
          physicalConn.once('end', invalidate);
          physicalConn.once('error', invalidate);
          physicalConn.once('close', invalidate);
        }
        if (typeof physicalConn.reset === 'function') {
          const origReset = physicalConn.reset.bind(physicalConn);
          physicalConn.reset = (...args: any[]) => {
            verifiedMysqlPhysicalConnections.delete(physicalConn);
            return origReset(...args);
          };
        }
        if (typeof physicalConn.changeUser === 'function') {
          const origChangeUser = physicalConn.changeUser.bind(physicalConn);
          physicalConn.changeUser = (...args: any[]) => {
            verifiedMysqlPhysicalConnections.delete(physicalConn);
            return origChangeUser(...args);
          };
        }
      }

      verifiedMysqlPhysicalConnections.add(physicalConn);
      return diagnostics;
    } catch (err: any) {
      verifiedMysqlPhysicalConnections.delete(physicalConn);
      try {
        if (typeof conn.destroy === 'function') {
          conn.destroy();
        } else if (typeof physicalConn.destroy === 'function') {
          physicalConn.destroy();
        }
      } catch {
        // ignore destroy error
      }
      throw err;
    } finally {
      mysqlSessionInitInFlight.delete(physicalConn);
    }
  })();

  mysqlSessionInitInFlight.set(physicalConn, initPromise);
  return initPromise;
}

/**
 * ครอบ mysql2 PromisePool เพื่อให้ทุก getConnection(), query() และ execute()
 * บังคับรัน `SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci` และตรวจสอบตัวแปร Session เสร็จสมบูรณ์
 * ก่อนที่คำสั่ง SELECT / INSERT / UPDATE / Prepared Statement / Transaction ใดๆ จะทำงาน
 */
export function wrapMysqlPoolWithUtf8mb4(rawPool: mysql.Pool): mysql.Pool {
  const acquireVerifiedConnection = async (): Promise<mysql.PoolConnection> => {
    const conn = await rawPool.getConnection();
    await initializeMysqlConnectionSession(conn);
    return conn;
  };

  const runWithVerifiedConnection = async (
    method: 'query' | 'execute',
    sql: any,
    values?: any
  ): Promise<any> => {
    const conn = await acquireVerifiedConnection();
    let destroyed = false;
    try {
      return await (values !== undefined
        ? (conn as any)[method](sql, values)
        : (conn as any)[method](sql));
    } catch (err: any) {
      if (shouldDestroyMysqlConnectionOnError(err)) {
        destroyed = true;
        const physicalConn: any = (conn as any)?.connection || conn;
        verifiedMysqlPhysicalConnections.delete(physicalConn);
        try {
          conn.destroy();
        } catch {
          // ignore
        }
      }
      throw err;
    } finally {
      if (!destroyed) {
        conn.release();
      }
    }
  };

  return new Proxy(rawPool, {
    get(target, prop, receiver) {
      if (prop === 'getConnection') {
        return acquireVerifiedConnection;
      }
      if (prop === 'query') {
        return (sql: any, values?: any) => runWithVerifiedConnection('query', sql, values);
      }
      if (prop === 'execute') {
        return (sql: any, values?: any) => runWithVerifiedConnection('execute', sql, values);
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

let sqliteDb: BetterSqlite3.Database | null = null;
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

/**
 * ตรวจสอบว่ามีตารางที่ระบุอยู่ในฐานข้อมูลที่เชื่อมต่ออยู่จริงหรือไม่
 */
export function hasTable(tableName: string): boolean {
  const tLower = tableName.toLowerCase();
  if (liveTableColumns.size === 0) {
    return tLower in STRICT_SCHEMA_SPEC;
  }
  return liveTableColumns.has(tLower);
}

/**
 * ตรวจสอบว่าตารางมีคอลัมน์ที่ระบุอยู่ในฐานข้อมูลที่เชื่อมต่ออยู่จริงหรือไม่
 */
export function hasColumn(tableName: string, columnName: string): boolean {
  const tLower = tableName.toLowerCase();
  const cLower = columnName.toLowerCase();
  if (liveTableColumns.size === 0) {
    return Boolean(STRICT_SCHEMA_SPEC[tLower]?.columns[cLower]);
  }
  return liveTableColumns.get(tLower)?.has(cLower) ?? false;
}

/**
 * คืนชนิดข้อมูลของคอลัมน์ในฐานข้อมูลจริง (เช่น 'bigint', 'datetime', 'timestamp', 'date')
 */
export function getColumnDataType(tableName: string, columnName: string): string | null {
  const tLower = tableName.toLowerCase();
  const cLower = columnName.toLowerCase();
  return liveColumnTypes.get(tLower)?.get(cLower) ?? null;
}

/**
 * แปลงค่า Timestamp (Epoch Milliseconds) ให้ตรงกับชนิดคอลัมน์ในฐานข้อมูลจริง
 * - หากคอลัมน์เป็น DATETIME หรือ TIMESTAMP บน MariaDB จะแปลงเป็น 'YYYY-MM-DD HH:MM:SS'
 * - หากคอลัมน์เป็น BIGINT / INT จะคืนค่าตัวเลข Epoch Milliseconds ตามปกติ
 */
export function formatDbTimestamp(
  tableName: string,
  columnName: string,
  epochMs: number = Date.now()
): number | string {
  const dtype = getColumnDataType(tableName, columnName);
  if (dtype === 'datetime' || dtype === 'timestamp') {
    const d = new Date(epochMs);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
      d.getHours()
    )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  return epochMs;
}

/**
 * แปลงค่า Timestamp จากฐานข้อมูล (ไม่ว่าจะเป็น BIGINT Epoch ms, Unix seconds, Date Object หรือ DATETIME String)
 * ให้เป็นตัวเลข Epoch Milliseconds เสมอ
 */
export function parseDbTimestamp(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    return val > 0 && val < 10_000_000_000 ? val * 1000 : val;
  }
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  const str = String(val).trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return num > 0 && num < 10_000_000_000 ? num * 1000 : num;
  }
  const parsed = new Date(str).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * แปลงค่าวันที่จากฐานข้อมูล (MariaDB DATE / Date Object / ISO String / 'YYYY-MM-DD')
 * ให้เป็นรูปแบบมาตรฐาน 'YYYY-MM-DD' เสมอ
 */
export function normalizeDbDate(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
  }
  const str = String(val).trim();
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const d = new Date(str);
  if (!Number.isNaN(d.getTime())) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return str;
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
 * ตรวจสอบว่ามี Index (หรือ Prefix ของ Composite Index) ที่ครอบคลุมคอลัมน์ตามลำดับที่กำหนดหรือไม่
 */
function hasMatchingIndex(
  indexList: Array<{ unique: boolean; columns: string[] }>,
  requiredCols: string[],
  mustBeUnique: boolean
): boolean {
  const reqLower = requiredCols.map((c) => c.toLowerCase());
  return indexList.some((idx) => {
    if (mustBeUnique && !idx.unique) return false;
    if (idx.columns.length < reqLower.length) return false;
    if (mustBeUnique && idx.columns.length !== reqLower.length) return false;
    for (let i = 0; i < reqLower.length; i++) {
      if (idx.columns[i].toLowerCase() !== reqLower[i]) return false;
    }
    return true;
  });
}

/**
 * ตรวจสอบโครงสร้างตาราง คอลัมน์ ชนิดข้อมูล ความยาว ความแม่นยำทศนิยม NULL Constraint,
 * Primary Key, Composite PK ของตารางลำดับเลข, Unique Index, Secondary Index,
 * Storage Engine (InnoDB), Charset และ Collation แบบ Read-Only 100% (P0-03 & Legacy 8-Table Compatibility)
 *
 * หลักการแยก Data Integrity Blocker ออกจาก Performance / Legacy Warning ตาม SAM-DEV V1.1:
 *   - Critical Blocker (บล็อกการ Startup):
 *     1. ตารางหลัก 8 ตาราง (`work_groups`, `departments`, `procurement_categories`, `users`, `procurements`, `considerations`, `receivings`, `audit_logs`) หายไป
 *     2. คอลัมน์หลักใน 8 ตารางเดิมหายไป
 *     3. ชนิดข้อมูลของคอลัมน์หลักไม่เข้ากัน (Incompatible Data Type)
 *     4. คอลัมน์ที่ต้องอนุญาตค่า NULL (`mustAllowNull: true` เช่น `procurements.amount`, `procurements.official_number`) ถูกตั้งเป็น NOT NULL
 *     5. Storage Engine ของตารางที่มีอยู่ไม่ใช่ InnoDB (ไม่รองรับ Transaction)
 *     6. Primary Key ของตารางที่มีอยู่ไม่ตรงกับที่กำหนด (รวมถึง Composite PK ของ `document_sequences` หากมีตารางนี้)
 *   - Warning (แจ้งเตือนในรายงานแต่ไม่บล็อกการ Startup):
 *     1. ตารางเสริม 4 ตาราง (`document_sequences`, `sessions`, `app_settings`, `backup_history`) ยังไม่ถูกสร้างในฐานข้อมูลเดิม
 *     2. คอลัมน์ส่วนขยาย 21 คอลัมน์ (`optionalInLegacy: true`) ยังไม่ถูกเพิ่มในตารางเดิม
 *     3. คอลัมน์ในฐานข้อมูลเดิมอนุญาตให้เป็น NULL (`IS_NULLABLE = 'YES'`) ในขณะที่สเปกใหม่แนะนำให้เป็น `NOT NULL`
 *     4. Secondary Indexes หรือ Unique Indexes สำหรับเพิ่มประสิทธิภาพยังไม่ได้สร้าง
 */
export async function validateDatabaseCompatibility(): Promise<DatabaseCompatibilityReport> {
  const criticalBlockers: string[] = [];
  const warnings: string[] = [];
  const missingTables: string[] = [];
  const missingColumns: Array<{ table: string; column: string }> = [];
  const typeMismatches: string[] = [];
  const nullabilityMismatches: string[] = [];
  const primaryKeyIssues: string[] = [];
  const uniqueIndexIssues: string[] = [];
  const missingIndexes: string[] = [];
  const engineIssues: string[] = [];
  const charsetIssues: string[] = [];
  const collationIssues: string[] = [];
  let transactionCompatible = true;
  let sequenceCompositePkValid = true;
  let legacyCompatibleMode = false;

  liveTableColumns.clear();
  liveColumnTypes.clear();

  const dbName =
    activeEngine === 'mysql'
      ? process.env.PROCUREMENT_DB_NAME || 'unknown_mysql_db'
      : 'sqlite_local_db';

  if (activeEngine === 'mysql' && mysqlPool) {
    const [sessionRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT
         @@character_set_client AS character_set_client,
         @@character_set_connection AS character_set_connection,
         @@character_set_results AS character_set_results,
         @@collation_connection AS collation_connection`
    );
    const sess = sessionRows[0];
    const sessClient = String(sess?.character_set_client || '').trim().toLowerCase();
    const sessConn = String(sess?.character_set_connection || '').trim().toLowerCase();
    const sessResults = String(sess?.character_set_results || '').trim().toLowerCase();
    const sessCollation = String(sess?.collation_connection || '').trim().toLowerCase();
    if (
      sessClient !== MYSQL_REQUIRED_CHARSET ||
      sessConn !== MYSQL_REQUIRED_CHARSET ||
      sessResults !== MYSQL_REQUIRED_CHARSET ||
      sessCollation !== MYSQL_REQUIRED_COLLATION
    ) {
      const msg =
        `MySQL/MariaDB session charset mismatch: client=${sessClient || 'unknown'}, ` +
        `connection=${sessConn || 'unknown'}, results=${sessResults || 'unknown'}, ` +
        `collation=${sessCollation || 'unknown'} (expected ${MYSQL_REQUIRED_CHARSET}/${MYSQL_REQUIRED_COLLATION}).`;
      charsetIssues.push(msg);
      criticalBlockers.push(msg);
    }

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
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE,
              CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE,
              CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_KEY
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
       ORDER BY TABLE_NAME, ORDINAL_POSITION`
    );

    const colsByTable = new Map<string, Map<string, mysql.RowDataPacket>>();
    for (const row of colRows) {
      const tName = String(row.TABLE_NAME).toLowerCase();
      const cName = String(row.COLUMN_NAME).toLowerCase();
      const dType = String(row.DATA_TYPE || '').toLowerCase();
      if (!colsByTable.has(tName)) {
        colsByTable.set(tName, new Map());
      }
      colsByTable.get(tName)!.set(cName, row);

      if (!liveTableColumns.has(tName)) {
        liveTableColumns.set(tName, new Set());
      }
      liveTableColumns.get(tName)!.add(cName);

      if (!liveColumnTypes.has(tName)) {
        liveColumnTypes.set(tName, new Map());
      }
      liveColumnTypes.get(tName)!.set(cName, dType);
    }

    const [statRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE()
       ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`
    );

    const indexesByTable = new Map<
      string,
      Map<string, { unique: boolean; columns: string[] }>
    >();
    for (const row of statRows) {
      const tName = String(row.TABLE_NAME).toLowerCase();
      const idxName = String(row.INDEX_NAME);
      const colName = String(row.COLUMN_NAME).toLowerCase();
      const isUnique = Number(row.NON_UNIQUE) === 0;
      if (!indexesByTable.has(tName)) {
        indexesByTable.set(tName, new Map());
      }
      const tIdx = indexesByTable.get(tName)!;
      if (!tIdx.has(idxName)) {
        tIdx.set(idxName, { unique: isUnique, columns: [] });
      }
      tIdx.get(idxName)!.columns.push(colName);
    }

    for (const [reqTable, spec] of Object.entries(STRICT_SCHEMA_SPEC)) {
      const tLower = reqTable.toLowerCase();
      const tableMeta = existingTables.get(tLower);
      if (!tableMeta) {
        missingTables.push(reqTable);
        if (spec.optionalInLegacy) {
          legacyCompatibleMode = true;
          warnings.push(
            `[LEGACY_MODE] Supplemental table "${reqTable}" is not present; using legacy-compatible fallback.`
          );
        } else {
          criticalBlockers.push(`Missing required core table: ${reqTable}`);
        }
        continue;
      }

      // 1. Storage Engine & Transaction Compatibility (InnoDB Required)
      const engineUpper = tableMeta.engine.toUpperCase();
      if (engineUpper !== 'INNODB') {
        transactionCompatible = false;
        const msg = `Table "${reqTable}" uses storage engine "${tableMeta.engine}" instead of transactional InnoDB.`;
        engineIssues.push(msg);
        criticalBlockers.push(msg);
      }

      // 2. Table Charset & Collation (utf8mb4 Required for Thai numerals & text)
      const collationLower = tableMeta.collation.toLowerCase();
      if (!collationLower.startsWith('utf8mb4')) {
        const msg = `Table "${reqTable}" uses non-utf8mb4 collation "${tableMeta.collation}".`;
        charsetIssues.push(msg);
        collationIssues.push(msg);
        warnings.push(msg);
      } else if (
        collationLower !== 'utf8mb4_unicode_ci' &&
        collationLower !== 'utf8mb4_0900_ai_ci' &&
        collationLower !== 'utf8mb4_general_ci'
      ) {
        const warnMsg = `Table "${reqTable}" uses collation "${tableMeta.collation}" (recommended: utf8mb4_unicode_ci).`;
        collationIssues.push(warnMsg);
        warnings.push(warnMsg);
      }

      // 3. Columns: Existence, Data Types, Length, Numeric Precision/Scale, NULL Constraints
      const actualCols = colsByTable.get(tLower) || new Map();
      for (const [reqCol, colSpec] of Object.entries(spec.columns)) {
        const cLower = reqCol.toLowerCase();
        const colRow = actualCols.get(cLower);
        if (!colRow) {
          missingColumns.push({ table: reqTable, column: reqCol });
          if (colSpec.optionalInLegacy) {
            legacyCompatibleMode = true;
            warnings.push(
              `[LEGACY_SCHEMA] Optional extended column ${reqTable}.${reqCol} is not present in legacy table.`
            );
          } else {
            criticalBlockers.push(`Missing required column: ${reqTable}.${reqCol}`);
          }
          continue;
        }

        const dataType = String(colRow.DATA_TYPE || '').toLowerCase();
        if (!colSpec.allowedTypes.includes(dataType)) {
          const msg = `Column ${reqTable}.${reqCol} has incompatible data type "${dataType}" (expected one of: ${colSpec.allowedTypes.join(', ')}).`;
          typeMismatches.push(msg);
          criticalBlockers.push(msg);
        }

        if (
          colSpec.minLength !== undefined &&
          dataType === 'varchar' &&
          colRow.CHARACTER_MAXIMUM_LENGTH !== null &&
          Number(colRow.CHARACTER_MAXIMUM_LENGTH) < colSpec.minLength
        ) {
          const len = Number(colRow.CHARACTER_MAXIMUM_LENGTH);
          const msg = `Column ${reqTable}.${reqCol} VARCHAR length (${len}) is smaller than recommended (${colSpec.minLength}).`;
          if (len < 10) {
            typeMismatches.push(msg);
            criticalBlockers.push(msg);
          } else {
            warnings.push(msg);
          }
        }

        if (
          colSpec.numericPrecision !== undefined &&
          (dataType === 'decimal' || dataType === 'numeric')
        ) {
          const prec = Number(colRow.NUMERIC_PRECISION ?? 0);
          const scale = Number(colRow.NUMERIC_SCALE ?? 0);
          if (
            prec < colSpec.numericPrecision ||
            (colSpec.numericScale !== undefined && scale !== colSpec.numericScale)
          ) {
            const msg = `Column ${reqTable}.${reqCol} DECIMAL precision/scale (${prec},${scale}) differs from recommended (${colSpec.numericPrecision},${colSpec.numericScale ?? 0}).`;
            if (prec < 10 || (colSpec.numericScale !== undefined && scale < colSpec.numericScale)) {
              typeMismatches.push(msg);
              criticalBlockers.push(msg);
            } else {
              warnings.push(msg);
            }
          }
        }

        const actualNullable = String(colRow.IS_NULLABLE || '').toUpperCase() === 'YES';
        if (colSpec.mustAllowNull && !actualNullable) {
          const msg = `Column ${reqTable}.${reqCol} MUST allow NULL values (is_nullable=false, required=true).`;
          nullabilityMismatches.push(msg);
          criticalBlockers.push(msg);
        } else if (colSpec.nullable !== actualNullable) {
          const msg = `Column ${reqTable}.${reqCol} NULL constraint notice: is_nullable=${actualNullable}, recommended=${colSpec.nullable}.`;
          nullabilityMismatches.push(msg);
          warnings.push(msg);
        }
      }

      // 4. Primary Key & Sequence Composite Primary Key
      const tIndexesMap = indexesByTable.get(tLower) || new Map();
      const pkEntry = tIndexesMap.get('PRIMARY');
      const expectedPk = spec.primaryKey.map((c: string) => c.toLowerCase());
      const actualPk = pkEntry ? pkEntry.columns.map((c: string) => c.toLowerCase()) : [];

      const pkMatches =
        actualPk.length === expectedPk.length &&
        expectedPk.every((col, i) => actualPk[i] === col);

      if (!pkMatches) {
        const msg = `Table "${reqTable}" primary key [${actualPk.join(', ')}] does not match required primary key [${expectedPk.join(', ')}].`;
        primaryKeyIssues.push(msg);
        criticalBlockers.push(msg);
        if (reqTable === 'document_sequences') {
          sequenceCompositePkValid = false;
        }
      }

      // 5. Unique Indexes (Performance / Constraint Warning if missing in legacy database)
      const allTableIndexes = Array.from(tIndexesMap.values());
      for (const reqUnique of spec.uniqueIndexes) {
        if (!hasMatchingIndex(allTableIndexes, reqUnique, true)) {
          const msg = `Table "${reqTable}" is missing recommended UNIQUE index on (${reqUnique.join(', ')}).`;
          uniqueIndexIssues.push(msg);
          warnings.push(msg);
        }
      }

      // 6. Required Secondary Indexes (Performance Warning if missing in legacy database)
      for (const reqIdx of spec.requiredIndexes) {
        const allColsExist = reqIdx.every((c) => actualCols.has(c.toLowerCase()));
        if (!allColsExist) continue;
        if (!hasMatchingIndex(allTableIndexes, reqIdx, false)) {
          const msg = `Table "${reqTable}" is missing recommended performance index on (${reqIdx.join(', ')}).`;
          missingIndexes.push(msg);
          warnings.push(msg);
        }
      }
    }
  } else if (sqliteDb) {
    const tableRows = sqliteDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>;
    const existingTables = new Set(tableRows.map((r) => r.name.toLowerCase()));

    for (const [reqTable, spec] of Object.entries(STRICT_SCHEMA_SPEC)) {
      const tLower = reqTable.toLowerCase();
      if (!existingTables.has(tLower)) {
        missingTables.push(reqTable);
        if (spec.optionalInLegacy) {
          legacyCompatibleMode = true;
          warnings.push(
            `[LEGACY_MODE] Supplemental table "${reqTable}" is not present; using legacy-compatible fallback.`
          );
        } else {
          criticalBlockers.push(`Missing required core table: ${reqTable}`);
        }
        continue;
      }

      const colInfo = sqliteDb
        .prepare(`PRAGMA table_info(${reqTable})`)
        .all() as Array<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>;

      const actualCols = new Map<
        string,
        { name: string; type: string; notnull: number; pk: number }
      >();
      liveTableColumns.set(tLower, new Set());
      liveColumnTypes.set(tLower, new Map());

      for (const c of colInfo) {
        const cLower = c.name.toLowerCase();
        const baseType = String(c.type || '').toLowerCase().split('(')[0].trim();
        actualCols.set(cLower, c);
        liveTableColumns.get(tLower)!.add(cLower);
        liveColumnTypes.get(tLower)!.set(cLower, baseType);
      }

      for (const [reqCol, colSpec] of Object.entries(spec.columns)) {
        const cInfo = actualCols.get(reqCol.toLowerCase());
        if (!cInfo) {
          missingColumns.push({ table: reqTable, column: reqCol });
          if (colSpec.optionalInLegacy) {
            legacyCompatibleMode = true;
            warnings.push(
              `[LEGACY_SCHEMA] Optional extended column ${reqTable}.${reqCol} is not present in legacy table.`
            );
          } else {
            criticalBlockers.push(`Missing required column: ${reqTable}.${reqCol}`);
          }
          continue;
        }
        const isPkCol = cInfo.pk > 0;
        const actualNullable = isPkCol ? false : cInfo.notnull === 0;
        if (colSpec.mustAllowNull && !actualNullable) {
          const msg = `Column ${reqTable}.${reqCol} MUST allow NULL values (is_nullable=false, required=true).`;
          nullabilityMismatches.push(msg);
          criticalBlockers.push(msg);
        } else if (colSpec.nullable !== actualNullable) {
          const msg = `Column ${reqTable}.${reqCol} NULL constraint notice: is_nullable=${actualNullable}, recommended=${colSpec.nullable}.`;
          nullabilityMismatches.push(msg);
          warnings.push(msg);
        }
      }

      // Check SQLite Primary Key order
      const pkCols = colInfo
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name.toLowerCase());
      const expectedPk = spec.primaryKey.map((c) => c.toLowerCase());
      const pkMatches =
        pkCols.length === expectedPk.length &&
        expectedPk.every((col, i) => pkCols[i] === col);
      if (!pkMatches) {
        const msg = `Table "${reqTable}" primary key [${pkCols.join(', ')}] does not match required primary key [${expectedPk.join(', ')}].`;
        primaryKeyIssues.push(msg);
        criticalBlockers.push(msg);
        if (reqTable === 'document_sequences') {
          sequenceCompositePkValid = false;
        }
      }

      // Check SQLite Unique & Secondary Indexes
      const idxList = sqliteDb
        .prepare(`PRAGMA index_list(${reqTable})`)
        .all() as Array<{ name: string; unique: number }>;
      const allTableIndexes: Array<{ unique: boolean; columns: string[] }> = [
        { unique: true, columns: pkCols },
      ];
      for (const idx of idxList) {
        const info = sqliteDb
          .prepare(`PRAGMA index_info("${idx.name}")`)
          .all() as Array<{ seqno: number; name: string }>;
        const cols = info
          .sort((a, b) => a.seqno - b.seqno)
          .map((x) => x.name.toLowerCase());
        allTableIndexes.push({ unique: idx.unique === 1, columns: cols });
      }

      for (const reqUnique of spec.uniqueIndexes) {
        if (!hasMatchingIndex(allTableIndexes, reqUnique, true)) {
          const msg = `Table "${reqTable}" is missing recommended UNIQUE index on (${reqUnique.join(', ')}).`;
          uniqueIndexIssues.push(msg);
          warnings.push(msg);
        }
      }

      for (const reqIdx of spec.requiredIndexes) {
        const allColsExist = reqIdx.every((c) => actualCols.has(c.toLowerCase()));
        if (!allColsExist) continue;
        if (!hasMatchingIndex(allTableIndexes, reqIdx, false)) {
          const msg = `Table "${reqTable}" is missing recommended performance index on (${reqIdx.join(', ')}).`;
          missingIndexes.push(msg);
          warnings.push(msg);
        }
      }
    }
  } else {
    criticalBlockers.push('Database connection is not initialized.');
    transactionCompatible = false;
    sequenceCompositePkValid = false;
  }

  let summaryCounts: DatabaseCompatibilityReport['summaryCounts'] | undefined;
  const compatible = criticalBlockers.length === 0;

  if (compatible) {
    try {
      const [uRows, pRows] = await Promise.all([
        rawQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM users`),
        rawQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`),
      ]);
      let sequencesCount = 0;
      if (hasTable('document_sequences')) {
        const sRows = await rawQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM document_sequences`
        );
        sequencesCount = Number(sRows[0]?.cnt ?? 0);
      }
      summaryCounts = {
        usersCount: Number(uRows[0]?.cnt ?? 0),
        procurementsCount: Number(pRows[0]?.cnt ?? 0),
        sequencesCount,
      };
    } catch {
      // ignore count error during audit
    }
  }

  const report: DatabaseCompatibilityReport = {
    compatible,
    legacyCompatibleMode,
    engine: activeEngine,
    databaseName: dbName,
    checkedAt: new Date().toISOString(),
    criticalBlockers,
    warnings,
    missingTables,
    missingColumns,
    typeMismatches,
    nullabilityMismatches,
    primaryKeyIssues,
    uniqueIndexIssues,
    missingIndexes,
    engineIssues,
    charsetIssues,
    collationIssues,
    transactionCompatible,
    sequenceCompositePkValid,
    engineWarnings: engineIssues,
    charsetWarnings: [...charsetIssues, ...collationIssues],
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
 * เชื่อมต่อฐานข้อมูลอย่างเดียวโดยไม่รัน Migration, Seed, Backfill หรือบล็อก Schema (P0-02 Step 1: Connect Database Only)
 */
export async function connectDatabaseOnly(customSqlitePath?: string): Promise<'mysql' | 'sqlite'> {
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    validateProductionDatabaseEnv(process.env);
  }

  const requestedEngine = (process.env.PROCUREMENT_DB_ENGINE || '').toLowerCase();

  if (requestedEngine === 'mysql' && process.env.PROCUREMENT_DB_HOST) {
    if (mysqlPool && activeEngine === 'mysql') {
      dbInitialized = true;
      return 'mysql';
    }
    let createdPool: mysql.Pool | null = null;
    try {
      const rawPool = mysql.createPool({
        host: process.env.PROCUREMENT_DB_HOST,
        port: Number(process.env.PROCUREMENT_DB_PORT || 3306),
        user: process.env.PROCUREMENT_DB_USER || 'root',
        password: process.env.PROCUREMENT_DB_PASSWORD || '',
        database: process.env.PROCUREMENT_DB_NAME || 'procurement_standalone_test',
        waitForConnections: true,
        connectionLimit: Number(process.env.PROCUREMENT_DB_POOL_LIMIT || process.env.PROCUREMENT_DB_CONNECTION_LIMIT || 25),
        queueLimit: 0,
        connectTimeout: Number(process.env.PROCUREMENT_DB_CONNECT_TIMEOUT_MS || 15000),
        charset: 'utf8mb4',
        decimalNumbers: false,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: false,
      });
      createdPool = wrapMysqlPoolWithUtf8mb4(rawPool);
      const conn = await createdPool.getConnection();
      conn.release();
      mysqlPool = createdPool;
      activeEngine = 'mysql';
      dbInitialized = true;
      return 'mysql';
    } catch (err: any) {
      dbInitialized = false;
      if (createdPool) {
        try {
          await createdPool.end();
        } catch {
          // ignore
        }
      }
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
          `[FAIL-CLOSED] MySQL connection failed (${err?.message || 'unknown error'}). Refusing to fallback to SQLite.`
        );
      }
      console.warn(
        `[Database] MySQL at ${process.env.PROCUREMENT_DB_HOST} not reachable in local sandbox; falling back to SQLite for development.`
      );
    }
  }

  if (isProd) {
    throw new Error(
      '[FAIL-CLOSED] Production strictly requires a valid MySQL database connection. SQLite is forbidden in production.'
    );
  }

  if (sqliteDb && activeEngine === 'sqlite' && !customSqlitePath) {
    dbInitialized = true;
    return 'sqlite';
  }

  const dbFilePath =
    customSqlitePath ||
    process.env.PROCUREMENT_SQLITE_PATH ||
    ':memory:';

  if (dbFilePath !== ':memory:') {
    const dir = path.dirname(dbFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  // Lazy-load better-sqlite3 native module ONLY when SQLite engine is explicitly used in dev/test (P0-01)
  const { default: SqliteDatabase } = await import('better-sqlite3');
  sqliteDb = new SqliteDatabase(dbFilePath);
  sqliteDb.pragma('journal_mode = WAL');
  sqliteDb.pragma('foreign_keys = ON');
  sqliteDb.pragma('busy_timeout = 5000');
  activeEngine = 'sqlite';
  dbInitialized = true;
  return 'sqlite';
}

/**
 * ฟังก์ชันเริ่มต้นการเชื่อมต่อฐานข้อมูลสำหรับแอปพลิเคชัน (Database Startup)
 * - ในโหมด Production: เชื่อมต่อ MySQL ที่มีอยู่แล้ว และตรวจ Schema แบบ Read-Only เท่านั้น (Fail-Closed)
 *   ห้ามรัน Migration, Seed หรือ Backfill อัตโนมัติเด็ดขาด
 * - ในโหมด Development / Test: รองรับ SQLite หรือ MySQL และรัน Migration/Seed เฉพาะเมื่อไม่ได้ถูกปิดไว้
 */
export async function initDatabase(customSqlitePath?: string): Promise<void> {
  if (dbInitialized && !customSqlitePath) return;

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    validateProductionDatabaseEnv(process.env);
  }

  const autoMigrateAllowed = !isProd && process.env.AUTO_MIGRATE !== 'false';
  const seedAllowed = !isProd && process.env.SKIP_INITIAL_SEED !== 'true';
  const backfillAllowed = !isProd && process.env.AUTO_BACKFILL !== 'false';

  await connectDatabaseOnly(customSqlitePath);

  if (autoMigrateAllowed) {
    await runSafeMigrations({ approved: true });
  }

  const compat = await validateDatabaseCompatibility();
  if (!compat.compatible) {
    dbInitialized = false;
    logger.error('Database schema compatibility check failed', compat);
    throw new Error(
      `[FAIL-CLOSED] Database schema is incompatible. Critical blockers: [${compat.criticalBlockers.join(
        ' | '
      )}]`
    );
  }

  if (compat.warnings.length > 0) {
    logger.warn('Database schema validated with legacy compatibility warnings', {
      engine: activeEngine,
      database: compat.databaseName,
      legacyCompatibleMode: compat.legacyCompatibleMode,
      warningsCount: compat.warnings.length,
    });
  }

  if (seedAllowed) {
    await seedInitialTestEnvironmentIfEmpty();
  }
  if (backfillAllowed) {
    await backfillOtherOfficialNumbersIfNeeded();
  }

  if (activeEngine === 'mysql') {
    logger.info('Connected to MySQL database and verified schema compatibility', {
      engine: 'mysql',
      host: process.env.PROCUREMENT_DB_HOST,
      database: process.env.PROCUREMENT_DB_NAME,
      legacyCompatibleMode: compat.legacyCompatibleMode,
      warningsCount: compat.warnings.length,
    });
  }
}

/**
 * ปิดการเชื่อมต่อฐานข้อมูลอย่างปลอดภัยเมื่อหยุดบริการ (Graceful Shutdown)
 */
export async function closeDatabase(): Promise<void> {
  initializedSequenceScopes.clear();
  sequenceInitInFlight.clear();
  legacyInMemorySequences.clear();
  liveTableColumns.clear();
  liveColumnTypes.clear();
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
 * รีเซ็ตฐานข้อมูลสำหรับการทดสอบอัตโนมัติ (P0-04: ห้ามเปลี่ยน MySQL ไปใช้ SQLite ในสภาพแวดล้อมทดสอบ MySQL)
 */
export async function resetTestDatabase(sqlitePath = ':memory:'): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[FAIL-CLOSED] resetTestDatabase is forbidden in production.');
  }
  initializedSequenceScopes.clear();
  sequenceInitInFlight.clear();
  legacyInMemorySequences.clear();

  const requestedEngine = (process.env.PROCUREMENT_DB_ENGINE || '').toLowerCase();
  if (requestedEngine === 'mysql' && process.env.PROCUREMENT_DB_HOST) {
    await connectDatabaseOnly();
    if (activeEngine !== 'mysql') {
      throw new Error('[FAIL-CLOSED] Expected activeEngine=mysql in MySQL test environment.');
    }
    await runSafeMigrations({ approved: true });

    // ล้างข้อมูลทดสอบเดิมตามลำดับ Foreign Key เพื่อเริ่มชุดทดสอบบน MySQL จริงอย่างสะอาด
    const tablesToClear = [
      'receivings',
      'considerations',
      'procurements',
      'audit_logs',
      'sessions',
      'document_sequences',
      'backup_history',
      'app_settings',
      'users',
      'procurement_categories',
      'departments',
      'work_groups',
    ];
    for (const tbl of tablesToClear) {
      await dbExecute(`DELETE FROM ${tbl}`);
    }
    initializedSequenceScopes.clear();
    sequenceInitInFlight.clear();

    const compat = await validateDatabaseCompatibility();
    if (!compat.compatible) {
      throw new Error(
        `[FAIL-CLOSED] MySQL test schema incompatible after migration: ${compat.criticalBlockers.join(' | ')}`
      );
    }

    if (process.env.SKIP_INITIAL_SEED !== 'true') {
      await seedInitialTestEnvironmentIfEmpty();
    }
    return;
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
export function isTransientLockError(err: any): boolean {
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
 *   พร้อมระบบ Automatic Retry เมื่อเกิด Deadlock (สูงสุด 15 ครั้ง)
 * - บน SQLite: ใช้ `BEGIN IMMEDIATE TRANSACTION` ร่วมกับ `txMutex`
 */
export async function withTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>,
  meta?: { correlationId?: string; operation?: string }
): Promise<T> {
  if (!dbInitialized) {
    await initDatabase();
  }

  const correlationId = meta?.correlationId || `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const txStartMs = Date.now();

  if (activeEngine === 'mysql' && mysqlPool) {
    return mysqlTxSemaphore.run(async () => {
      const maxAttempts = 15;
      let deadlockRetryCount = 0;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const attemptStartMs = Date.now();
        const conn = await mysqlPool!.getConnection();
        let connStatus = 'acquired';
        let destroyConnOnExit = false;
        try {
          await conn.beginTransaction();
          connStatus = 'in_transaction';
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
          connStatus = 'committed';
          if (deadlockRetryCount > 0) {
            logger.info('MySQL transaction succeeded after deadlock retry', {
              correlationId,
              operation: meta?.operation || 'withTransaction',
              attempt,
              deadlockRetryCount,
              connectionStatus: connStatus,
              durationMs: Date.now() - txStartMs,
            });
          }
          return result;
        } catch (err: any) {
          if (shouldDestroyMysqlConnectionOnError(err)) {
            destroyConnOnExit = true;
          }
          try {
            await conn.rollback();
            connStatus = 'rolled_back';
          } catch {
            connStatus = 'rollback_failed';
            destroyConnOnExit = true;
          }
          const isTransient = isTransientLockError(err);
          if (attempt < maxAttempts && isTransient) {
            deadlockRetryCount += 1;
            const backoffMs = Math.min(15 * attempt + Math.floor(Math.random() * 35), 250);
            logger.warn('Transient MySQL lock/deadlock detected; retrying entire transaction', {
              correlationId,
              operation: meta?.operation || 'withTransaction',
              dbErrorCode: err?.code || String(err?.errno || 'UNKNOWN'),
              sqlState: err?.sqlState || 'N/A',
              attempt,
              deadlockRetryCount,
              connectionStatus: connStatus,
              attemptDurationMs: Date.now() - attemptStartMs,
              totalDurationMs: Date.now() - txStartMs,
              backoffMs,
            });
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          if (isTransient || err?.code || err?.sqlState) {
            logger.error('MySQL transaction failed', {
              correlationId,
              operation: meta?.operation || 'withTransaction',
              dbErrorCode: err?.code || String(err?.errno || 'UNKNOWN'),
              sqlState: err?.sqlState || 'N/A',
              attempt,
              deadlockRetryCount,
              connectionStatus: connStatus,
              durationMs: Date.now() - txStartMs,
            });
          }
          throw err;
        } finally {
          if (destroyConnOnExit) {
            const physicalConn: any = (conn as any)?.connection || conn;
            verifiedMysqlPhysicalConnections.delete(physicalConn);
            try {
              conn.destroy();
            } catch {
              // ignore
            }
          } else {
            conn.release();
          }
        }
      }
      throw new Error('MySQL transaction retry limit exceeded');
    });
  }

  return txMutex.runExclusive(async () => {
    if (!sqliteDb) throw new Error('SQLite database not initialized');
    const maxAttempts = 15;
    let deadlockRetryCount = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
      } catch (err: any) {
        if (sqliteDb.inTransaction) {
          sqliteDb.exec('ROLLBACK');
        }
        if (attempt < maxAttempts && isTransientLockError(err)) {
          deadlockRetryCount += 1;
          const backoffMs = 10 * attempt;
          logger.warn('Transient SQLite lock detected; retrying entire transaction', {
            correlationId,
            dbErrorCode: err?.code || 'SQLITE_BUSY',
            attempt,
            deadlockRetryCount,
            durationMs: Date.now() - txStartMs,
          });
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      }
    }
    throw new Error('Transaction retry limit exceeded');
  });
}

/**
 * คืนรายการคำสั่ง SQL ทั้งหมดของ Migration Plan สำหรับแสดงในโหมด Dry-Run และรันในโหมด Approved (P0-02)
 */
export function getMigrationPlan(engine: 'mysql' | 'sqlite' = activeEngine): {
  version: string;
  tableStatements: string[];
  columnAlterStatements: Array<{ table: string; column: string; sql: string }>;
  indexStatements: Array<{ table: string; indexName: string; sql: string }>;
} {
  const tableSuffix =
    engine === 'mysql'
      ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
      : '';

  const tableStatements = [
    `CREATE TABLE IF NOT EXISTS work_groups (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      prefix VARCHAR(30) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS departments (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      prefix VARCHAR(50) NULL,
      request_prefix VARCHAR(100) NULL,
      work_group_id VARCHAR(50) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS procurement_categories (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      department_id VARCHAR(50) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )${tableSuffix}`,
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
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS procurements (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      request_id VARCHAR(100) NOT NULL,
      request_date VARCHAR(20) NOT NULL,
      fiscal_year INT NOT NULL,
      category VARCHAR(255) NOT NULL,
      item_count INT NOT NULL DEFAULT 1,
      amount DECIMAL(15, 2) NULL DEFAULT NULL,
      company VARCHAR(255) NULL,
      remarks TEXT NULL,
      official_number VARCHAR(100) NULL,
      type VARCHAR(30) NOT NULL DEFAULT 'PURCHASE',
      department_id VARCHAR(50) NULL,
      created_by VARCHAR(50) NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      is_deleted TINYINT(1) NOT NULL DEFAULT 0,
      deleted_at BIGINT NULL,
      deleted_by VARCHAR(100) NULL,
      delete_reason TEXT NULL,
      is_locked TINYINT(1) NOT NULL DEFAULT 0,
      locked_at BIGINT NULL,
      locked_by VARCHAR(100) NULL,
      lock_reason TEXT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS considerations (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      procurement_id VARCHAR(50) NOT NULL UNIQUE,
      request_id VARCHAR(100) NOT NULL,
      consideration_number VARCHAR(100) NOT NULL,
      consideration_date VARCHAR(20) NOT NULL,
      created_by VARCHAR(50) NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS receivings (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      procurement_id VARCHAR(50) NOT NULL UNIQUE,
      request_id VARCHAR(100) NOT NULL,
      delivery_note_no VARCHAR(100) NOT NULL,
      receive_date VARCHAR(20) NOT NULL,
      created_by VARCHAR(50) NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      timestamp BIGINT NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      user_name VARCHAR(255) NOT NULL,
      action VARCHAR(50) NOT NULL,
      record_id VARCHAR(50) NULL,
      request_id VARCHAR(100) NULL,
      details TEXT NOT NULL,
      changes JSON NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS document_sequences (
      scope_type VARCHAR(50) NOT NULL,
      fiscal_year INT NOT NULL,
      scope_key VARCHAR(120) NOT NULL,
      current_seq INT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (scope_type, fiscal_year, scope_key)
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash VARCHAR(128) NOT NULL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      revoked_at BIGINT NULL,
      ip_address VARCHAR(64) NULL,
      user_agent VARCHAR(255) NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at BIGINT NOT NULL,
      updated_by VARCHAR(50) NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS backup_history (
      id VARCHAR(50) NOT NULL PRIMARY KEY,
      filename VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL,
      created_by VARCHAR(100) NOT NULL,
      checksum_sha256 VARCHAR(64) NOT NULL,
      size_bytes BIGINT NOT NULL,
      record_counts JSON NOT NULL,
      notes TEXT NULL
    )${tableSuffix}`,
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) NOT NULL PRIMARY KEY,
      applied_at BIGINT NOT NULL,
      checksum VARCHAR(64) NOT NULL
    )${tableSuffix}`,
  ];

  // รายการคอลัมน์ส่วนขยาย 21 คอลัมน์ สำหรับการอัปเกรดตาราง Legacy เดิมแบบไม่ทำลายข้อมูล (เมื่อระบุ --approve-migrations)
  const columnAlterStatements: Array<{ table: string; column: string; sql: string }> = [
    { table: 'work_groups', column: 'created_at', sql: 'ALTER TABLE work_groups ADD COLUMN created_at BIGINT NULL' },
    { table: 'work_groups', column: 'updated_at', sql: 'ALTER TABLE work_groups ADD COLUMN updated_at BIGINT NULL' },
    { table: 'departments', column: 'created_at', sql: 'ALTER TABLE departments ADD COLUMN created_at BIGINT NULL' },
    { table: 'departments', column: 'updated_at', sql: 'ALTER TABLE departments ADD COLUMN updated_at BIGINT NULL' },
    { table: 'procurement_categories', column: 'created_at', sql: 'ALTER TABLE procurement_categories ADD COLUMN created_at BIGINT NULL' },
    { table: 'procurement_categories', column: 'updated_at', sql: 'ALTER TABLE procurement_categories ADD COLUMN updated_at BIGINT NULL' },
    { table: 'users', column: 'provider_id', sql: 'ALTER TABLE users ADD COLUMN provider_id VARCHAR(100) NULL' },
    { table: 'users', column: 'position', sql: 'ALTER TABLE users ADD COLUMN position VARCHAR(150) NULL' },
    { table: 'users', column: 'license_no', sql: 'ALTER TABLE users ADD COLUMN license_no VARCHAR(100) NULL' },
    { table: 'users', column: 'approved_by', sql: 'ALTER TABLE users ADD COLUMN approved_by VARCHAR(50) NULL' },
    { table: 'users', column: 'approved_at', sql: 'ALTER TABLE users ADD COLUMN approved_at BIGINT NULL' },
    { table: 'users', column: 'updated_at', sql: 'ALTER TABLE users ADD COLUMN updated_at BIGINT NULL' },
    { table: 'procurements', column: 'fiscal_year', sql: 'ALTER TABLE procurements ADD COLUMN fiscal_year INT NULL' },
    { table: 'procurements', column: 'updated_at', sql: 'ALTER TABLE procurements ADD COLUMN updated_at BIGINT NULL' },
    { table: 'procurements', column: 'delete_reason', sql: 'ALTER TABLE procurements ADD COLUMN delete_reason TEXT NULL' },
    { table: 'procurements', column: 'lock_reason', sql: 'ALTER TABLE procurements ADD COLUMN lock_reason TEXT NULL' },
    { table: 'considerations', column: 'created_by', sql: 'ALTER TABLE considerations ADD COLUMN created_by VARCHAR(50) NULL' },
    { table: 'considerations', column: 'created_at', sql: 'ALTER TABLE considerations ADD COLUMN created_at BIGINT NULL' },
    { table: 'considerations', column: 'updated_at', sql: 'ALTER TABLE considerations ADD COLUMN updated_at BIGINT NULL' },
    { table: 'receivings', column: 'created_by', sql: 'ALTER TABLE receivings ADD COLUMN created_by VARCHAR(50) NULL' },
    { table: 'receivings', column: 'updated_at', sql: 'ALTER TABLE receivings ADD COLUMN updated_at BIGINT NULL' },
  ];

  const indexStatements: Array<{ table: string; indexName: string; sql: string }> = [
    {
      table: 'departments',
      indexName: 'idx_departments_work_group',
      sql: 'CREATE INDEX idx_departments_work_group ON departments (work_group_id)',
    },
    {
      table: 'procurement_categories',
      indexName: 'idx_categories_department',
      sql: 'CREATE INDEX idx_categories_department ON procurement_categories (department_id)',
    },
    {
      table: 'users',
      indexName: 'idx_users_department',
      sql: 'CREATE INDEX idx_users_department ON users (department_id)',
    },
    {
      table: 'users',
      indexName: 'idx_users_status_role',
      sql: 'CREATE INDEX idx_users_status_role ON users (status, role)',
    },
    {
      table: 'procurements',
      indexName: 'idx_procurements_type_fy',
      sql: 'CREATE INDEX idx_procurements_type_fy ON procurements (type, fiscal_year, is_deleted)',
    },
    {
      table: 'procurements',
      indexName: 'idx_procurements_req_date',
      sql: 'CREATE INDEX idx_procurements_req_date ON procurements (request_date)',
    },
    {
      table: 'procurements',
      indexName: 'idx_procurements_req_id',
      sql: 'CREATE INDEX idx_procurements_req_id ON procurements (request_id)',
    },
    {
      table: 'procurements',
      indexName: 'idx_procurements_dept',
      sql: 'CREATE INDEX idx_procurements_dept ON procurements (department_id)',
    },
    {
      table: 'considerations',
      indexName: 'idx_considerations_req_id',
      sql: 'CREATE INDEX idx_considerations_req_id ON considerations (request_id)',
    },
    {
      table: 'considerations',
      indexName: 'idx_considerations_date',
      sql: 'CREATE INDEX idx_considerations_date ON considerations (consideration_date)',
    },
    {
      table: 'receivings',
      indexName: 'idx_receivings_req_id',
      sql: 'CREATE INDEX idx_receivings_req_id ON receivings (request_id)',
    },
    {
      table: 'receivings',
      indexName: 'idx_receivings_date',
      sql: 'CREATE INDEX idx_receivings_date ON receivings (receive_date)',
    },
    {
      table: 'audit_logs',
      indexName: 'idx_audit_timestamp',
      sql: 'CREATE INDEX idx_audit_timestamp ON audit_logs (timestamp)',
    },
    {
      table: 'audit_logs',
      indexName: 'idx_audit_record_id',
      sql: 'CREATE INDEX idx_audit_record_id ON audit_logs (record_id)',
    },
    {
      table: 'audit_logs',
      indexName: 'idx_audit_action',
      sql: 'CREATE INDEX idx_audit_action ON audit_logs (action)',
    },
    {
      table: 'sessions',
      indexName: 'idx_sessions_user',
      sql: 'CREATE INDEX idx_sessions_user ON sessions (user_id)',
    },
    {
      table: 'sessions',
      indexName: 'idx_sessions_expires',
      sql: 'CREATE INDEX idx_sessions_expires ON sessions (expires_at)',
    },
  ];

  return {
    version: '001_schema_init',
    tableStatements,
    columnAlterStatements,
    indexStatements,
  };
}

/**
 * สร้างโครงสร้างตารางฐานข้อมูลทั้ง 12 ตาราง คอลัมน์ส่วนขยาย และ Indexes อย่างปลอดภัย (Safe Non-Destructive Schema Migration)
 * หมายเหตุ: ในโหมด Production ฟังก์ชันนี้จะไม่ถูกรันอัตโนมัติตอน Startup แต่ต้องระบุ `approved: true` เท่านั้น
 */
export async function runSafeMigrations(options?: { approved?: boolean }): Promise<void> {
  if (process.env.NODE_ENV === 'production' && options?.approved !== true) {
    throw new Error(
      '[FAIL-CLOSED] Automatic schema migration is strictly forbidden in production. Pass --approve-migrations via scripts/db-migrate.ts.'
    );
  }

  const plan = getMigrationPlan(activeEngine);

  for (const stmt of plan.tableStatements) {
    if (activeEngine === 'mysql' && mysqlPool) {
      await mysqlPool.execute(stmt);
    } else if (sqliteDb) {
      sqliteDb.exec(stmt.replace(/\bJSON\b/g, 'TEXT'));
    }
  }

  // เพิ่มคอลัมน์ส่วนขยายที่ยังขาดอยู่ในตารางเดิมแบบ Non-Destructive (เฉพาะเมื่อสั่งรัน Migration ที่อนุมัติแล้ว)
  if (activeEngine === 'mysql' && mysqlPool) {
    const [existingColRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()`
    );
    const existingColSet = new Set(
      existingColRows.map(
        (r) => `${String(r.TABLE_NAME).toLowerCase()}.${String(r.COLUMN_NAME).toLowerCase()}`
      )
    );
    for (const colAlt of plan.columnAlterStatements) {
      const key = `${colAlt.table.toLowerCase()}.${colAlt.column.toLowerCase()}`;
      if (!existingColSet.has(key)) {
        await mysqlPool.execute(colAlt.sql);
      }
    }

    const [existingIdxRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT TABLE_NAME, INDEX_NAME
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE()`
    );
    const existingIdxSet = new Set(
      existingIdxRows.map(
        (r) => `${String(r.TABLE_NAME).toLowerCase()}.${String(r.INDEX_NAME).toLowerCase()}`
      )
    );

    for (const idx of plan.indexStatements) {
      const key = `${idx.table.toLowerCase()}.${idx.indexName.toLowerCase()}`;
      if (!existingIdxSet.has(key)) {
        await mysqlPool.execute(idx.sql);
      }
    }
  } else if (sqliteDb) {
    for (const colAlt of plan.columnAlterStatements) {
      const info = sqliteDb
        .prepare(`PRAGMA table_info(${colAlt.table})`)
        .all() as Array<{ name: string }>;
      const hasCol = info.some((c) => c.name.toLowerCase() === colAlt.column.toLowerCase());
      if (!hasCol) {
        sqliteDb.exec(colAlt.sql);
      }
    }
    for (const idx of plan.indexStatements) {
      const sqliteIdxSql = idx.sql.replace(
        /^CREATE INDEX /i,
        'CREATE INDEX IF NOT EXISTS '
      );
      sqliteDb.exec(sqliteIdxSql);
    }
  }

  const migrationVersion = plan.version;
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
 * สร้างแถวเริ่มต้นใน document_sequences แบบ Auto-Commit บน MySQL Pool ก่อนที่ Transaction จะสั่ง SELECT ... FOR UPDATE
 * เพื่อรับประกันว่าแถว (scope_type, fiscal_year, scope_key) มีอยู่จริงและถูก Commit แล้วเสมอ
 * ทำให้คำสั่ง SELECT ... FOR UPDATE บน MySQL InnoDB ใช้ Exclusive Record-Only Lock (LOCK_X | LOCK_REC_NOT_GAP)
 * โดยไม่เกิด Gap Lock Deadlock เมื่อเริ่มต้นปีงบประมาณใหม่ และไม่เกิด S-to-X Lock Upgrade Deadlock (P0-04)
 */
async function ensureSequenceRowCommitted(
  scopeType: string,
  fiscalYear: number,
  scopeKey: string,
  now: number
): Promise<void> {
  if (activeEngine !== 'mysql' || !mysqlPool || !hasTable('document_sequences')) {
    return;
  }
  const cacheKey = `${scopeType}:${fiscalYear}:${scopeKey}`;
  if (initializedSequenceScopes.has(cacheKey)) {
    return;
  }
  const existingPromise = sequenceInitInFlight.get(cacheKey);
  if (existingPromise) {
    await existingPromise;
    return;
  }

  const initPromise = (async () => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await mysqlPool!.execute(
          `INSERT IGNORE INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
           VALUES (?, ?, ?, 0, ?)`,
          [
            scopeType,
            fiscalYear,
            scopeKey,
            formatDbTimestamp('document_sequences', 'updated_at', now),
          ]
        );
        initializedSequenceScopes.add(cacheKey);
        return;
      } catch (err: any) {
        if (attempt < 5 && isTransientLockError(err)) {
          await new Promise((r) => setTimeout(r, 10 * attempt));
          continue;
        }
        throw err;
      }
    }
  })();

  sequenceInitInFlight.set(cacheKey, initPromise);
  try {
    await initPromise;
  } finally {
    sequenceInitInFlight.delete(cacheKey);
  }
}

/**
 * ฟังก์ชันออกเลข Unified Master Sequence (เลขไทย) ภายใน Transaction
 * ใช้สำหรับออกเลข 3 ขั้นตอนที่ใช้ตัวนับชุดเดียวกันในแต่ละฝ่าย/งาน และปีงบประมาณ:
 *   1. เลขที่คำขอ / กำหนดขอบเขตงาน (`request_id`)
 *   2. เลขที่รายงานขอซื้อ/ขอจ้าง (`consideration_number`)
 *   3. เลขที่ผลพิจารณา/ตรวจรับพัสดุ (`delivery_note_no`)
 *
 * รองรับทั้งฐานข้อมูลที่มีตาราง `document_sequences` และฐานข้อมูล Legacy 8 ตาราง:
 *   - กรณีมีตาราง `document_sequences`: ล็อกแถวด้วย `SELECT current_seq ... FOR UPDATE`
 *   - กรณีฐานข้อมูล Legacy 8 ตาราง: ใช้ `legacySeqMutex` ร่วมกับ InnoDB Row Lock บนตาราง `departments` (`SELECT id FROM departments ... FOR UPDATE`)
 *     และ `legacyInMemorySequences` เพื่อป้องกันเลขซ้ำและไม่นำเลขที่ถูกลบแล้วกลับมาใช้ซ้ำ
 */
export async function generateMasterSequenceTx(
  tx: DbTransaction,
  options: {
    deptId?: string | null;
    explicitPrefix?: string | null;
    requestDate?: string | null;
  }
): Promise<string> {
  const executeCore = async (): Promise<string> => {
    let prefix = options.explicitPrefix?.trim() || '';
    if (!prefix) {
      let deptRows: DbRow[] = [];
      if (options.deptId) {
        deptRows = await tx.query(
          `SELECT * FROM departments WHERE id = ? FOR UPDATE`,
          [options.deptId]
        );
      }
      if (deptRows.length === 0) {
        deptRows = await tx.query(
          `SELECT * FROM departments ORDER BY id LIMIT 1 FOR UPDATE`
        );
      }
      const rawPrefix = deptRows[0]?.request_prefix || deptRows[0]?.doc_prefix;
      prefix = String(rawPrefix || '').trim() || 'สพ.';
    } else if (!hasTable('document_sequences') && options.deptId) {
      await tx.query(`SELECT id FROM departments WHERE id = ? FOR UPDATE`, [options.deptId]);
    }

    const formattedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const targetDate = normalizeDbDate(options.requestDate) || new Date().toISOString().split('T')[0];
    const fy = getFiscalYear(targetDate);
    const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);
    const now = Date.now();
    const seqTableExists = hasTable('document_sequences');
    const hasProcFy = hasColumn('procurements', 'fiscal_year');
    const hasConsProcId = hasColumn('considerations', 'procurement_id');
    const hasRecvProcId = hasColumn('receivings', 'procurement_id');
    const memoryKey = `MASTER_SEQ:${fy}:${formattedPrefix}`;

    let storedSeq = legacyInMemorySequences.get(memoryKey) ?? 0;

    if (seqTableExists) {
      await ensureSequenceRowCommitted('MASTER_SEQ', fy, formattedPrefix, now);

      let seqRows = await tx.query<{ current_seq: number }>(
        `SELECT current_seq FROM document_sequences
         WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
        [fy, formattedPrefix]
      );

      if (seqRows.length === 0) {
        await tx.execute(
          `INSERT IGNORE INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
           VALUES ('MASTER_SEQ', ?, ?, 0, ?)`,
          [fy, formattedPrefix, formatDbTimestamp('document_sequences', 'updated_at', now)]
        );
        seqRows = await tx.query<{ current_seq: number }>(
          `SELECT current_seq FROM document_sequences
           WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
          [fy, formattedPrefix]
        );
      }
      if (seqRows[0]) {
        storedSeq = Math.max(storedSeq, Number(seqRows[0].current_seq));
      }
    }

    const pattern = `${prefix}%`;

    const rowsP = hasProcFy
      ? await tx.query<{ val: string }>(
          `SELECT request_id AS val FROM procurements
           WHERE request_id LIKE ?
             AND (request_date BETWEEN ? AND ? OR request_date BETWEEN ? AND ? OR fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : await tx.query<{ val: string }>(
          `SELECT request_id AS val FROM procurements
           WHERE request_id LIKE ?
             AND (request_date BETWEEN ? AND ? OR request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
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

    const consJoinClause = hasConsProcId
      ? '(c.procurement_id = p.id OR (c.procurement_id IS NULL AND c.request_id = p.request_id))'
      : 'c.request_id = p.request_id';
    const recvJoinClause = hasRecvProcId
      ? '(r.procurement_id = p.id OR (r.procurement_id IS NULL AND r.request_id = p.request_id))'
      : 'r.request_id = p.request_id';

    const linkedC = hasProcFy
      ? await tx.query<{ val: string }>(
          `SELECT c.consideration_number AS val
           FROM considerations c
           JOIN procurements p ON ${consJoinClause}
           WHERE c.consideration_number LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : await tx.query<{ val: string }>(
          `SELECT c.consideration_number AS val
           FROM considerations c
           JOIN procurements p ON ${consJoinClause}
           WHERE c.consideration_number LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
        );

    const linkedR = hasProcFy
      ? await tx.query<{ val: string }>(
          `SELECT r.delivery_note_no AS val
           FROM receivings r
           JOIN procurements p ON ${recvJoinClause}
           WHERE r.delivery_note_no LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : await tx.query<{ val: string }>(
          `SELECT r.delivery_note_no AS val
           FROM receivings r
           JOIN procurements p ON ${recvJoinClause}
           WHERE r.delivery_note_no LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
        );

    let maxNum = 0;
    for (const row of [...rowsP, ...rowsC, ...rowsR, ...linkedC, ...linkedR]) {
      const num = parseMasterSequenceNumber(row.val);
      if (num > maxNum) maxNum = num;
    }

    const nextSeq = Math.max(maxNum, storedSeq) + 1;
    legacyInMemorySequences.set(memoryKey, nextSeq);

    if (seqTableExists) {
      await tx.execute(
        `UPDATE document_sequences
         SET current_seq = ?, updated_at = ?
         WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ? AND current_seq < ?`,
        [
          nextSeq,
          formatDbTimestamp('document_sequences', 'updated_at', now),
          fy,
          formattedPrefix,
          nextSeq,
        ]
      );
    }

    return formatMasterSequenceNumber(formattedPrefix, nextSeq);
  };

  if (!hasTable('document_sequences')) {
    return legacySeqMutex.runExclusive(executeCore);
  }
  return executeCore();
}

/**
 * ฟังก์ชันออกเลขทะเบียนสั่งซื้อ (PO) / สั่งจ้าง (HO) / เลขอ้างอิง (OTHER) ภายใน Transaction
 * รองรับทั้งฐานข้อมูลที่มีตาราง `document_sequences` และฐานข้อมูล Legacy 8 ตาราง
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

  const executeCore = async (): Promise<string | null> => {
    let wgId = 'default_wg';
    let wgPrefix: string | null = null;

    if (options.departmentId) {
      const wgRows = await tx.query<{ wg_id: string; wg_prefix: string }>(
        `SELECT w.id AS wg_id, w.prefix AS wg_prefix
         FROM departments d
         LEFT JOIN work_groups w ON d.work_group_id = w.id
         WHERE d.id = ? FOR UPDATE`,
        [options.departmentId]
      );
      if (wgRows.length > 0 && wgRows[0].wg_id) {
        wgId = wgRows[0].wg_id;
        wgPrefix = wgRows[0].wg_prefix;
      }
    }

    const resolvedPrefix = resolveWorkGroupPrefix(options.type, wgPrefix);
    const cleanDate = normalizeDbDate(options.requestDate) || new Date().toISOString().split('T')[0];
    const fy = getFiscalYear(cleanDate);
    const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);
    const scopeType = `OFFICIAL_${options.type}`;
    const scopeKey = `${wgId}:${resolvedPrefix}`;
    const now = Date.now();
    const seqTableExists = hasTable('document_sequences');
    const hasProcFy = hasColumn('procurements', 'fiscal_year');
    const memoryKey = `${scopeType}:${fy}:${scopeKey}`;

    let storedSeq = legacyInMemorySequences.get(memoryKey) ?? 0;

    if (seqTableExists) {
      await ensureSequenceRowCommitted(scopeType, fy, scopeKey, now);

      let seqRows = await tx.query<{ current_seq: number }>(
        `SELECT current_seq FROM document_sequences
         WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
        [scopeType, fy, scopeKey]
      );

      if (seqRows.length === 0) {
        await tx.execute(
          `INSERT IGNORE INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
           VALUES (?, ?, ?, 0, ?)`,
          [
            scopeType,
            fy,
            scopeKey,
            formatDbTimestamp('document_sequences', 'updated_at', now),
          ]
        );
        seqRows = await tx.query<{ current_seq: number }>(
          `SELECT current_seq FROM document_sequences
           WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? FOR UPDATE`,
          [scopeType, fy, scopeKey]
        );
      }
      if (seqRows[0]) {
        storedSeq = Math.max(storedSeq, Number(seqRows[0].current_seq));
      }
    }

    const existingRows = hasProcFy
      ? await tx.query<{ official_number: string }>(
          `SELECT p.official_number
           FROM procurements p
           LEFT JOIN departments d ON p.department_id = d.id
           WHERE (d.work_group_id = ? OR ? = 'default_wg')
             AND p.type = ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)
             AND p.official_number LIKE ?`,
          [wgId, wgId, options.type, start, end, thaiStart, thaiEnd, fy, `${resolvedPrefix}%`]
        )
      : await tx.query<{ official_number: string }>(
          `SELECT p.official_number
           FROM procurements p
           LEFT JOIN departments d ON p.department_id = d.id
           WHERE (d.work_group_id = ? OR ? = 'default_wg')
             AND p.type = ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)
             AND p.official_number LIKE ?`,
          [wgId, wgId, options.type, start, end, thaiStart, thaiEnd, `${resolvedPrefix}%`]
        );

    let maxNum = 0;
    for (const row of existingRows) {
      const fySuffixMatch = toArabic(row.official_number || '').match(/\/(\d{4})$/);
      if (fySuffixMatch && Number(fySuffixMatch[1]) !== fy) {
        continue;
      }
      const num = parseOfficialRunningNumber(row.official_number, resolvedPrefix);
      if (num > maxNum) maxNum = num;
    }

    const nextSeq = Math.max(maxNum, storedSeq) + 1;
    legacyInMemorySequences.set(memoryKey, nextSeq);

    if (seqTableExists) {
      await tx.execute(
        `UPDATE document_sequences
         SET current_seq = ?, updated_at = ?
         WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ? AND current_seq < ?`,
        [
          nextSeq,
          formatDbTimestamp('document_sequences', 'updated_at', now),
          scopeType,
          fy,
          scopeKey,
          nextSeq,
        ]
      );
    }

    return formatOfficialNumber(options.type, resolvedPrefix, nextSeq, fy);
  };

  if (!hasTable('document_sequences')) {
    return legacySeqMutex.runExclusive(executeCore);
  }
  return executeCore();
}

/**
 * คำนวณตัวอย่างเลขลำดับหลัก (Master Sequence) และเลขทะเบียน PO/HO/OTHER ล่วงหน้าแบบ Read-Only
 */
export async function previewNextNumbersTx(
  tx: { query<T = DbRow>(sql: string, params?: any[]): Promise<T[]> },
  options: {
    type: RecordType | string;
    amount: number | null | undefined;
    requestDate: string;
    departmentId?: string | null;
    explicitPrefix?: string | null;
  }
): Promise<{
  fiscalYear: number;
  previewRequestId: string;
  previewOfficialNumber: string | null;
}> {
  const targetDate = normalizeDbDate(options.requestDate) || new Date().toISOString().split('T')[0];
  const fy = getFiscalYear(targetDate);
  const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);

  let deptRows: DbRow[] = [];
  if (options.departmentId) {
    deptRows = await tx.query(`SELECT * FROM departments WHERE id = ?`, [options.departmentId]);
  }
  if (deptRows.length === 0) {
    deptRows = await tx.query(`SELECT * FROM departments ORDER BY id LIMIT 1`);
  }

  const rawReqPrefix = options.explicitPrefix?.trim() || deptRows[0]?.request_prefix || deptRows[0]?.doc_prefix;
  const reqPrefix = String(rawReqPrefix || '').trim() || 'สพ.';
  const formattedReqPrefix = reqPrefix.endsWith('/') ? reqPrefix : `${reqPrefix}/`;

  let storedMasterSeq = legacyInMemorySequences.get(`MASTER_SEQ:${fy}:${formattedReqPrefix}`) ?? 0;
  if (hasTable('document_sequences')) {
    const seqRows = await tx.query<{ current_seq: number }>(
      `SELECT current_seq FROM document_sequences
       WHERE scope_type = 'MASTER_SEQ' AND fiscal_year = ? AND scope_key = ?`,
      [fy, formattedReqPrefix]
    );
    storedMasterSeq = Math.max(storedMasterSeq, Number(seqRows[0]?.current_seq ?? 0));
  }

  const pattern = `${reqPrefix.replace(/\/+$/, '')}%`;
  const hasProcFy = hasColumn('procurements', 'fiscal_year');
  const hasConsProcId = hasColumn('considerations', 'procurement_id');
  const hasRecvProcId = hasColumn('receivings', 'procurement_id');
  const consJoinClause = hasConsProcId
    ? '(c.procurement_id = p.id OR (c.procurement_id IS NULL AND c.request_id = p.request_id))'
    : 'c.request_id = p.request_id';
  const recvJoinClause = hasRecvProcId
    ? '(r.procurement_id = p.id OR (r.procurement_id IS NULL AND r.request_id = p.request_id))'
    : 'r.request_id = p.request_id';

  const [rowsP, rowsC, rowsR, linkedC, linkedR] = await Promise.all([
    hasProcFy
      ? tx.query<{ val: string }>(
          `SELECT request_id AS val FROM procurements
           WHERE request_id LIKE ?
             AND (request_date BETWEEN ? AND ? OR request_date BETWEEN ? AND ? OR fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : tx.query<{ val: string }>(
          `SELECT request_id AS val FROM procurements
           WHERE request_id LIKE ?
             AND (request_date BETWEEN ? AND ? OR request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
        ),
    tx.query<{ val: string }>(
      `SELECT consideration_number AS val FROM considerations
       WHERE consideration_number LIKE ?
         AND (consideration_date BETWEEN ? AND ? OR consideration_date BETWEEN ? AND ?)`,
      [pattern, start, end, thaiStart, thaiEnd]
    ),
    tx.query<{ val: string }>(
      `SELECT delivery_note_no AS val FROM receivings
       WHERE delivery_note_no LIKE ?
         AND (receive_date BETWEEN ? AND ? OR receive_date BETWEEN ? AND ?)`,
      [pattern, start, end, thaiStart, thaiEnd]
    ),
    hasProcFy
      ? tx.query<{ val: string }>(
          `SELECT c.consideration_number AS val
           FROM considerations c
           JOIN procurements p ON ${consJoinClause}
           WHERE c.consideration_number LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : tx.query<{ val: string }>(
          `SELECT c.consideration_number AS val
           FROM considerations c
           JOIN procurements p ON ${consJoinClause}
           WHERE c.consideration_number LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
        ),
    hasProcFy
      ? tx.query<{ val: string }>(
          `SELECT r.delivery_note_no AS val
           FROM receivings r
           JOIN procurements p ON ${recvJoinClause}
           WHERE r.delivery_note_no LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)`,
          [pattern, start, end, thaiStart, thaiEnd, fy]
        )
      : tx.query<{ val: string }>(
          `SELECT r.delivery_note_no AS val
           FROM receivings r
           JOIN procurements p ON ${recvJoinClause}
           WHERE r.delivery_note_no LIKE ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`,
          [pattern, start, end, thaiStart, thaiEnd]
        ),
  ]);

  let maxMasterNum = 0;
  for (const r of [...rowsP, ...rowsC, ...rowsR, ...linkedC, ...linkedR]) {
    const n = parseMasterSequenceNumber(r.val);
    if (n > maxMasterNum) maxMasterNum = n;
  }

  const nextMasterSeq = Math.max(maxMasterNum, storedMasterSeq) + 1;
  const previewRequestId = formatMasterSequenceNumber(formattedReqPrefix, nextMasterSeq);

  let previewOfficialNumber: string | null = null;
  const parsedAmount =
    options.amount === null || options.amount === undefined ? null : Number(options.amount);

  if (shouldIssueOfficialNumber(parsedAmount, options.type)) {
    const wgId = deptRows[0]?.work_group_id || 'default_wg';
    const wgRows = await tx.query<{ prefix: string }>(
      `SELECT prefix FROM work_groups WHERE id = ?`,
      [wgId]
    );
    const resolvedWgPrefix = resolveWorkGroupPrefix(
      options.type || RecordType.PURCHASE,
      wgRows[0]?.prefix
    );

    const scopeType = `OFFICIAL_${options.type || RecordType.PURCHASE}`;
    const scopeKey = `${wgId}:${resolvedWgPrefix}`;
    let storedOffSeq = legacyInMemorySequences.get(`${scopeType}:${fy}:${scopeKey}`) ?? 0;

    if (hasTable('document_sequences')) {
      const offSeqRows = await tx.query<{ current_seq: number }>(
        `SELECT current_seq FROM document_sequences
         WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ?`,
        [scopeType, fy, scopeKey]
      );
      storedOffSeq = Math.max(storedOffSeq, Number(offSeqRows[0]?.current_seq ?? 0));
    }

    const offRows = hasProcFy
      ? await tx.query<{ official_number: string }>(
          `SELECT p.official_number
           FROM procurements p
           LEFT JOIN departments d ON p.department_id = d.id
           WHERE (d.work_group_id = ? OR ? = 'default_wg')
             AND p.type = ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ? OR p.fiscal_year = ?)
             AND p.official_number LIKE ?`,
          [wgId, wgId, options.type || RecordType.PURCHASE, start, end, thaiStart, thaiEnd, fy, `${resolvedWgPrefix}%`]
        )
      : await tx.query<{ official_number: string }>(
          `SELECT p.official_number
           FROM procurements p
           LEFT JOIN departments d ON p.department_id = d.id
           WHERE (d.work_group_id = ? OR ? = 'default_wg')
             AND p.type = ?
             AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)
             AND p.official_number LIKE ?`,
          [wgId, wgId, options.type || RecordType.PURCHASE, start, end, thaiStart, thaiEnd, `${resolvedWgPrefix}%`]
        );

    let maxOffNum = 0;
    for (const r of offRows) {
      const fySuffixMatch = toArabic(r.official_number || '').match(/\/(\d{4})$/);
      if (fySuffixMatch && Number(fySuffixMatch[1]) !== fy) continue;
      const n = parseOfficialRunningNumber(r.official_number, resolvedWgPrefix);
      if (n > maxOffNum) maxOffNum = n;
    }

    const nextOffSeq = Math.max(maxOffNum, storedOffSeq) + 1;
    previewOfficialNumber = formatOfficialNumber(
      options.type || RecordType.PURCHASE,
      resolvedWgPrefix,
      nextOffSeq,
      fy
    );
  }

  return {
    fiscalYear: fy,
    previewRequestId,
    previewOfficialNumber,
  };
}

/**
 * ฟังก์ชันตรวจสอบการลงวันที่ย้อนหลัง (Backdated Chronology Warning Guard)
 * รองรับทั้งกรณีที่มีและไม่มีคอลัมน์ `procurements.fiscal_year`,
 * รองรับทั้ง PO, HO, OTHER, รายการไม่ระบุเงิน/0 บาท และการแก้ไขวันที่ของรายการเดิม
 */
export async function checkBackdatedChronologyTx(
  tx: DbTransaction,
  options: {
    type: RecordType | string;
    amount: number | null | undefined;
    requestDate: string;
    departmentId?: string | null;
    excludeRecordId?: string | null;
  }
): Promise<{
  valid: boolean;
  message?: string;
  latestDate?: string;
  latestNumber?: string | null;
  latestRequestId?: string | null;
  fiscalYear?: number;
}> {
  if (!options.departmentId) {
    return { valid: true };
  }

  const deptRows = await tx.query<{ work_group_id: string }>(
    `SELECT work_group_id FROM departments WHERE id = ?`,
    [options.departmentId]
  );
  const wgId = deptRows[0]?.work_group_id;
  if (!wgId) return { valid: true };

  const cleanReqDate = normalizeDbDate(options.requestDate);
  const fy = getFiscalYear(cleanReqDate);
  const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);
  const hasProcFy = hasColumn('procurements', 'fiscal_year');
  const excludeId = options.excludeRecordId || '';
  const willIssueOfficial = shouldIssueOfficialNumber(options.amount, options.type);

  const fyFilterSql = hasProcFy
    ? `(p.fiscal_year = ? OR (p.fiscal_year IS NULL AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)))`
    : `(p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`;
  const fyFilterParams = hasProcFy
    ? [fy, start, end, thaiStart, thaiEnd]
    : [start, end, thaiStart, thaiEnd];

  if (willIssueOfficial) {
    const rows = await tx.query<{
      id: string;
      request_id: string;
      official_number: string;
      request_date: string;
    }>(
      `SELECT p.id, p.request_id, p.official_number, p.request_date
       FROM procurements p
       JOIN departments d ON p.department_id = d.id
       WHERE d.work_group_id = ?
         AND p.type = ?
         AND ${fyFilterSql}
         AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
         AND p.official_number IS NOT NULL
         AND p.id <> ?`,
      [wgId, options.type, ...fyFilterParams, excludeId]
    );

    if (rows.length > 0) {
      let latestDate = '';
      let latestNum = -1;
      let latestRecord: { official_number: string; request_id: string; request_date: string } | null = null;

      for (const r of rows) {
        const rDate = normalizeDbDate(r.request_date);
        const rNum = parseOfficialRunningNumber(r.official_number);
        if (
          rDate > latestDate ||
          (rDate === latestDate && rNum > latestNum)
        ) {
          latestDate = rDate;
          latestNum = rNum;
          latestRecord = {
            official_number: r.official_number,
            request_id: r.request_id,
            request_date: rDate,
          };
        }
      }

      if (latestRecord && cleanReqDate < latestRecord.request_date) {
        return {
          valid: false,
          latestDate: latestRecord.request_date,
          latestNumber: latestRecord.official_number,
          latestRequestId: latestRecord.request_id,
          fiscalYear: fy,
          message: `วันที่คำขอ (${cleanReqDate}) ย้อนหลังกว่าเลขที่ล่าสุดของกลุ่มงาน (${latestRecord.official_number} ลงวันที่ ${latestRecord.request_date}) ยืนยันการบันทึกย้อนหลังหรือไม่?`,
        };
      }
    }
  }

  // ตรวจสอบระดับฝ่าย/งาน (รองรับรายการที่ยังไม่ออกเลข PO/HO เช่น ไม่ระบุเงิน หรือ 0.00 บาท)
  const deptRecords = await tx.query<{
    id: string;
    request_id: string;
    official_number: string | null;
    request_date: string;
  }>(
    `SELECT p.id, p.request_id, p.official_number, p.request_date
     FROM procurements p
     WHERE p.department_id = ?
       AND p.type = ?
       AND ${fyFilterSql}
       AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
       AND p.id <> ?`,
    [options.departmentId, options.type, ...fyFilterParams, excludeId]
  );

  if (deptRecords.length === 0) return { valid: true };

  let latestDeptDate = '';
  let latestDeptSeq = -1;
  let latestDeptRecord: { official_number: string | null; request_id: string; request_date: string } | null = null;

  for (const r of deptRecords) {
    const rDate = normalizeDbDate(r.request_date);
    const rSeq = parseMasterSequenceNumber(r.request_id);
    if (
      rDate > latestDeptDate ||
      (rDate === latestDeptDate && rSeq > latestDeptSeq)
    ) {
      latestDeptDate = rDate;
      latestDeptSeq = rSeq;
      latestDeptRecord = {
        official_number: r.official_number || null,
        request_id: r.request_id,
        request_date: rDate,
      };
    }
  }

  if (latestDeptRecord && cleanReqDate < latestDeptRecord.request_date) {
    const latestLabel = latestDeptRecord.official_number || latestDeptRecord.request_id;
    return {
      valid: false,
      latestDate: latestDeptRecord.request_date,
      latestNumber: latestLabel,
      latestRequestId: latestDeptRecord.request_id,
      fiscalYear: fy,
      message: `วันที่คำขอ (${cleanReqDate}) ย้อนหลังกว่ารายการล่าสุด (${latestLabel} ลงวันที่ ${latestDeptRecord.request_date}) ยืนยันการบันทึกย้อนหลังหรือไม่?`,
    };
  }

  return { valid: true };
}

/**
 * ตรวจสอบการลงวันที่ย้อนหลังสำหรับขั้นตอนที่ 2 (รายงานขอ/ผลพิจารณา) และขั้นตอนที่ 3 (ตรวจรับพัสดุ)
 */
export async function checkStepBackdatedChronologyTx(
  tx: DbTransaction,
  options: {
    step: 'CONSIDERATION' | 'RECEIVING';
    targetDate: string;
    departmentId?: string | null;
    fiscalYear: number;
    excludeProcurementId: string;
  }
): Promise<{
  valid: boolean;
  message?: string;
  latestDate?: string;
  latestNumber?: string | null;
  fiscalYear?: number;
}> {
  if (!options.departmentId) return { valid: true };

  const cleanDate = normalizeDbDate(options.targetDate);
  const fy = options.fiscalYear;
  const { start, end, thaiStart, thaiEnd } = getFiscalYearDateRange(fy);
  const hasProcFy = hasColumn('procurements', 'fiscal_year');

  const fyFilterSql = hasProcFy
    ? `(p.fiscal_year = ? OR (p.fiscal_year IS NULL AND (p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)))`
    : `(p.request_date BETWEEN ? AND ? OR p.request_date BETWEEN ? AND ?)`;
  const fyFilterParams = hasProcFy
    ? [fy, start, end, thaiStart, thaiEnd]
    : [start, end, thaiStart, thaiEnd];

  if (options.step === 'CONSIDERATION') {
    const hasConsProcId = hasColumn('considerations', 'procurement_id');
    const joinClause = hasConsProcId
      ? '(c.procurement_id = p.id OR (c.procurement_id IS NULL AND c.request_id = p.request_id))'
      : 'c.request_id = p.request_id';
    const rows = await tx.query<{
      doc_no: string;
      doc_date: string;
    }>(
      `SELECT c.consideration_number AS doc_no, c.consideration_date AS doc_date
       FROM considerations c
       JOIN procurements p ON ${joinClause}
       WHERE p.department_id = ?
         AND ${fyFilterSql}
         AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
         AND p.id <> ?
         AND c.consideration_date IS NOT NULL`,
      [options.departmentId, ...fyFilterParams, options.excludeProcurementId]
    );

    let latestDate = '';
    let latestSeq = -1;
    let latestNum: string | null = null;
    for (const r of rows) {
      const d = normalizeDbDate(r.doc_date);
      const seq = parseMasterSequenceNumber(r.doc_no);
      if (d && (d > latestDate || (d === latestDate && seq > latestSeq))) {
        latestDate = d;
        latestSeq = seq;
        latestNum = r.doc_no || null;
      }
    }

    if (latestDate && cleanDate < latestDate) {
      return {
        valid: false,
        latestDate,
        latestNumber: latestNum,
        fiscalYear: fy,
        message: `วันที่รายงานขอ/พิจารณา (${cleanDate}) ย้อนหลังกว่ารายการล่าสุด (${latestNum || '-'} ลงวันที่ ${latestDate}) ยืนยันการบันทึกย้อนหลังหรือไม่?`,
      };
    }
    return { valid: true };
  }

  const hasRecvProcId = hasColumn('receivings', 'procurement_id');
  const joinClause = hasRecvProcId
    ? '(r.procurement_id = p.id OR (r.procurement_id IS NULL AND r.request_id = p.request_id))'
    : 'r.request_id = p.request_id';
  const rows = await tx.query<{
    doc_no: string;
    doc_date: string;
  }>(
    `SELECT r.delivery_note_no AS doc_no, r.receive_date AS doc_date
     FROM receivings r
     JOIN procurements p ON ${joinClause}
     WHERE p.department_id = ?
       AND ${fyFilterSql}
       AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
       AND p.id <> ?
       AND r.receive_date IS NOT NULL`,
    [options.departmentId, ...fyFilterParams, options.excludeProcurementId]
  );

  let latestDate = '';
  let latestSeq = -1;
  let latestNum: string | null = null;
  for (const r of rows) {
    const d = normalizeDbDate(r.doc_date);
    const seq = parseMasterSequenceNumber(r.doc_no);
    if (d && (d > latestDate || (d === latestDate && seq > latestSeq))) {
      latestDate = d;
      latestSeq = seq;
      latestNum = r.doc_no || null;
    }
  }

  if (latestDate && cleanDate < latestDate) {
    return {
      valid: false,
      latestDate,
      latestNumber: latestNum,
      fiscalYear: fy,
      message: `วันที่ตรวจรับ/ผลพิจารณา (${cleanDate}) ย้อนหลังกว่ารายการล่าสุด (${latestNum || '-'} ลงวันที่ ${latestDate}) ยืนยันการบันทึกย้อนหลังหรือไม่?`,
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
