/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [P0-02] Explicit Database Schema Migration Runner (4-Stage Separated Bootstrap)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Fix V1.1)
 * ============================================================================
 *
 * ขั้นตอนการทำงานที่แยกออกจาก Application Startup อย่างเด็ดขาด:
 *   1. Connect Database Only        : เชื่อมต่อฐานข้อมูลเป้าหมายโดยไม่รัน Startup Schema Block
 *   2. Read-Only Schema Audit       : ตรวจสอบสถานะโครงสร้างตารางปัจจุบันแบบ Read-Only
 *   3. Explicit Approved Migration  : รันเฉพาะเมื่อระบุ --approve-migrations เท่านั้น
 *   4. Post-Migration Validation    : ตรวจสอบ Strict Schema Compatibility หลังรัน Migration
 *
 * วิธีใช้งาน:
 *   - โหมด Dry-Run (ค่าเริ่มต้น แสดงแผน Migration ครบถ้วนโดยไม่แตะต้องฐานข้อมูล):
 *     npx tsx scripts/db-migrate.ts --dry-run
 *   - โหมดอนุมัติรันจริง:
 *     npx tsx scripts/db-migrate.ts --approve-migrations
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import {
  closeDatabase,
  connectDatabaseOnly,
  getActiveDbEngine,
  getMigrationPlan,
  runSafeMigrations,
  validateDatabaseCompatibility,
} from '../backend/db';

const customEnvFile = process.env.PROCUREMENT_ENV_FILE?.trim();
if (customEnvFile && fs.existsSync(customEnvFile)) {
  dotenv.config({ path: customEnvFile });
} else {
  dotenv.config();
}

async function main() {
  const args = process.argv.slice(2);
  const approved = args.includes('--approve-migrations');
  const isDryRun = !approved || args.includes('--dry-run');

  const requestedEngine =
    (process.env.PROCUREMENT_DB_ENGINE || '').toLowerCase() === 'mysql'
      ? 'mysql'
      : 'sqlite';
  const targetDb =
    requestedEngine === 'mysql'
      ? `${process.env.PROCUREMENT_DB_HOST || '127.0.0.1'}:${process.env.PROCUREMENT_DB_PORT || '3306'}/${process.env.PROCUREMENT_DB_NAME || ''}`
      : process.env.PROCUREMENT_SQLITE_PATH || ':memory:';

  console.log('======================================================================');
  console.log(' SAMCHUK HOSPITAL PROCUREMENT STANDALONE — SCHEMA MIGRATION TOOL V1.1');
  console.log('======================================================================');
  console.log(`Execution Mode  : ${isDryRun ? 'DRY-RUN (Read-Only Migration Plan)' : 'APPROVED MIGRATION EXECUTION'}`);
  console.log(`Target Engine   : ${requestedEngine}`);
  console.log(`Target Database : ${targetDb}`);
  console.log('----------------------------------------------------------------------');

  const plan = getMigrationPlan(requestedEngine);
  const sqlPath = path.resolve(process.cwd(), 'migrations', '001_schema_init.sql');
  const sqlContent = fs.existsSync(sqlPath) ? fs.readFileSync(sqlPath, 'utf8') : '';

  if (isDryRun) {
    console.log('\n[DRY-RUN] No changes will be applied to the database.');
    console.log(`[DRY-RUN] Migration Version: ${plan.version}`);
    console.log(`[DRY-RUN] Total Table Statements  : ${plan.tableStatements.length}`);
    console.log(`[DRY-RUN] Total Column Statements : ${plan.columnAlterStatements.length}`);
    console.log(`[DRY-RUN] Total Index Statements  : ${plan.indexStatements.length}`);
    console.log('----------------------------------------------------------------------');
    console.log('--- COMPLETE TABLE MIGRATION STATEMENTS ---');
    plan.tableStatements.forEach((stmt, idx) => {
      console.log(`\n-- [Table ${idx + 1}/${plan.tableStatements.length}]\n${stmt};`);
    });
    console.log('\n--- COMPLETE NON-DESTRUCTIVE COLUMN ADDITION STATEMENTS ---');
    plan.columnAlterStatements.forEach((colStmt, idx) => {
      console.log(`-- [Column ${idx + 1}/${plan.columnAlterStatements.length}] (${colStmt.table}.${colStmt.column})\n${colStmt.sql};`);
    });
    console.log('\n--- COMPLETE INDEX MIGRATION STATEMENTS ---');
    plan.indexStatements.forEach((idxStmt, idx) => {
      console.log(`-- [Index ${idx + 1}/${plan.indexStatements.length}] (${idxStmt.table}.${idxStmt.indexName})\n${idxStmt.sql};`);
    });
    if (sqlContent) {
      console.log('\n--- REFERENCE SQL FILE (migrations/001_schema_init.sql) ---');
      console.log(sqlContent);
    }
    console.log('----------------------------------------------------------------------');
    console.log('To execute safe non-destructive schema creation, explicitly pass: --approve-migrations');
    process.exit(0);
  }

  try {
    // Stage 1: Connect Database Only (Does NOT call initDatabase() so empty DBs are not blocked before migration)
    console.log('[STAGE 1/4] Connecting to target database (Connect Database Only)...');
    const engine = await connectDatabaseOnly();
    console.log(`[STAGE 1/4] Connected successfully using engine: ${engine} (Active: ${getActiveDbEngine()})`);

    // Stage 2: Pre-Migration Read-Only Schema Audit
    console.log('[STAGE 2/4] Running Pre-Migration Read-Only Schema Audit...');
    const preReport = await validateDatabaseCompatibility();
    console.log(
      `[STAGE 2/4] Pre-Migration Status: compatible=${preReport.compatible}, missingTables=${preReport.missingTables.length}, criticalBlockers=${preReport.criticalBlockers.length}`
    );

    // Stage 3: Explicit Approved Migration
    console.log('[STAGE 3/4] Applying Explicit Approved Non-Destructive Schema Migration...');
    await runSafeMigrations({ approved: true });
    console.log('[STAGE 3/4] Schema migration statements executed.');

    // Stage 4: Post-Migration Strict Schema Validation
    console.log('[STAGE 4/4] Running Post-Migration Strict Schema Validation...');
    const postReport = await validateDatabaseCompatibility();
    if (!postReport.compatible) {
      console.error('[MIGRATION VALIDATION FAILED] Critical Blockers remain after migration:');
      for (const blocker of postReport.criticalBlockers) {
        console.error(`  - ${blocker}`);
      }
      process.exit(2);
    }

    console.log('[MIGRATION COMPLETE] Post-migration strict compatibility verified: PASS');
    console.log(
      `Summary: Engine=${postReport.engine}, Database=${postReport.databaseName}, TransactionCompatible=${postReport.transactionCompatible}, SequenceCompositePK=${postReport.sequenceCompositePkValid}, Warnings=${postReport.warnings.length}`
    );
  } finally {
    await closeDatabase();
  }
}

main().catch((err) => {
  console.error('[MIGRATION ERROR]:', err?.message || err);
  process.exit(1);
});
