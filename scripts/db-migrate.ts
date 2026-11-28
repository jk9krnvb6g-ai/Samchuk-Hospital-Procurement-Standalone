/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [PHASE 5] Explicit Database Schema Migration Runner (Dry-Run by Default)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Hardening V1.0)
 * ============================================================================
 *
 * วิธีใช้งาน:
 *   - ตรวจสอบแผนการรันโดยไม่แตะต้องฐานข้อมูล (Dry Run — ค่าเริ่มต้น):
 *     npx tsx scripts/db-migrate.ts --dry-run
 *   - รันการสร้างตารางที่ไม่ทำลายข้อมูลเดิม (ต้องระบุ --approve-migrations เท่านั้น):
 *     npx tsx scripts/db-migrate.ts --approve-migrations
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { closeDatabase, initDatabase, runSafeMigrations, validateDatabaseCompatibility } from '../backend/db';

dotenv.config();

async function main() {
  const args = process.argv.slice(2);
  const approved = args.includes('--approve-migrations');
  const isDryRun = !approved || args.includes('--dry-run');

  console.log('======================================================================');
  console.log(' SAMCHUK HOSPITAL PROCUREMENT STANDALONE — SCHEMA MIGRATION TOOL');
  console.log('======================================================================');
  console.log(`Execution Mode : ${isDryRun ? 'DRY-RUN (Read-Only Preview)' : 'APPROVED EXECUTION'}`);

  const sqlPath = path.resolve(process.cwd(), 'migrations', '001_schema_init.sql');
  const sqlContent = fs.existsSync(sqlPath) ? fs.readFileSync(sqlPath, 'utf8') : '';

  if (isDryRun) {
    console.log('\n[DRY-RUN] No changes will be applied to the database.');
    console.log('[DRY-RUN] SQL Migration File: migrations/001_schema_init.sql');
    console.log('----------------------------------------------------------------------');
    console.log(sqlContent.slice(0, 1500) + '\n... [truncated preview]');
    console.log('----------------------------------------------------------------------');
    console.log('To execute safe non-destructive schema creation, explicitly pass: --approve-migrations');
    process.exit(0);
  }

  try {
    // Allow explicit migration run when operator passes --approve-migrations
    process.env.AUTO_MIGRATE = 'false';
    await initDatabase();
    await runSafeMigrations();
    const report = await validateDatabaseCompatibility();
    console.log('[MIGRATION COMPLETE] Compatibility status:', report.compatible);
  } finally {
    await closeDatabase();
  }
}

main().catch((err) => {
  console.error('[MIGRATION ERROR]:', err.message || err);
  process.exit(1);
});
