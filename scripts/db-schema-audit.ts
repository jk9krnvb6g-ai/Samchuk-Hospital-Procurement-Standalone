/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [P0-03] Strict Read-Only Database Schema Compatibility Audit Script
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Fix V1.1)
 * ============================================================================
 *
 * คุณสมบัติ (P0-03):
 *   - ทำงานแบบ Read-Only 100% (ไม่มีการ CREATE, ALTER, INSERT, UPDATE หรือ DELETE ใดๆ ทั้งสิ้น)
 *   - รองรับการระบุไฟล์ .env เป้าหมายผ่านตัวแปรสภาพแวดล้อม PROCUREMENT_ENV_FILE
 *   - ตรวจสอบครบทั้ง 14 หมวด:
 *     1. Required Tables (12 ตารางหลัก)
 *     2. Required Columns
 *     3. Data Types
 *     4. Column Length (VARCHAR Minimum Length)
 *     5. Numeric Precision & Scale (เช่น procurements.amount DECIMAL(15,2))
 *     6. NULL Constraints (เช่น procurements.amount ต้องรองรับ NULL)
 *     7. Primary Keys
 *     8. Sequence Table Composite Primary Key (scope_type, fiscal_year, scope_key)
 *     9. Unique Indexes
 *     10. Required Secondary Indexes
 *     11. Storage Engine: InnoDB
 *     12. Charset: utf8mb4
 *     13. Collation: utf8mb4_*
 *     14. Transaction Compatibility
 *   - แยก Critical Blockers และ Warnings อย่างชัดเจน หากมี Critical Blocker จะคืน Exit Code 2
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import {
  closeDatabase,
  connectDatabaseOnly,
  validateDatabaseCompatibility,
} from '../backend/db';
import { getLogDir } from '../backend/logger';

const customEnvFile = process.env.PROCUREMENT_ENV_FILE?.trim();
if (customEnvFile) {
  if (!fs.existsSync(customEnvFile)) {
    console.error(`[BLOCKER] Specified PROCUREMENT_ENV_FILE does not exist: ${customEnvFile}`);
    process.exit(1);
  }
  dotenv.config({ path: customEnvFile, override: true });
} else {
  dotenv.config();
}

async function runReadOnlyAudit() {
  const host = process.env.PROCUREMENT_DB_HOST || '10.1.0.201';
  const port = Number(process.env.PROCUREMENT_DB_PORT || 3306);
  const user = process.env.PROCUREMENT_DB_USER || '';
  const database = process.env.PROCUREMENT_DB_NAME || '';
  const requestedEngine = (process.env.PROCUREMENT_DB_ENGINE || 'mysql').toLowerCase();

  console.log('======================================================================');
  console.log(' SAMCHUK HOSPITAL PROCUREMENT STANDALONE — STRICT DB SCHEMA AUDIT V1.1');
  console.log('======================================================================');
  console.log(`Target Engine   : ${requestedEngine}`);
  console.log(`Target Host     : ${host}:${port}`);
  console.log(`Target Database : ${database || '(NOT SET)'}`);
  console.log(`Env File Source : ${customEnvFile || '(default .env / process.env)'}`);
  console.log(`Mode            : 100% READ-ONLY (No schema or data modifications)`);
  console.log('----------------------------------------------------------------------');

  if (requestedEngine === 'mysql' && (!database || !user)) {
    console.error(
      '[BLOCKER] Missing PROCUREMENT_DB_NAME or PROCUREMENT_DB_USER in configuration.'
    );
    process.exit(1);
  }

  try {
    // บังคับห้าม Fallback ไป SQLite เมื่อรัน Audit บน MySQL
    if (requestedEngine === 'mysql') {
      process.env.ALLOW_SQLITE_FALLBACK = 'false';
    }

    await connectDatabaseOnly();
    const report = await validateDatabaseCompatibility();

    const logDir = getLogDir();
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    const reportPath = path.join(logDir, 'db_compatibility_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

    console.log(JSON.stringify(report, null, 2));
    console.log(`Report saved to: ${reportPath}`);

    if (report.warnings.length > 0) {
      console.warn(`[WARNINGS] (${report.warnings.length}):`);
      for (const w of report.warnings) {
        console.warn(`  - ${w}`);
      }
    }

    if (!report.compatible || report.criticalBlockers.length > 0) {
      console.error(
        `[COMPATIBILITY BLOCKER] Database schema failed strict compatibility check with ${report.criticalBlockers.length} critical blocker(s):`
      );
      for (const b of report.criticalBlockers) {
        console.error(`  - ${b}`);
      }
      process.exit(2);
    }

    console.log('[PASS] Strict Database Schema Compatibility Check Passed (0 Critical Blockers).');
  } catch (err: any) {
    console.error(`[FAIL] Database Audit Failed: ${err?.message || err}`);
    process.exit(1);
  } finally {
    await closeDatabase();
  }
}

runReadOnlyAudit();
