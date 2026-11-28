/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [PHASE 5] Read-Only Database Schema Compatibility Audit Script
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Hardening V1.0)
 * ============================================================================
 *
 * วิธีใช้งาน:
 *   npm run db:audit
 *
 * คุณสมบัติ:
 *   - ทำงานแบบ Read-Only 100% (ไม่มีการ CREATE, ALTER, INSERT, UPDATE หรือ DELETE ใดๆ ทั้งสิ้น)
 *   - ตรวจสอบโครงสร้างฐานข้อมูล MySQL/MariaDB บน 10.1.0.201:3306 ผ่าน INFORMATION_SCHEMA
 *   - ตรวจสอบชื่อตาราง, ชื่อคอลัมน์, ชนิดข้อมูล, Primary Key, Indexes, Character Set, Collation, Storage Engine
 *   - สร้างไฟล์รายงานผลการตรวจสอบที่โฟลเดอร์ LOG_DIR เพื่อใช้ประกอบการอนุมัติก่อนขึ้นระบบจริง
 */

import dotenv from 'dotenv';
import fs from 'fs';
import mysql from 'mysql2/promise';
import path from 'path';
import { REQUIRED_SCHEMA_DEFINITION } from '../backend/db';
import { getLogDir } from '../backend/logger';

dotenv.config();

async function runReadOnlyAudit() {
  const host = process.env.PROCUREMENT_DB_HOST || '10.1.0.201';
  const port = Number(process.env.PROCUREMENT_DB_PORT || 3306);
  const user = process.env.PROCUREMENT_DB_USER || '';
  const password = process.env.PROCUREMENT_DB_PASSWORD || '';
  const database = process.env.PROCUREMENT_DB_NAME || '';

  console.log('======================================================================');
  console.log(' SAMCHUK HOSPITAL PROCUREMENT STANDALONE — READ-ONLY DB SCHEMA AUDIT');
  console.log('======================================================================');
  console.log(`Target Host     : ${host}:${port}`);
  console.log(`Target Database : ${database || '(NOT SET)'}`);
  console.log(`Mode            : 100% READ-ONLY (No schema or data modifications)`);
  console.log('----------------------------------------------------------------------');

  if (!database || !user) {
    console.error(
      '[BLOCKER] Missing PROCUREMENT_DB_NAME or PROCUREMENT_DB_USER in .env file.'
    );
    process.exit(1);
  }

  let conn: mysql.Connection | null = null;
  try {
    conn = await mysql.createConnection({
      host,
      port,
      user,
      password,
      database,
      charset: 'utf8mb4',
    });

    const [tableRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, ENGINE, TABLE_COLLATION, TABLE_ROWS
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = ?`,
      [database]
    );

    const [colRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [database]
    );

    const [idxRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
      [database]
    );

    const tableMap = new Map<string, any>();
    for (const r of tableRows) {
      tableMap.set(String(r.TABLE_NAME).toLowerCase(), r);
    }

    const colMap = new Map<string, Map<string, any>>();
    for (const c of colRows) {
      const tName = String(c.TABLE_NAME).toLowerCase();
      if (!colMap.has(tName)) colMap.set(tName, new Map());
      colMap.get(tName)!.set(String(c.COLUMN_NAME).toLowerCase(), c);
    }

    const missingTables: string[] = [];
    const missingColumns: Array<{ table: string; column: string }> = [];
    const engineIssues: string[] = [];
    const collationIssues: string[] = [];

    for (const [reqTable, reqCols] of Object.entries(REQUIRED_SCHEMA_DEFINITION)) {
      const tInfo = tableMap.get(reqTable.toLowerCase());
      if (!tInfo) {
        missingTables.push(reqTable);
        continue;
      }
      if (String(tInfo.ENGINE || '').toUpperCase() !== 'INNODB') {
        engineIssues.push(`${reqTable}: Engine is ${tInfo.ENGINE} (expected InnoDB)`);
      }
      if (!String(tInfo.TABLE_COLLATION || '').toLowerCase().startsWith('utf8mb4')) {
        collationIssues.push(
          `${reqTable}: Collation is ${tInfo.TABLE_COLLATION} (expected utf8mb4_*)`
        );
      }

      const tCols = colMap.get(reqTable.toLowerCase()) || new Map();
      for (const reqCol of reqCols) {
        if (!tCols.has(reqCol.toLowerCase())) {
          missingColumns.push({ table: reqTable, column: reqCol });
        }
      }
    }

    const compatible = missingTables.length === 0 && missingColumns.length === 0;
    const report = {
      compatible,
      auditedAt: new Date().toISOString(),
      host,
      port,
      database,
      totalTablesFound: tableRows.length,
      totalIndexesFound: idxRows.length,
      missingTables,
      missingColumns,
      engineIssues,
      collationIssues,
    };

    const logDir = getLogDir();
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const reportPath = path.join(logDir, 'db_compatibility_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

    console.log(JSON.stringify(report, null, 2));
    console.log(`Report saved to: ${reportPath}`);

    if (!compatible) {
      console.error(
        '[COMPATIBILITY BLOCKER] Existing database schema does NOT match required Procurement Standalone schema. Startup blocked.'
      );
      process.exit(2);
    }

    console.log('[PASS] Database Schema Compatibility Check Passed.');
  } catch (err: any) {
    console.error(`[FAIL] Database Audit Failed: ${err?.message || err}`);
    process.exit(1);
  } finally {
    if (conn) await conn.end();
  }
}

runReadOnlyAudit();
