/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * Samchuk Hospital Procurement Registry System — Standalone Final Production Fix V1.1
 * Comprehensive Automated Regression, Concurrency (100 simultaneous requests),
 * Strict Schema Audit, Migration Bootstrap, Deadlock Retry, Number Preservation,
 * Deleted Number Reuse Prevention, Backdated Chronology, Fail-Closed Frontend,
 * Single-Port HTTPS, WinSW Least-Privilege & Deployment Rollback Suite
 * ============================================================================
 */

import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Express } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import { createApp } from '../server';
import {
  createProtocolServer,
  normalizeApiBasePath,
  normalizeFrontendBasePath,
  validateHttpsCredentials,
  verifyFrontendBuildArtifacts,
} from '../backend/app';
import {
  checkBackdatedChronologyTx,
  closeDatabase,
  connectDatabaseOnly,
  dbExecute,
  dbQuery,
  generateMasterSequenceTx,
  generateOfficialNumberTx,
  getActiveDbEngine,
  getMigrationPlan,
  initializeMysqlConnectionSession,
  MYSQL_REQUIRED_CHARSET,
  MYSQL_REQUIRED_COLLATION,
  MYSQL_SESSION_INIT_SQL,
  resetTestDatabase,
  runSafeMigrations,
  validateDatabaseCompatibility,
  validateProductionDatabaseEnv,
  withTransaction,
  wrapMysqlPoolWithUtf8mb4,
} from '../backend/db';
import {
  extractMasterSequencePrefix,
  formatMasterSequenceNumber,
  formatOfficialNumber,
  getFiscalQuarter,
  getFiscalYear,
  parseMasterSequenceNumber,
  parseOfficialRunningNumber,
  shouldIssueOfficialNumber,
  thaiBahtText,
  toArabic,
  toThaiNum,
} from '../src/shared/numbering';
import { RecordType } from '../src/types';
import { safeParseJsonColumn } from '../backend/routes';
import {
  appendUpdateHistory,
  setCustomGitHubReleaseFetcher,
  setCustomIndependentUpdaterExecutor,
  UPDATE_STAGE_THAI_LABELS,
  writeUpdateJobStatus,
} from '../backend/systemUpdater';
import { buildProcurementCategoryOptions } from '../src/components/ProcurementRegistryView';

describe('Part 1: Numbering Engine, Thai Numerals & Fiscal Year Boundary (P0-04 / Cases 11-14, 16-17, 26-27)', () => {
  it('[Case 27 / P0-04] converts and parses between Arabic and Thai numerals accurately', () => {
    expect(toThaiNum(2570)).toBe('๒๕๗๐');
    expect(toThaiNum('สพ 0033.06/14/15')).toBe('สพ ๐๐๓๓.๐๖/๑๔/๑๕');
    expect(toArabic('สพ ๐๐๓๓.๐๖/๑๔/๑๕')).toBe('สพ 0033.06/14/15');
    expect(parseMasterSequenceNumber('สพ ๐๐๓๓.๐๖/๑๔/๑๕๙')).toBe(159);
    expect(parseMasterSequenceNumber('สพ 0033.06/14/159')).toBe(159);
  });

  it('[Case 26 / P0-04] computes Thai Fiscal Year accurately across Sep 30 / Oct 1 boundary', () => {
    expect(getFiscalYear('2026-09-30')).toBe(2569);
    expect(getFiscalYear('2026-10-01')).toBe(2570);
    expect(getFiscalYear('2026-11-13')).toBe(2570);
    expect(getFiscalYear('2027-09-30')).toBe(2570);
    expect(getFiscalYear('2027-10-01')).toBe(2571);
    expect(getFiscalYear('2569-10-01')).toBe(2570);
    expect(getFiscalYear('01/10/2026')).toBe(2570);
    expect(getFiscalYear('30/09/2026')).toBe(2569);
    expect(getFiscalQuarter('2026-10-15')).toBe('Q1');
    expect(getFiscalQuarter('2027-02-01')).toBe('Q2');
    expect(getFiscalQuarter('2027-05-20')).toBe('Q3');
    expect(getFiscalQuarter('2027-09-30')).toBe('Q4');
  });

  it('[Case 16] extracts and formats Unified Master Sequence prefixes identically to reference repo', () => {
    const reqId = 'สพ ๐๐๓๓.๐๖/๑๔/๑๒';
    const prefix = extractMasterSequencePrefix(reqId);
    expect(prefix).toBe('สพ ๐๐๓๓.๐๖/๑๔/');
    expect(parseMasterSequenceNumber(reqId)).toBe(12);
    expect(formatMasterSequenceNumber(prefix, 13)).toBe('สพ ๐๐๓๓.๐๖/๑๔/๑๓');
  });

  it('[Cases 11-14, 17] enforces Official Number rules for NULL, 0.00, < 1.00, and >= 1.00 Baht across PO, HO, OTHER', () => {
    // NULL amount
    expect(shouldIssueOfficialNumber(null, RecordType.PURCHASE)).toBe(false);
    expect(shouldIssueOfficialNumber(undefined, RecordType.HIRING)).toBe(false);
    // 0.00 Baht
    expect(shouldIssueOfficialNumber(0, RecordType.PURCHASE)).toBe(false);
    expect(shouldIssueOfficialNumber(0, RecordType.HIRING)).toBe(false);
    // Below 1.00 Baht (e.g., 0.50, 0.99)
    expect(shouldIssueOfficialNumber(0.5, RecordType.PURCHASE)).toBe(false);
    expect(shouldIssueOfficialNumber(0.99, RecordType.HIRING)).toBe(false);
    // Equal to 1.00 Baht and above
    expect(shouldIssueOfficialNumber(1.0, RecordType.PURCHASE)).toBe(true);
    expect(shouldIssueOfficialNumber(1.0, RecordType.HIRING)).toBe(true);
    expect(shouldIssueOfficialNumber(24500, RecordType.PURCHASE)).toBe(true);

    // RecordType.OTHER always issues reference number immediately
    expect(shouldIssueOfficialNumber(null, RecordType.OTHER)).toBe(true);
    expect(shouldIssueOfficialNumber(0, RecordType.OTHER)).toBe(true);
    expect(shouldIssueOfficialNumber(0.5, RecordType.OTHER)).toBe(true);
    expect(shouldIssueOfficialNumber(2500, RecordType.OTHER)).toBe(true);

    expect(formatOfficialNumber(RecordType.PURCHASE, 'พด.', 5, 2570)).toBe('พด. 5/2570');
    expect(formatOfficialNumber(RecordType.HIRING, null, 3, 2570)).toBe('จง. 3/2570');
    expect(formatOfficialNumber(RecordType.OTHER, 'พด.', 2, 2570)).toBe('พด. 2/2570');
    expect(parseOfficialRunningNumber('พด. 18/2570', 'พด.')).toBe(18);

    expect(thaiBahtText(null)).toBe('ไม่ระบุจำนวนเงิน');
    expect(thaiBahtText(0)).toBe('ศูนย์บาทถ้วน');
    expect(thaiBahtText(1)).toBe('หนึ่งบาทถ้วน');
    expect(thaiBahtText(24500)).toBe('สองหมื่นสี่พันห้าร้อยบาทถ้วน');
  });
});

describe('Part 2: API, Auth, RBAC, Business Logic, Concurrency & Numbering Safety Suite (P0-02, P0-03, P0-04 / Cases 1-10, 15, 18-25, 28-33, 41-43)', () => {
  let app: Express;
  let adminToken = '';
  let officerToken = '';
  let nurseToken = '';
  let execToken = '';
  const expectedEngine = (process.env.PROCUREMENT_DB_ENGINE || 'sqlite').toLowerCase();

  beforeAll(async () => {
    // Ensure production dist build exists before running full API + readiness tests
    const distCheck = verifyFrontendBuildArtifacts();
    if (!distCheck.valid) {
      execSync('npm run build', { stdio: 'inherit' });
    }

    await resetTestDatabase(':memory:');
    // [P0-04] Verify resetTestDatabase NEVER silently switches to SQLite when PROCUREMENT_DB_ENGINE=mysql
    const activeEngine = getActiveDbEngine();
    console.info(`[TEST SUITE ENGINE REPORT] Configured=${expectedEngine}, Active=${activeEngine}`);
    expect(activeEngine).toBe(expectedEngine === 'mysql' ? 'mysql' : 'sqlite');

    app = await createApp({ skipVite: true, attachFrontend: true });

    // [Case 1] Login for ADMIN, USER (dept_1), USER (dept_3), and EXECUTIVE
    const adminRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'admin', password: process.env.INITIAL_ADMIN_PASSWORD || 'Samchuk@2570' });
    expect(adminRes.status).toBe(200);
    adminToken = adminRes.body.token;

    const officerRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(officerRes.status).toBe(200);
    officerToken = officerRes.body.token;

    const nurseRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'nurse_proc', password: 'Officer@2570' });
    expect(nurseRes.status).toBe(200);
    nurseToken = nurseRes.body.token;

    const execRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'executive', password: 'Executive@2570' });
    expect(execRes.status).toBe(200);
    execToken = execRes.body.token;
  });

  it('[P0-02 & P0-03] verifies 4-stage Migration Bootstrap, untruncated Dry-Run Plan, and 14-point Strict Schema Compatibility Audit', async () => {
    const connEngine = await connectDatabaseOnly();
    expect(connEngine).toBe(expectedEngine === 'mysql' ? 'mysql' : 'sqlite');

    // Dry-run plan must return all 13 tables and 17 secondary indexes without truncation
    const plan = getMigrationPlan(connEngine);
    expect(plan.version).toBe('001_schema_init');
    expect(plan.tableStatements).toHaveLength(13);
    expect(plan.indexStatements).toHaveLength(17);
    expect(plan.tableStatements.every((s) => s.length > 40 && !s.endsWith('...'))).toBe(true);
    expect(plan.indexStatements.every((idx) => idx.sql.length > 20 && !idx.sql.endsWith('...'))).toBe(true);

    // Unapproved migration in production mode must fail closed
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(runSafeMigrations({ approved: false })).rejects.toThrow(
        /Automatic schema migration is strictly forbidden in production/
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    // Approved migration is idempotent and succeeds
    await expect(runSafeMigrations({ approved: true })).resolves.toBeUndefined();

    // Post-migration strict compatibility check (14 criteria)
    const audit = await validateDatabaseCompatibility();
    expect(audit.compatible).toBe(true);
    expect(audit.engine).toBe(connEngine);
    expect(audit.criticalBlockers).toHaveLength(0);
    expect(audit.missingTables).toHaveLength(0);
    expect(audit.missingColumns).toHaveLength(0);
    expect(audit.typeMismatches).toHaveLength(0);
    expect(audit.nullabilityMismatches).toHaveLength(0);
    expect(audit.primaryKeyIssues).toHaveLength(0);
    expect(audit.sequenceCompositePkValid).toBe(true);
    expect(audit.uniqueIndexIssues).toHaveLength(0);
    expect(audit.missingIndexes).toHaveLength(0);
    expect(audit.engineIssues).toHaveLength(0);
    expect(audit.charsetIssues).toHaveLength(0);
    expect(audit.collationIssues).toHaveLength(0);
    expect(audit.transactionCompatible).toBe(true);
  });

  it('[Cases 42-43 / P0-07] passes health/live, health/ready (with frontendReady & active engine), and health/version checks', async () => {
    const live = await request(app).get('/api/Procurement/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('UP');
    expect(live.body.service).toBe('ProcurementStandalone');

    const ready = await request(app).get('/api/Procurement/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');
    expect(ready.body.databaseEngine).toBe(expectedEngine === 'mysql' ? 'mysql' : 'sqlite');
    expect(ready.body.schemaCompatible).toBe(true);
    expect(ready.body.transactionCompatible).toBe(true);
    expect(ready.body.sequenceCompositePkValid).toBe(true);
    expect(ready.body.frontendReady).toBe(true);
    expect(ready.body.frontendReferencedAssets.length).toBeGreaterThanOrEqual(2);

    const ver = await request(app).get('/api/Procurement/health/version');
    expect(ver.status).toBe(200);
    expect(ver.body.applicationVersion).toBe('2.0.0');
    expect(ver.body.frontendAssetsValid).toBe(true);
  });

  it('[Cases 2-3] handles logout and session expiration properly', async () => {
    const loginRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(loginRes.status).toBe(200);
    const tempToken = loginRes.body.token;

    const meOk = await request(app)
      .get('/api/Procurement/auth/me')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(meOk.status).toBe(200);

    // [Case 3] Simulate session expiration in DB
    await dbExecute(`UPDATE sessions SET expires_at = ? WHERE user_id = 'usr_officer' AND expires_at = ?`, [
      Date.now() - 10_000,
      loginRes.body.expiresAt,
    ]);
    const expiredRes = await request(app)
      .get('/api/Procurement/auth/me')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(expiredRes.status).toBe(401);

    // [Case 2] Login again and explicitly logout
    const login2 = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    const token2 = login2.body.token;

    const logoutRes = await request(app)
      .post('/api/Procurement/auth/logout')
      .set('Authorization', `Bearer ${token2}`);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/Procurement/auth/me')
      .set('Authorization', `Bearer ${token2}`);
    expect(afterLogout.status).toBe(401);
  });

  it('[Cases 4-7] enforces Role-Based Access Control (ADMIN, USER, EXECUTIVE) and Department Access Control', async () => {
    expect((await request(app).get('/api/Procurement/procurements')).status).toBe(401);

    const execDash = await request(app)
      .get('/api/Procurement/dashboard/executive')
      .set('Authorization', `Bearer ${execToken}`);
    expect(execDash.status).toBe(200);

    const execCreate = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${execToken}`)
      .send({
        requestDate: '2026-11-10',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 1000,
        type: 'PURCHASE',
      });
    expect(execCreate.status).toBe(403);

    const userExecDash = await request(app)
      .get('/api/Procurement/dashboard/executive')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userExecDash.status).toBe(403);

    const userUsersList = await request(app)
      .get('/api/Procurement/users')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userUsersList.status).toBe(403);

    const adminUsersList = await request(app)
      .get('/api/Procurement/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminUsersList.status).toBe(200);

    const blockCrossDeptEdit = await request(app)
      .patch('/api/Procurement/procurements/proc_seed_3')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ remarks: 'พยายามแก้ไขข้ามหน่วยงาน' });
    expect(blockCrossDeptEdit.status).toBe(403);
  });

  it('[Cases 8-15 & P0-04] creates PURCHASE, HIRING, OTHER with NULL, 0, <1, =1 Baht, auto-issues Official Number on edit, and preserves existing Official Number on subsequent edits', async () => {
    // [Case 11] Create PURCHASE with amount = null
    const nullRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุสำนักงาน',
        itemCount: 2,
        amount: null,
        company: 'สืบราคา',
        remarks: 'ทดสอบไม่ระบุจำนวนเงิน',
        type: 'PURCHASE',
        force: true,
      });
    expect(nullRes.status).toBe(201);
    expect(nullRes.body.officialNumber).toBeNull();

    // [Case 12] Create PURCHASE with amount = 0
    const zeroRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 0,
        company: 'รับบริจาค',
        remarks: 'ทดสอบจำนวนเงิน 0 บาท',
        type: 'PURCHASE',
        force: true,
      });
    expect(zeroRes.status).toBe(201);
    expect(zeroRes.body.officialNumber).toBeNull();

    // [Case 13] Create PURCHASE with amount = 0.50 (< 1 Baht -> no official number)
    const subOneRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 0.5,
        company: 'เศษสตางค์',
        remarks: 'ทดสอบจำนวนเงินต่ำกว่า 1 บาท',
        type: 'PURCHASE',
        force: true,
      });
    expect(subOneRes.status).toBe(201);
    expect(subOneRes.body.officialNumber).toBeNull();

    // [Case 8 & 14] Create PURCHASE with amount = 1.00 (= 1 Baht -> issues official PO number)
    const oneBahtPo = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 1.0,
        company: 'ร้านค้า 1 บาท',
        remarks: 'ทดสอบจำนวนเงินเท่ากับ 1 บาท',
        type: 'PURCHASE',
        force: true,
      });
    expect(oneBahtPo.status).toBe(201);
    expect(oneBahtPo.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);

    // [Case 9] Create HIRING with amount >= 1
    const hoRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'จ้างเหมาบริการและซ่อมบำรุง',
        itemCount: 1,
        amount: 4500.0,
        company: 'บริษัท ซ่อมบำรุง จำกัด',
        remarks: 'ทดสอบจัดจ้าง HO',
        type: 'HIRING',
        force: true,
      });
    expect(hoRes.status).toBe(201);
    expect(hoRes.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);

    // [Case 10] Create OTHER with amount = null -> immediately issues reference number
    const otherRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุวิทยาศาสตร์และการแพทย์',
        itemCount: 1,
        amount: null,
        company: 'คณะกรรมการกำหนดคุณลักษณะ',
        remarks: 'ทดสอบทะเบียนคุมอื่นๆ OTHER',
        type: 'OTHER',
        force: true,
      });
    expect(otherRes.status).toBe(201);
    expect(otherRes.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);

    // [Case 15] Edit Amount: Update nullRes from null to 3200.00 -> must auto-issue officialNumber!
    const editAmtRes = await request(app)
      .patch(`/api/Procurement/procurements/${nullRes.body.id}`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ amount: 3200.0 });
    expect(editAmtRes.status).toBe(200);
    expect(editAmtRes.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);

    const issuedRequestId = editAmtRes.body.requestId;
    const issuedOfficialNumber = editAmtRes.body.officialNumber;

    // [P0-04: Existing Number Preservation on Edit]
    // Editing amount, company, or remarks on an already-numbered record MUST preserve its original requestId and officialNumber
    const secondEditRes = await request(app)
      .patch(`/api/Procurement/procurements/${nullRes.body.id}`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        amount: 4800.0,
        company: 'บริษัท แก้ไขราคาแต่ห้ามเปลี่ยนเลข จำกัด',
        remarks: 'แก้ไขวงเงินครั้งที่ 2 ต้องคงเลขสั่งซื้อเดิม',
      });
    expect(secondEditRes.status).toBe(200);
    expect(secondEditRes.body.requestId).toBe(issuedRequestId);
    expect(secondEditRes.body.officialNumber).toBe(issuedOfficialNumber);
  });

  it('[P0-04] prevents Deleted Number Reuse and enforces Backdated Chronology Guard', async () => {
    // 1. Create a latest dated record on 2026-11-20
    const recA = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-20',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 1500,
        company: 'บริษัท ทดสอบห้ามใช้เลขซ้ำ จำกัด',
        type: 'PURCHASE',
        force: true,
      });
    expect(recA.status).toBe(201);
    const seqA = parseMasterSequenceNumber(recA.body.requestId);
    const poA = parseOfficialRunningNumber(recA.body.officialNumber, 'พด.');

    // 2. Soft-delete recA (the highest-numbered record)
    const delA = await request(app)
      .delete(`/api/Procurement/procurements/${recA.body.id}`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ reason: 'ลบรายการล่าสุดเพื่อพิสูจน์ว่าไม่นำเลขกลับมาใช้ซ้ำ' });
    expect(delA.status).toBe(200);

    // 3. Create next record recB -> MUST advance to seqA + 1 and poA + 1 (never reuse seqA or poA!)
    const recB = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-20',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 2000,
        company: 'บริษัท รายการถัดไปหลังลบ จำกัด',
        type: 'PURCHASE',
        force: true,
      });
    expect(recB.status).toBe(201);
    expect(parseMasterSequenceNumber(recB.body.requestId)).toBe(seqA + 1);
    expect(parseOfficialRunningNumber(recB.body.officialNumber, 'พด.')).toBe(poA + 1);

    // 4. Also test permanent delete of an unvalued draft record with highest master sequence
    const draftHighest = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-20',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: null,
        company: 'บริษัท ทดสอบลบถาวรห้ามเลขถอยหลัง',
        type: 'PURCHASE',
        force: true,
      });
    expect(draftHighest.status).toBe(201);
    const draftSeq = parseMasterSequenceNumber(draftHighest.body.requestId);

    // Permanent delete by admin
    const permDel = await request(app)
      .delete(`/api/Procurement/procurements/${draftHighest.body.id}/permanent`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        confirmRequestId: draftHighest.body.requestId,
        reason: 'ทดสอบลบถาวรแล้วเลขถัดไปต้องเดินหน้าต่อ',
      });
    expect(permDel.status).toBe(200);

    const afterPermDel = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-20',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: null,
        company: 'บริษัท หลังลบถาวร',
        type: 'PURCHASE',
        force: true,
      });
    expect(afterPermDel.status).toBe(201);
    expect(parseMasterSequenceNumber(afterPermDel.body.requestId)).toBe(draftSeq + 1);

    // 5. [P0-04: Backdated Record Chronology Check]
    // Attempting to create a record on 2026-11-01 (earlier than 2026-11-20) WITHOUT force:true must return 409 warning
    const backdatedBlocked = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-01',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 900,
        company: 'บริษัท ลงวันที่ย้อนหลัง',
        type: 'PURCHASE',
      });
    expect(backdatedBlocked.status).toBe(409);
    expect(backdatedBlocked.body.isWarning).toBe(true);
    expect(backdatedBlocked.body.message).toContain('2026-11-20');

    // Direct transactional helper verification
    const chronoCheck = await withTransaction((tx) =>
      checkBackdatedChronologyTx(tx, {
        departmentId: 'dept_1',
        amount: 900,
        requestDate: '2026-11-01',
        type: RecordType.PURCHASE,
      })
    );
    expect(chronoCheck.valid).toBe(false);
    expect(chronoCheck.message).toContain('2026-11-20');
  });

  it('[Cases 18-25] handles Consideration, Receiving, Lock/Unlock, Soft Delete, Restore, Permanent Delete Guard & Audit Log', async () => {
    const draftRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-21',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: null,
        company: 'บริษัท ทดสอบวงจรเอกสาร จำกัด',
        type: 'PURCHASE',
        force: true,
      });
    expect(draftRes.status).toBe(201);
    const draftId = draftRes.body.id;

    // [Case 20] Soft Delete
    const softDel = await request(app)
      .delete(`/api/Procurement/procurements/${draftId}`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ reason: 'ทดสอบย้ายเข้าถังขยะ' });
    expect(softDel.status).toBe(200);

    // [Case 21] Restore Record (ADMIN only)
    const restoreRec = await request(app)
      .post(`/api/Procurement/procurements/${draftId}/restore`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(restoreRec.status).toBe(200);

    const createRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-21',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: 5500,
        company: 'บริษัท ทดสอบเลขรัน จำกัด',
        type: 'PURCHASE',
        force: true,
      });
    expect(createRes.status).toBe(201);
    const procId = createRes.body.id;
    const reqSeqNum = parseMasterSequenceNumber(createRes.body.requestId);

    // [Case 18] Issue Consideration
    const consRes = await request(app)
      .put(`/api/Procurement/procurements/${procId}/consideration`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ considerationDate: '2026-11-22' });
    expect(consRes.status).toBe(200);
    const consSeqNum = parseMasterSequenceNumber(consRes.body.considerationNumber);
    expect(consSeqNum).toBe(reqSeqNum + 1);

    // [Case 19] Issue Receiving
    const recvRes = await request(app)
      .put(`/api/Procurement/procurements/${procId}/receiving`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ receiveDate: '2026-11-23' });
    expect(recvRes.status).toBe(200);
    const recvSeqNum = parseMasterSequenceNumber(recvRes.body.deliveryNoteNo);
    expect(recvSeqNum).toBe(consSeqNum + 1);

    // [Case 23] Document Lock
    const lockRes = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ isLocked: true, reason: 'ตรวจรับครบถ้วน' });
    expect(lockRes.status).toBe(200);

    const userUnlockAttempt = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ isLocked: false });
    expect(userUnlockAttempt.status).toBe(403);

    // [Case 24] Document Unlock by ADMIN
    const unlockRes = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isLocked: false, reason: 'ผู้ดูแลระบบปลดล็อกเพื่อทดสอบ' });
    expect(unlockRes.status).toBe(200);

    // [Case 22] Permanent Delete Protection
    const permDelProtected = await request(app)
      .delete(`/api/Procurement/procurements/${procId}/permanent`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirmRequestId: createRes.body.requestId, reason: 'ทดสอบป้องกันลบถาวร' });
    expect(permDelProtected.status).toBe(409);

    // [Case 25] Audit Log verification
    const historyRes = await request(app)
      .get(`/api/Procurement/procurements/${procId}/history`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.history.length).toBeGreaterThanOrEqual(4);
  });

  it('[Cases 28-30 & P0-04] handles 100 concurrent requests, sequence initialization race, deadlock retry, and transaction rollback', async () => {
    // [Case 28] 100 Concurrent HTTP Requests
    const concurrencyCount = 100;
    const promises = Array.from({ length: concurrencyCount }, (_, idx) =>
      request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${officerToken}`)
        .send({
          requestDate: '2026-11-25',
          category: 'วัสดุสำนักงาน',
          itemCount: 1,
          amount: 100 + idx,
          company: `Concurrent Vendor ${idx + 1}`,
          remarks: `Concurrency test #${idx + 1}`,
          type: 'PURCHASE',
          force: true,
        })
    );

    const responses = await Promise.all(promises);
    const requestIds = new Set<string>();
    const officialNumbers = new Set<string>();

    for (const res of responses) {
      expect(res.status).toBe(201);
      requestIds.add(res.body.requestId);
      officialNumbers.add(res.body.officialNumber);
    }

    expect(requestIds.size).toBe(concurrencyCount);
    expect(officialNumbers.size).toBe(concurrencyCount);

    // [Case 29 / P0-04] Sequence Row Initialization Race for a brand-new fiscal year (FY 2575)
    const newFyConcurrency = 25;
    const initSeqPromises = Array.from({ length: newFyConcurrency }, () =>
      withTransaction(async (tx) => {
        const masterNo = await generateMasterSequenceTx(tx, {
          deptId: 'dept_6',
          requestDate: '2031-10-15', // FY 2575
        });
        const officialNo = await generateOfficialNumberTx(tx, {
          type: RecordType.PURCHASE,
          amount: 500,
          requestDate: '2031-10-15',
          departmentId: 'dept_6',
        });
        return { masterNo, officialNo };
      })
    );
    const initResults = await Promise.all(initSeqPromises);
    const uniqueMasters = new Set(initResults.map((r) => r.masterNo));
    const uniqueOfficials = new Set(initResults.map((r) => r.officialNo));
    expect(uniqueMasters.size).toBe(newFyConcurrency);
    expect(uniqueOfficials.size).toBe(newFyConcurrency);

    // [P0-04: Deadlock Retry Verification]
    // Simulate a transient MySQL ER_LOCK_DEADLOCK (errno 1213) on the first 2 attempts and verify automatic retry succeeds
    let attempts = 0;
    const retryResult = await withTransaction(async (tx) => {
      attempts += 1;
      if (attempts <= 2) {
        const deadlockErr = new Error('Deadlock found when trying to get lock; try restarting transaction') as Error & {
          code?: string;
          errno?: number;
        };
        deadlockErr.code = 'ER_LOCK_DEADLOCK';
        deadlockErr.errno = 1213;
        throw deadlockErr;
      }
      return generateMasterSequenceTx(tx, {
        deptId: 'dept_6',
        requestDate: '2031-10-16',
      });
    });
    expect(attempts).toBe(3);
    expect(retryResult).toMatch(/^สพ /);

    // [Case 30] Transaction Rollback on non-transient error ensures sequence counter and table rows are rolled back cleanly
    const beforeRows = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`);
    const countBefore = Number(beforeRows[0].cnt);

    await expect(
      withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO procurements (
            id, request_id, request_date, fiscal_year, category, item_count, amount,
            company, remarks, official_number, type, department_id, created_by,
            created_at, updated_at, is_deleted, is_locked
          ) VALUES ('proc_rollback_test', 'สพ/๙๙๙๙', '2026-11-25', 2570, 'วัสดุ', 1, 100, 'Co', 'Rem', NULL, 'PURCHASE', 'dept_1', 'usr_admin', 1, 1, 0, 0)`
        );
        throw new Error('SIMULATED_TRANSACTION_FAILURE');
      })
    ).rejects.toThrow('SIMULATED_TRANSACTION_FAILURE');

    const afterRows = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`);
    expect(Number(afterRows[0].cnt)).toBe(countBefore);

    // [P0-04: Multi-Process / Multi-Worker Concurrency Simulation]
    const workerCount = 4;
    const requestsPerWorker = 10;
    const workerClusters = Array.from({ length: workerCount }, (_, wIdx) =>
      Promise.all(
        Array.from({ length: requestsPerWorker }, (__, rIdx) =>
          withTransaction(async (tx) => {
            const masterNo = await generateMasterSequenceTx(tx, {
              deptId: 'dept_1',
              requestDate: '2026-11-26',
            });
            const officialNo = await generateOfficialNumberTx(tx, {
              type: RecordType.HIRING,
              amount: 2500 + wIdx * 100 + rIdx,
              requestDate: '2026-11-26',
              departmentId: 'dept_1',
            });
            return { masterNo, officialNo };
          })
        )
      )
    );
    const clusterResults = (await Promise.all(workerClusters)).flat();
    expect(new Set(clusterResults.map((x) => x.masterNo)).size).toBe(
      workerCount * requestsPerWorker
    );
    expect(new Set(clusterResults.map((x) => x.officialNo)).size).toBe(
      workerCount * requestsPerWorker
    );
  });

  it('[P0-02] safely handles empty string, null, pre-parsed MySQL JSON objects/arrays, valid JSON, and malformed JSON without Unhandled Rejection', async () => {
    // 1. Unit tests for safeParseJsonColumn across all edge cases
    expect(safeParseJsonColumn(null, [])).toEqual([]);
    expect(safeParseJsonColumn(undefined, [])).toEqual([]);
    expect(safeParseJsonColumn('', [])).toEqual([]);
    expect(safeParseJsonColumn('   ', [])).toEqual([]);
    expect(safeParseJsonColumn([], [])).toEqual([]);
    expect(
      safeParseJsonColumn(
        [{ field: 'amount', oldValue: 100, newValue: 200 }],
        []
      )
    ).toEqual([{ field: 'amount', oldValue: 100, newValue: 200 }]);
    expect(
      safeParseJsonColumn(
        '[{"field":"amount","oldValue":100,"newValue":200}]',
        []
      )
    ).toEqual([{ field: 'amount', oldValue: 100, newValue: 200 }]);
    expect(safeParseJsonColumn('{corrupted_unclosed_json', [])).toEqual([]);
    expect(safeParseJsonColumn('{corrupted_unclosed_json', { fallback: 1 })).toEqual({
      fallback: 1,
    });
    expect(safeParseJsonColumn({ procurements: 10 }, {})).toEqual({ procurements: 10 });
    expect(safeParseJsonColumn(Buffer.from('[{"field":"remarks"}]', 'utf8'), [])).toEqual([
      { field: 'remarks' },
    ]);
    expect(safeParseJsonColumn(Buffer.from('{bad_buffer_json', 'utf8'), [])).toEqual([]);

    // 2. If running on SQLite (TEXT column), insert edge-case empty and malformed JSON into audit_logs
    //    and verify /procurements/:id/history and /audit-logs return HTTP 200 with 0 unhandled errors
    if (getActiveDbEngine() === 'sqlite') {
      await dbExecute(
        `INSERT INTO audit_logs (id, timestamp, user_id, user_name, action, record_id, request_id, details, changes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'audit_edge_empty_str',
          Date.now(),
          'usr_admin',
          'Admin',
          'UPDATE',
          'proc_edge_json_test',
          'สพ/๐๐๑',
          'Empty changes string edge case',
          '',
        ]
      );
      await dbExecute(
        `INSERT INTO audit_logs (id, timestamp, user_id, user_name, action, record_id, request_id, details, changes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'audit_edge_malformed_str',
          Date.now() + 1,
          'usr_admin',
          'Admin',
          'UPDATE',
          'proc_edge_json_test',
          'สพ/๐๐๑',
          'Malformed changes string edge case',
          '{corrupted_json_input',
        ]
      );

      const edgeHistRes = await request(app)
        .get('/api/Procurement/procurements/proc_edge_json_test/history')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(edgeHistRes.status).toBe(200);
      expect(edgeHistRes.body.success).toBe(true);
      expect(edgeHistRes.body.history).toHaveLength(2);
      expect(edgeHistRes.body.history[0].changes).toEqual([]);
      expect(edgeHistRes.body.history[1].changes).toEqual([]);
    }

    const auditLogsRes = await request(app)
      .get('/api/Procurement/audit-logs?limit=20')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditLogsRes.status).toBe(200);
    expect(Array.isArray(auditLogsRes.body)).toBe(true);
  });

  it('[Cases 31-33 & P0-02] creates verified backups, previews restore, rejects invalid SHA-256 checksum, and returns HTTP 400 on malformed backup JSON', async () => {
    const bkpRes = await request(app)
      .post('/api/Procurement/backups')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Automated CI Backup Verification' });
    expect(bkpRes.status).toBe(201);
    expect(bkpRes.body.backup.checksumSha256).toHaveLength(64);

    const listBkpRes = await request(app)
      .get('/api/Procurement/backups')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listBkpRes.status).toBe(200);
    expect(Array.isArray(listBkpRes.body)).toBe(true);
    expect(listBkpRes.body[0].recordCounts).toBeDefined();

    const previewRes = await request(app)
      .post('/api/Procurement/backups/restore-preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: bkpRes.body.payload });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.checksumValid).toBe(true);

    const tampered = JSON.parse(JSON.stringify(bkpRes.body.payload));
    tampered.data.workGroups.push({ id: 'wg_hack', name: 'Tampered', prefix: 'XX.' });
    const badRestore = await request(app)
      .post('/api/Procurement/backups/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: tampered });
    expect(badRestore.status).toBe(400);

    // [P0-02] Malformed JSON string in backup restore-preview and restore must return HTTP 400 (never 500 or unhandled error)
    const malformedPreview = await request(app)
      .post('/api/Procurement/backups/restore-preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: '{corrupted_backup_json' });
    expect(malformedPreview.status).toBe(400);
    expect(malformedPreview.body.code).toBe('INVALID_BACKUP_JSON');

    const malformedRestore = await request(app)
      .post('/api/Procurement/backups/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: '{corrupted_backup_json' });
    expect(malformedRestore.status).toBe(400);
    expect(malformedRestore.body.code).toBe('INVALID_BACKUP_JSON');
  });

  it('[Case 41] returns JSON 404 for unknown API routes and blocks HTTP access to sensitive files', async () => {
    const unknownApi = await request(app).get('/api/Procurement/non-existent-endpoint');
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers['content-type']).toMatch(/application\/json/);
    expect(unknownApi.body.success).toBe(false);

    const unknownRootApi = await request(app).get('/api/OtherSystem/test');
    expect(unknownRootApi.status).toBe(404);
    expect(unknownRootApi.headers['content-type']).toMatch(/application\/json/);

    expect((await request(app).get('/.env')).status).toBe(403);
    expect((await request(app).get('/data/procurement_standalone_test.sqlite')).status).toBe(403);
    expect((await request(app).get('/Certs/server.key')).status).toBe(403);
    expect((await request(app).get('/backend/db.ts')).status).toBe(403);
  });
});

describe('Part 3: Production Hardening, HTTPS Single-Port, Fail-Closed Frontend & WinSW/Deploy Verification (P0-05 to P0-09 / Cases 34-40, 44-45)', () => {
  it('[Cases 34-36] enforces Production Database Fail-Closed, Seed Disabled, and Auto-Migration Disabled', async () => {
    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'sqlite',
      })
    ).toThrow(/Production requires PROCUREMENT_DB_ENGINE=mysql/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        ALLOW_SQLITE_FALLBACK: 'true',
      })
    ).toThrow(/ALLOW_SQLITE_FALLBACK=true is strictly forbidden/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        USE_MOCK_DATA: 'true',
      })
    ).toThrow(/USE_MOCK_DATA=true is strictly forbidden/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        PROCUREMENT_DB_HOST: '10.1.0.201',
      })
    ).toThrow(/Missing required production database configuration/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        PROCUREMENT_DB_HOST: '10.1.0.201',
        PROCUREMENT_DB_NAME: 'samchuk_proc',
        PROCUREMENT_DB_USER: 'proc_user',
        SKIP_INITIAL_SEED: 'false',
      })
    ).toThrow(/SKIP_INITIAL_SEED=false is forbidden/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        PROCUREMENT_DB_HOST: '10.1.0.201',
        PROCUREMENT_DB_NAME: 'samchuk_proc',
        PROCUREMENT_DB_USER: 'proc_user',
        AUTO_MIGRATE: 'true',
      })
    ).toThrow(/AUTO_MIGRATE=true is forbidden/);

    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        PROCUREMENT_DB_HOST: '10.1.0.201',
        PROCUREMENT_DB_NAME: 'samchuk_proc',
        PROCUREMENT_DB_USER: 'proc_user',
        ALLOW_SQLITE_FALLBACK: 'false',
        SKIP_INITIAL_SEED: 'true',
        AUTO_MIGRATE: 'false',
        AUTO_BACKFILL: 'false',
      })
    ).not.toThrow();
  });

  it('[Cases 37-38] enforces HTTPS Startup with valid TLS certificates and fails closed on invalid or missing certificates', async () => {
    expect(() =>
      validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'false',
      })
    ).toThrow(/Production requires HTTPS_ENABLED=true/);

    expect(() =>
      validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'true',
        HTTPS_CERT_PATH: '/nonexistent/server.crt',
        HTTPS_KEY_PATH: '/nonexistent/server.key',
      })
    ).toThrow(/HTTPS Certificate file not found/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samchuk_tls_test_'));
    const badCertPath = path.join(tmpDir, 'bad.crt');
    const badKeyPath = path.join(tmpDir, 'bad.key');
    fs.writeFileSync(badCertPath, 'NOT_A_VALID_CERT', 'utf8');
    fs.writeFileSync(badKeyPath, 'NOT_A_VALID_KEY', 'utf8');

    expect(() =>
      validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'true',
        HTTPS_CERT_PATH: badCertPath,
        HTTPS_KEY_PATH: badKeyPath,
      })
    ).toThrow(/Invalid PEM format/);

    const goodCertPath = path.join(tmpDir, 'server.crt');
    const goodKeyPath = path.join(tmpDir, 'server.key');
    try {
      execSync(
        `openssl req -x509 -newkey rsa:2048 -nodes -keyout "${goodKeyPath}" -out "${goodCertPath}" -days 1 -subj "/CN=10.2.0.23" -addext "subjectAltName=IP:10.2.0.23,IP:127.0.0.1"`,
        { stdio: 'ignore' }
      );
      const creds = validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'true',
        HTTPS_CERT_PATH: goodCertPath,
        HTTPS_KEY_PATH: goodKeyPath,
      });
      expect(creds).not.toBeNull();
      expect(creds?.cert).toContain('-----BEGIN CERTIFICATE-----');

      const protoSrv = await createProtocolServer(
        {
          NODE_ENV: 'test',
          HTTPS_ENABLED: 'true',
          HTTPS_CERT_PATH: goodCertPath,
          HTTPS_KEY_PATH: goodKeyPath,
          PORT: '4102',
        },
        { skipVite: true }
      );
      expect(protoSrv.protocol).toBe('https');
      expect(protoSrv.port).toBe(4102);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('[Cases 39-40 & P0-05/P0-07] serves verified Frontend Bundle under /Procurement/ (200), redirects /Procurement -> /Procurement/ (302), and fails closed (HTTP 503) if dist/index.html or referenced JS/CSS assets are missing', async () => {
    expect(normalizeFrontendBasePath('/Procurement')).toBe('/Procurement/');
    expect(normalizeFrontendBasePath('/Procurement/')).toBe('/Procurement/');
    expect(normalizeApiBasePath('/api/Procurement/')).toBe('/api/Procurement');

    // 1. Verify real dist build artifacts exist and pass verification
    const realDistStatus = verifyFrontendBuildArtifacts();
    expect(realDistStatus.valid).toBe(true);
    expect(realDistStatus.indexExists).toBe(true);
    expect(realDistStatus.referencedAssets.length).toBeGreaterThanOrEqual(2);
    expect(realDistStatus.missingAssets).toHaveLength(0);

    // 2. [P0-05] Verify static dist serving behavior:
    //    - GET /Procurement  (without slash) -> HTTP 302 (Location: /Procurement/)
    //    - GET /Procurement/ (with slash)    -> HTTP 200 (text/html)
    //    - GET /Procurement/purchase         -> HTTP 200 (text/html)
    //    - Referenced JS/CSS assets          -> HTTP 200
    //    - API routes (/api/Procurement/*)   -> Never redirected to frontend
    const feApp = await createApp({
      attachFrontend: true,
      skipVite: false,
      distPath: path.join(process.cwd(), 'dist'),
    });

    const redirectRes = await request(feApp).get('/Procurement');
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.location).toBe('/Procurement/');

    const rootRes = await request(feApp).get('/Procurement/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toMatch(/text\/html/);
    expect(rootRes.text).toContain('<div id="root"></div>');

    for (const assetUrl of realDistStatus.referencedAssets) {
      const assetRes = await request(feApp).get(assetUrl);
      expect(assetRes.status).toBe(200);
    }

    const spaRefreshRes = await request(feApp).get('/Procurement/purchase');
    expect(spaRefreshRes.status).toBe(200);
    expect(spaRefreshRes.headers['content-type']).toMatch(/text\/html/);

    const apiHealthRes = await request(feApp).get('/api/Procurement/health/live');
    expect(apiHealthRes.status).toBe(200);
    expect(apiHealthRes.headers['content-type']).toMatch(/application\/json/);

    // 3. [P0-05 & P0-07] Verify verifyFrontendBuildArtifacts and HTTP 503 fail-closed response if dist/index.html or referenced asset is missing
    const brokenTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samchuk_broken_dist_'));
    try {
      // Case A: Missing index.html -> HTTP 503
      const missingIndexCheck = verifyFrontendBuildArtifacts(brokenTmpDir, false);
      expect(missingIndexCheck.valid).toBe(false);
      expect(missingIndexCheck.indexExists).toBe(false);

      const brokenAppMissingIndex = await createApp({
        attachFrontend: true,
        skipVite: false,
        distPath: brokenTmpDir,
      });
      const res503MissingIndex = await request(brokenAppMissingIndex).get('/Procurement/');
      expect(res503MissingIndex.status).toBe(503);
      expect(res503MissingIndex.body.code).toBe('FRONTEND_BUILD_UNAVAILABLE');

      // Case B: index.html exists but references a missing JS bundle -> HTTP 503
      fs.writeFileSync(
        path.join(brokenTmpDir, 'index.html'),
        '<!doctype html><html><head><script type="module" src="/Procurement/assets/missing-bundle.js"></script></head><body><div id="root"></div></body></html>',
        'utf8'
      );
      const missingAssetCheck = verifyFrontendBuildArtifacts(brokenTmpDir, false);
      expect(missingAssetCheck.valid).toBe(false);
      expect(missingAssetCheck.indexExists).toBe(true);
      expect(missingAssetCheck.missingAssets).toContain('/Procurement/assets/missing-bundle.js');

      const res503MissingAsset = await request(brokenAppMissingIndex).get('/Procurement/');
      expect(res503MissingAsset.status).toBe(503);
      expect(res503MissingAsset.body.missingAssets).toContain(
        '/Procurement/assets/missing-bundle.js'
      );
    } finally {
      fs.rmSync(brokenTmpDir, { recursive: true, force: true });
    }
  });

  it('[Cases 44-45 & P0-06/P0-07/P0-08/P0-09] verifies WinSW Least-Privilege Security, PowerShell Parameter Contract Alignment, Clean Release Directory Replacement Rollback, and GitHub Data Protection', () => {
    const winSwXmlPath = path.resolve(process.cwd(), 'service', 'ProcurementStandalone.xml');
    expect(fs.existsSync(winSwXmlPath)).toBe(true);
    const xml = fs.readFileSync(winSwXmlPath, 'utf8');
    expect(xml).toContain('<id>ProcurementStandalone</id>');
    expect(xml).toContain('<workingdirectory>D:\\WebApps\\Procurement\\App</workingdirectory>');
    expect(xml).toContain('<domain>NT AUTHORITY</domain>');
    expect(xml).toContain('<user>LocalService</user>');
    expect(xml).toContain('delay="5 sec"');
    expect(xml).toContain('delay="30 sec"');
    expect(xml).toContain('delay="60 sec"');

    const installPs1 = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/install-windows-service.ps1'),
      'utf8'
    );
    expect(installPs1).toContain('NT AUTHORITY\\LocalService');
    expect(installPs1).toContain('icacls.exe');
    expect(installPs1).toContain('$LASTEXITCODE');

    // [P0-06] Verify Parameter Contract alignment across all service and deployment PowerShell scripts
    const paramContractScripts = [
      'scripts/install-service.ps1',
      'scripts/install-windows-service.ps1',
      'scripts/uninstall-service.ps1',
      'scripts/uninstall-windows-service.ps1',
      'scripts/start-service.ps1',
      'scripts/stop-service.ps1',
      'scripts/restart-service.ps1',
      'scripts/status-service.ps1',
      'scripts/check-health.ps1',
      'deployment/Deploy_Procurement.ps1',
    ];

    for (const relPath of paramContractScripts) {
      const fullPath = path.resolve(process.cwd(), relPath);
      expect(fs.existsSync(fullPath)).toBe(true);
      const content = fs.readFileSync(fullPath, 'utf8');
      // Every service/deploy script must accept -ServiceName, -InstallRoot, and -Port in its parameter contract
      expect(content).toMatch(/\$ServiceName/);
      expect(content).toMatch(/\$InstallRoot/);
      expect(content).toMatch(/\$Port/);
      // Ensure NO operational or deployment script contains forbidden global kill/reset commands
      expect(content).not.toMatch(/taskkill\s+\/IM\s+node\.exe/i);
      expect(content).not.toMatch(/Stop-Process\s+-Name\s+node/i);
      expect(content).not.toMatch(/iisreset/i);
      expect(content).not.toMatch(/git\s+reset\s+--hard/i);
      expect(content).not.toMatch(/git\s+clean\s+-fd/i);
    }

    const deployBat = fs.readFileSync(
      path.resolve(process.cwd(), 'Deploy_Procurement.bat'),
      'utf8'
    );
    expect(deployBat).not.toMatch(/taskkill\s+\/IM\s+node\.exe/i);

    // [P0-07] Verify Clean Release Directory Replacement during activation and rollback
    const deployPs1 = fs.readFileSync(
      path.resolve(process.cwd(), 'deployment/Deploy_Procurement.ps1'),
      'utf8'
    );
    expect(deployPs1).toContain('Invoke-AppRollback');
    expect(deployPs1).toContain('Remove-Item -Path $appDir -Recurse -Force');
    expect(deployPs1).toContain('$CheckOnly');
    expect(deployPs1).toContain('$DryRun');
    expect(deployPs1).toContain('$ApproveMigrations');
    expect(deployPs1).toContain('Assert-NativeExitCode');

    // [P0-09] Verify no runtime databases, logs, or bun.lock exist in workspace root
    expect(fs.existsSync(path.resolve(process.cwd(), 'bun.lock'))).toBe(false);
    expect(fs.existsSync(path.resolve(process.cwd(), 'data'))).toBe(false);
    expect(fs.existsSync(path.resolve(process.cwd(), 'logs'))).toBe(false);
  });
});

describe('Part 4: Legacy 8-Table Schema Compatibility & Fail-Closed Core Integrity Suite (SAM-DEV V1.1)', () => {
  it('starts up and operates end-to-end on the exact 8-table Legacy Schema (database.sql) without the 21 extended columns or 4 supplemental tables, while preserving Fail-Closed validation on core blockers', async () => {
    // Only run the raw 8-table DDL simulation on SQLite engine (or verify active engine compatibility)
    if (getActiveDbEngine() !== 'sqlite') {
      const report = await validateDatabaseCompatibility();
      expect(report.compatible).toBe(true);
      expect(report.criticalBlockers).toHaveLength(0);
      return;
    }

    const prevAutoMigrate = process.env.AUTO_MIGRATE;
    const prevSkipSeed = process.env.SKIP_INITIAL_SEED;
    const prevSqlitePath = process.env.PROCUREMENT_SQLITE_PATH;

    try {
      process.env.AUTO_MIGRATE = 'false';
      process.env.SKIP_INITIAL_SEED = 'true';
      process.env.PROCUREMENT_SQLITE_PATH = ':memory:';

      // 1. Close previous connection and connect a fresh in-memory database without auto-migrating or seeding
      await closeDatabase();
      await connectDatabaseOnly();

      // 2. Create ONLY the 8 Legacy Tables from database.sql / upgrade_database.sql
      //    - No 21 extended columns (no created_at/updated_at on work_groups/departments/categories,
      //      no fiscal_year/updated_at/delete_reason/lock_reason on procurements,
      //      no provider_id/position/license_no/approved_by/approved_at/updated_at on users,
      //      no created_by/created_at/updated_at on considerations, no created_by/updated_at on receivings)
      //    - Legacy nullable columns (IS_NULLABLE = YES)
      //    - No 4 supplemental tables (no document_sequences, no sessions, no app_settings, no backup_history)
      //    - No secondary or unique indexes
      await dbExecute(`
        CREATE TABLE work_groups (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(255),
          prefix VARCHAR(50)
        )
      `);
      await dbExecute(`
        CREATE TABLE departments (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(255),
          prefix VARCHAR(50),
          doc_prefix VARCHAR(100),
          po_prefix VARCHAR(50),
          work_group_id VARCHAR(50)
        )
      `);
      await dbExecute(`
        CREATE TABLE procurement_categories (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(255)
        )
      `);
      await dbExecute(`
        CREATE TABLE users (
          id VARCHAR(50) PRIMARY KEY,
          username VARCHAR(100),
          password VARCHAR(255),
          name VARCHAR(255),
          role VARCHAR(50),
          department_id VARCHAR(50),
          work_group_id VARCHAR(50),
          status VARCHAR(50),
          created_at BIGINT
        )
      `);
      await dbExecute(`
        CREATE TABLE procurements (
          id VARCHAR(50) PRIMARY KEY,
          request_id VARCHAR(100),
          request_date DATE,
          category VARCHAR(100),
          item_count INT,
          amount DECIMAL(15, 2) NULL,
          company VARCHAR(255),
          remarks TEXT,
          official_number VARCHAR(100) NULL,
          type VARCHAR(50),
          department_id VARCHAR(50),
          created_by VARCHAR(50),
          created_at BIGINT,
          is_deleted TINYINT(1) DEFAULT 0,
          is_locked TINYINT(1) DEFAULT 0
        )
      `);
      await dbExecute(`
        CREATE TABLE considerations (
          id VARCHAR(50) PRIMARY KEY,
          procurement_id VARCHAR(50) NULL,
          request_id VARCHAR(100),
          consideration_number VARCHAR(100),
          consideration_date DATE
        )
      `);
      await dbExecute(`
        CREATE TABLE receivings (
          id VARCHAR(50) PRIMARY KEY,
          procurement_id VARCHAR(50) NULL,
          request_id VARCHAR(100),
          delivery_note_no VARCHAR(100),
          receive_date DATE,
          created_at TIMESTAMP
        )
      `);
      await dbExecute(`
        CREATE TABLE audit_logs (
          id VARCHAR(50) PRIMARY KEY,
          timestamp BIGINT,
          user_id VARCHAR(50),
          user_name VARCHAR(255),
          action VARCHAR(50),
          record_id VARCHAR(50),
          request_id VARCHAR(100),
          details TEXT,
          changes LONGTEXT
        )
      `);

      // Seed existing legacy master & transaction records
      await dbExecute(
        `INSERT INTO work_groups (id, name, prefix) VALUES ('wg_1', 'กลุ่มงานบริหารทั่วไป', 'บท.')`
      );
      await dbExecute(
        `INSERT INTO departments (id, name, prefix, doc_prefix, po_prefix, work_group_id)
         VALUES ('dept_1', 'งานพัสดุ', 'พด', 'สพ ๐๐๓๓.๐๖/๑/๒/', 'พด.', 'wg_1')`
      );
      await dbExecute(
        `INSERT INTO procurement_categories (id, name) VALUES ('cat_1', 'วัสดุสำนักงาน')`
      );
      // Insert legacy users with plaintext passwords (as stored in legacy database.sql)
      await dbExecute(
        `INSERT INTO users (id, username, password, name, role, department_id, work_group_id, status, created_at)
         VALUES ('usr_legacy_admin', 'admin', 'Samchuk@2570', 'ผู้ดูแลระบบ Legacy', 'ADMIN', 'dept_1', 'wg_1', 'APPROVED', 1730000000000)`
      );
      await dbExecute(
        `INSERT INTO users (id, username, password, name, role, department_id, work_group_id, status, created_at)
         VALUES ('usr_legacy_officer', 'officer', 'Officer@2570', 'เจ้าหน้าที่พัสดุ Legacy', 'USER', 'dept_1', 'wg_1', 'APPROVED', 1730000000000)`
      );
      // Insert an existing legacy procurement record + consideration & receiving linked ONLY by request_id (procurement_id IS NULL)
      await dbExecute(
        `INSERT INTO procurements (id, request_id, request_date, category, item_count, amount, company, remarks, official_number, type, department_id, created_by, created_at, is_deleted, is_locked)
         VALUES ('proc_legacy_1', 'สพ ๐๐๓๓.๐๖/๑/๒/๑๐', '2026-11-01', 'วัสดุสำนักงาน', 2, 12500.50, 'บริษัท พัสดุเดิม จำกัด', 'ข้อมูลเดิมจากระบบ Legacy', 'บท. 5/2570', 'PURCHASE', 'dept_1', 'usr_legacy_officer', 1730419200000, 0, 0)`
      );
      await dbExecute(
        `INSERT INTO considerations (id, procurement_id, request_id, consideration_number, consideration_date)
         VALUES ('cons_legacy_1', NULL, 'สพ ๐๐๓๓.๐๖/๑/๒/๑๐', 'สพ ๐๐๓๓.๐๖/๑/๒/๑๑', '2026-11-02')`
      );
      await dbExecute(
        `INSERT INTO receivings (id, procurement_id, request_id, delivery_note_no, receive_date, created_at)
         VALUES ('recv_legacy_1', NULL, 'สพ ๐๐๓๓.๐๖/๑/๒/๑๐', 'สพ ๐๐๓๓.๐๖/๑/๒/๑๒', '2026-11-03', '2026-11-03 10:30:00')`
      );

      // 3. Validate Schema Compatibility on the 8-table Legacy Database
      const compatReport = await validateDatabaseCompatibility();
      expect(compatReport.compatible).toBe(true);
      expect(compatReport.criticalBlockers).toHaveLength(0);
      expect(compatReport.legacyCompatibleMode).toBe(true);
      expect(compatReport.warnings.length).toBeGreaterThan(0);

      // 4. Boot the Express Application against the 8-table Legacy Database
      const legacyApp = await createApp({ skipVite: true, attachFrontend: false });

      // 5. Verify Health Readiness endpoint reports ready in Legacy Compatible Mode
      const readyRes = await request(legacyApp).get('/api/Procurement/health/ready');
      expect(readyRes.status).toBe(200);
      expect(readyRes.body.status).toBe('READY');
      expect(readyRes.body.schemaCompatible).toBe(true);

      // 6. Verify Login, /auth/me, and RBAC work without the `sessions` table
      const loginAdmin = await request(legacyApp)
        .post('/api/Procurement/auth/login')
        .send({ username: 'admin', password: 'Samchuk@2570' });
      expect(loginAdmin.status).toBe(200);
      expect(loginAdmin.body.token).toBeTruthy();

      const loginOfficer = await request(legacyApp)
        .post('/api/Procurement/auth/login')
        .send({ username: 'officer', password: 'Officer@2570' });
      expect(loginOfficer.status).toBe(200);
      const legacyOfficerToken = loginOfficer.body.token;

      const meRes = await request(legacyApp)
        .get('/api/Procurement/auth/me')
        .set('Authorization', `Bearer ${legacyOfficerToken}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.user.username).toBe('officer');

      // 7. Verify reading existing Legacy records (including consideration & receiving where procurement_id IS NULL)
      const listRes = await request(legacyApp)
        .get('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${legacyOfficerToken}`);
      expect(listRes.status).toBe(200);
      const items = Array.isArray(listRes.body) ? listRes.body : listRes.body.items;
      expect(items).toHaveLength(1);
      expect(items[0].id).toBe('proc_legacy_1');
      expect(items[0].requestId).toBe('สพ ๐๐๓๓.๐๖/๑/๒/๑๐');
      expect(items[0].consideration?.considerationNumber).toBe('สพ ๐๐๓๓.๐๖/๑/๒/๑๑');
      expect(items[0].receiving?.deliveryNoteNo).toBe('สพ ๐๐๓๓.๐๖/๑/๒/๑๒');

      // 7b. Verify General Dashboard (/dashboard/summary) and Executive Dashboard (/dashboard/executive)
      //     return HTTP 200 on the 8-table Legacy Schema (without app_settings table) and allocatedBudget is null
      const legacyAdminToken = loginAdmin.body.token;
      const summaryLegacyRes = await request(legacyApp)
        .get('/api/Procurement/dashboard/summary?fiscalYear=2570')
        .set('Authorization', `Bearer ${legacyOfficerToken}`);
      expect(summaryLegacyRes.status).toBe(200);
      expect(summaryLegacyRes.body.fiscalYear).toBe(2570);
      expect(summaryLegacyRes.body.totals.allCount).toBe(1);
      expect(summaryLegacyRes.body.totals.knownAmountTotal).toBe('12500.50');

      const execLegacyAllRes = await request(legacyApp)
        .get('/api/Procurement/dashboard/executive?fiscalYear=2570&quarter=ALL')
        .set('Authorization', `Bearer ${legacyAdminToken}`);
      expect(execLegacyAllRes.status).toBe(200);
      expect(execLegacyAllRes.body.fiscalYear).toBe(2570);
      expect(execLegacyAllRes.body.quarter).toBe('ALL');
      expect(execLegacyAllRes.body.allocatedBudget).toBeNull();
      expect(execLegacyAllRes.body.kpis.totalRecords).toBe(1);
      expect(execLegacyAllRes.body.kpis.totalCommittedAmount).toBe('12500.50');
      expect(execLegacyAllRes.body.kpis.poAmount).toBe('12500.50');
      expect(execLegacyAllRes.body.quarterlyMatrix).toHaveLength(4);
      expect(execLegacyAllRes.body.quarterlyMatrix[0].quarter).toBe('Q1');
      expect(execLegacyAllRes.body.quarterlyMatrix[0].count).toBe(1);

      const execLegacyQ1Res = await request(legacyApp)
        .get('/api/Procurement/dashboard/executive?fiscalYear=2570&quarter=Q1')
        .set('Authorization', `Bearer ${legacyAdminToken}`);
      expect(execLegacyQ1Res.status).toBe(200);
      expect(execLegacyQ1Res.body.quarter).toBe('Q1');
      expect(execLegacyQ1Res.body.allocatedBudget).toBeNull();
      expect(execLegacyQ1Res.body.kpis.totalRecords).toBe(1);

      // 8. Verify creating PURCHASE (amount = null, then editing to >= 1), HIRING, and OTHER in 8-table Legacy Mode
      //    Existing max master sequence is 12 (from recv_legacy_1), existing max PO is 5 (from proc_legacy_1)
      const newPoDraft = await request(legacyApp)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${legacyOfficerToken}`)
        .send({
          requestDate: '2026-11-10',
          category: 'วัสดุสำนักงาน',
          itemCount: 1,
          amount: null,
          company: 'บริษัท ทดสอบสร้างใหม่บน Legacy DB จำกัด',
          remarks: 'รายการร่างยังไม่มีวงเงิน',
          type: 'PURCHASE',
          force: true,
        });
      expect(newPoDraft.status).toBe(201);
      expect(parseMasterSequenceNumber(newPoDraft.body.requestId)).toBe(13);
      expect(newPoDraft.body.officialNumber).toBeNull();

      // Edit amount from null -> 3500.00 -> must issue officialNumber บท. 6/2570
      const editLegacyPo = await request(legacyApp)
        .patch(`/api/Procurement/procurements/${newPoDraft.body.id}`)
        .set('Authorization', `Bearer ${legacyOfficerToken}`)
        .send({ amount: 3500.0 });
      expect(editLegacyPo.status).toBe(200);
      expect(editLegacyPo.body.officialNumber).toBe('บท. 6/2570');

      // Save Consideration & Receiving on the record in Legacy Mode
      const legacyCons = await request(legacyApp)
        .put(`/api/Procurement/procurements/${newPoDraft.body.id}/consideration`)
        .set('Authorization', `Bearer ${legacyOfficerToken}`)
        .send({ considerationDate: '2026-11-11' });
      expect(legacyCons.status).toBe(200);
      expect(parseMasterSequenceNumber(legacyCons.body.considerationNumber)).toBe(14);

      const legacyRecv = await request(legacyApp)
        .put(`/api/Procurement/procurements/${newPoDraft.body.id}/receiving`)
        .set('Authorization', `Bearer ${legacyOfficerToken}`)
        .send({ receiveDate: '2026-11-12' });
      expect(legacyRecv.status).toBe(200);
      expect(parseMasterSequenceNumber(legacyRecv.body.deliveryNoteNo)).toBe(15);

      // 9. Verify 25 Concurrent Requests in 8-table Legacy Mode (without document_sequences table) produce 0 duplicate numbers
      const legacyConcurrency = 25;
      const concurrentLegacyRes = await Promise.all(
        Array.from({ length: legacyConcurrency }, (_, i) =>
          request(legacyApp)
            .post('/api/Procurement/procurements')
            .set('Authorization', `Bearer ${legacyOfficerToken}`)
            .send({
              requestDate: '2026-11-15',
              category: 'วัสดุสำนักงาน',
              itemCount: 1,
              amount: 500 + i,
              company: `Legacy Concurrent Co #${i + 1}`,
              remarks: 'ทดสอบออกเลขพร้อมกันบน Legacy 8 ตาราง',
              type: 'PURCHASE',
              force: true,
            })
        )
      );
      const legacyReqIds = new Set<string>();
      const legacyOfficialNos = new Set<string>();
      for (const r of concurrentLegacyRes) {
        expect(r.status).toBe(201);
        legacyReqIds.add(r.body.requestId);
        legacyOfficialNos.add(r.body.officialNumber);
      }
      expect(legacyReqIds.size).toBe(legacyConcurrency);
      expect(legacyOfficialNos.size).toBe(legacyConcurrency);

      // 10. Verify Fail-Closed Validation STILL blocks when a core requirement is violated
      //     (e.g., if procurements.amount is erroneously defined as NOT NULL)
      await dbExecute(`DROP TABLE procurements`);
      await dbExecute(`
        CREATE TABLE procurements (
          id VARCHAR(50) PRIMARY KEY,
          request_id VARCHAR(100),
          request_date DATE,
          category VARCHAR(100),
          item_count INT,
          amount DECIMAL(15, 2) NOT NULL,
          company VARCHAR(255),
          remarks TEXT,
          official_number VARCHAR(100) NOT NULL,
          type VARCHAR(50),
          department_id VARCHAR(50),
          created_by VARCHAR(50),
          created_at BIGINT,
          is_deleted TINYINT(1) DEFAULT 0,
          is_locked TINYINT(1) DEFAULT 0
        )
      `);
      const brokenReport = await validateDatabaseCompatibility();
      expect(brokenReport.compatible).toBe(false);
      expect(brokenReport.criticalBlockers.length).toBeGreaterThanOrEqual(2);
      expect(brokenReport.criticalBlockers.join(' ')).toContain('procurements.amount');
      expect(brokenReport.criticalBlockers.join(' ')).toContain('procurements.official_number');
    } finally {
      if (prevAutoMigrate === undefined) delete process.env.AUTO_MIGRATE;
      else process.env.AUTO_MIGRATE = prevAutoMigrate;
      if (prevSkipSeed === undefined) delete process.env.SKIP_INITIAL_SEED;
      else process.env.SKIP_INITIAL_SEED = prevSkipSeed;
      if (prevSqlitePath === undefined) delete process.env.PROCUREMENT_SQLITE_PATH;
      else process.env.PROCUREMENT_SQLITE_PATH = prevSqlitePath;

      await resetTestDatabase(':memory:');
    }
  });
});

describe('Part 5: Built-in System Update & Background Service Suite (SAM-DEV V1.2 / FEATURE 03)', () => {
  it('enforces Admin-only authorization, Re-authentication, Approved Release Allowlist, Tamper rejection, Concurrency/Replay protection, Build Failure safety, Update Success, Health Check Rollback, and WinSW/Deployment Script contracts', async () => {
    const tmpStateDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'samchuk_system_update_state_')
    );
    const prevStateDir = process.env.PROCUREMENT_SYSTEM_STATE_DIR;
    const prevBuiltinEnabled = process.env.BUILTIN_SYSTEM_UPDATE_ENABLED;

    try {
      process.env.PROCUREMENT_SYSTEM_STATE_DIR = tmpStateDir;
      delete process.env.BUILTIN_SYSTEM_UPDATE_ENABLED; // Default OFF

      await resetTestDatabase(':memory:');
      const updateApp = await createApp({ skipVite: true });

      // 1. Login as ADMIN, USER (officer), and EXECUTIVE
      const adminLogin = await request(updateApp)
        .post('/api/Procurement/auth/login')
        .send({ username: 'admin', password: 'Samchuk@2570' });
      expect(adminLogin.status).toBe(200);
      const adminToken = adminLogin.body.token;

      const userLogin = await request(updateApp)
        .post('/api/Procurement/auth/login')
        .send({ username: 'officer', password: 'Officer@2570' });
      expect(userLogin.status).toBe(200);
      const userToken = userLogin.body.token;

      const execLogin = await request(updateApp)
        .post('/api/Procurement/auth/login')
        .send({ username: 'executive', password: 'Executive@2570' });
      expect(execLogin.status).toBe(200);
      const execToken = execLogin.body.token;

      // 2. Non-Admin (USER & EXECUTIVE) MUST be denied on all /system/* endpoints (HTTP 403)
      for (const nonAdminToken of [userToken, execToken]) {
        const sRes = await request(updateApp)
          .get('/api/Procurement/system/status')
          .set('Authorization', `Bearer ${nonAdminToken}`);
        expect(sRes.status).toBe(403);

        const cRes = await request(updateApp)
          .post('/api/Procurement/system/check-update')
          .set('Authorization', `Bearer ${nonAdminToken}`);
        expect(cRes.status).toBe(403);

        const uRes = await request(updateApp)
          .post('/api/Procurement/system/update')
          .set('Authorization', `Bearer ${nonAdminToken}`)
          .send({
            releaseId: 'v2.1.0',
            operation: 'UPDATE',
            requestId: 'req_nonadmin_001',
            adminPassword: 'Officer@2570',
            confirmDowntime: true,
          });
        expect(uRes.status).toBe(403);

        const rRes = await request(updateApp)
          .post('/api/Procurement/system/rollback')
          .set('Authorization', `Bearer ${nonAdminToken}`)
          .send({
            releaseId: 'v2.0.0',
            operation: 'ROLLBACK',
            requestId: 'req_nonadmin_002',
            adminPassword: 'Officer@2570',
            confirmDowntime: true,
          });
        expect(rRes.status).toBe(403);
      }

      // 3. Admin can access System Status (Real runtime values, no mock data)
      const adminStatusRes = await request(updateApp)
        .get('/api/Procurement/system/status')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminStatusRes.status).toBe(200);
      expect(adminStatusRes.body.currentVersion).toBeTruthy();
      expect(adminStatusRes.body.nodeVersion).toBe(process.version);
      expect(adminStatusRes.body.appStatus).toBe('ONLINE');
      expect(adminStatusRes.body.database.connected).toBe(true);
      expect(adminStatusRes.body.windowsService.serviceName).toBe(
        'ProcurementStandalone'
      );
      expect(adminStatusRes.body.windowsService.runtimeConfigured).toBe(
        'D:\\WebApps\\Procurement\\Runtime\\node-v22.23.5-win-x64\\node.exe'
      );
      expect(adminStatusRes.body.builtinUpdateEnabled).toBe(false);

      // 4. Write OS-Admin Approved Release Allowlist to external state directory
      const approvedCommit = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4';
      const approvedChecksum =
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
      const rollbackCommit = '08a73f8000000000000000000000000000000000';
      const rollbackChecksum =
        '1111111111111111111111111111111111111111111111111111111111111111';

      fs.writeFileSync(
        path.join(tmpStateDir, 'approved-releases.json'),
        JSON.stringify(
          {
            approvedReleases: [
              {
                releaseId: 'v2.1.0',
                version: '2.1.0',
                commitSha: approvedCommit,
                checksumSha256: approvedChecksum,
                approvedAt: '2026-11-29T00:00:00.000Z',
                approvedBy: 'OS Administrator (Samchuk IT)',
                releaseNotes:
                  'FEATURE 03: Built-in System Update & Background Service (SAM-DEV V1.2)',
                isRollbackTarget: false,
              },
              {
                releaseId: 'v2.0.0-stable',
                version: '2.0.0',
                commitSha: rollbackCommit,
                checksumSha256: rollbackChecksum,
                approvedAt: '2026-11-28T00:00:00.000Z',
                approvedBy: 'OS Administrator (Samchuk IT)',
                releaseNotes: 'Known-good stable baseline V2.0.0',
                isRollbackTarget: true,
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      // 5. Check Update from GitHub: Case A — Unapproved Release on GitHub -> UNAPPROVED (canUpdate = false)
      setCustomGitHubReleaseFetcher(async () => ({
        releaseId: 'v2.2.0-unapproved',
        version: '2.2.0',
        commitSha: '9999999999999999999999999999999999999999',
        checksumSha256: approvedChecksum,
        publishedAt: '2026-11-29T01:00:00.000Z',
        releaseNotes: 'Experimental commit not yet approved by OS Admin',
        sourceUrl:
          'https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone/releases/tag/v2.2.0',
      }));

      const checkUnapproved = await request(updateApp)
        .post('/api/Procurement/system/check-update')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(checkUnapproved.status).toBe(200);
      expect(checkUnapproved.body.approvalState).toBe('UNAPPROVED');
      expect(checkUnapproved.body.canUpdate).toBe(false);

      // 6. Check Update from GitHub: Case B — Tampered Checksum/Commit -> TAMPERED (canUpdate = false)
      setCustomGitHubReleaseFetcher(async () => ({
        releaseId: 'v2.1.0',
        version: '2.1.0',
        commitSha: approvedCommit,
        checksumSha256:
          'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', // Tampered hash!
        publishedAt: '2026-11-29T02:00:00.000Z',
        releaseNotes: 'Tampered release package',
        sourceUrl:
          'https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone/releases/tag/v2.1.0',
      }));

      const checkTampered = await request(updateApp)
        .post('/api/Procurement/system/check-update')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(checkTampered.status).toBe(200);
      expect(checkTampered.body.approvalState).toBe('TAMPERED');
      expect(checkTampered.body.canUpdate).toBe(false);

      // 7. Check Update from GitHub: Case C — Valid Approved Release -> APPROVED (canUpdate = true)
      setCustomGitHubReleaseFetcher(async () => ({
        releaseId: 'v2.1.0',
        version: '2.1.0',
        commitSha: approvedCommit,
        checksumSha256: approvedChecksum,
        publishedAt: '2026-11-29T03:00:00.000Z',
        releaseNotes:
          'FEATURE 03: Built-in System Update & Background Service (SAM-DEV V1.2)',
        sourceUrl:
          'https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone/releases/tag/v2.1.0',
      }));

      const checkApproved = await request(updateApp)
        .post('/api/Procurement/system/check-update')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(checkApproved.status).toBe(200);
      expect(checkApproved.body.approvalState).toBe('APPROVED');
      expect(checkApproved.body.canUpdate).toBe(true);

      // 8. Built-in Update is disabled by default -> returns 403 BUILTIN_UPDATE_DISABLED
      const disabledAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_default_off_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(disabledAttempt.status).toBe(403);
      expect(disabledAttempt.body.code).toBe('BUILTIN_UPDATE_DISABLED');

      // Enable Built-in Update for the remaining verification cases
      process.env.BUILTIN_SYSTEM_UPDATE_ENABLED = 'true';

      // 9. Reject arbitrary PowerShell command injection / extra fields / path traversal (HTTP 400)
      const injectionAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_inject_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
          command: 'powershell.exe -Command "Remove-Item C:\\*"',
        });
      expect(injectionAttempt.status).toBe(400);
      expect(injectionAttempt.body.code).toBe('INVALID_UPDATE_PAYLOAD');

      const traversalAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: '../../etc/passwd',
          operation: 'UPDATE',
          requestId: 'req_traversal_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(traversalAttempt.status).toBe(400);
      expect(traversalAttempt.body.code).toBe('INVALID_UPDATE_PAYLOAD');

      // 10. Reject wrong Admin Re-authentication password (HTTP 401) & CSRF Origin mismatch (HTTP 403)
      const wrongPassAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_wrongpass_01',
          adminPassword: 'WrongPassword123!',
          confirmDowntime: true,
        });
      expect(wrongPassAttempt.status).toBe(401);
      expect(wrongPassAttempt.body.code).toBe('REAUTH_FAILED');

      const csrfMismatchAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Host', '10.2.0.23:4102')
        .set('Origin', 'https://evil-attacker.example.com')
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_csrf_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(csrfMismatchAttempt.status).toBe(403);
      expect(csrfMismatchAttempt.body.code).toBe('CSRF_ORIGIN_MISMATCH');

      // 11. Reject Unapproved Release ID even with valid Admin credentials (HTTP 403)
      const unapprovedUpdateAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.2.0-unapproved',
          operation: 'UPDATE',
          requestId: 'req_unapproved_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(unapprovedUpdateAttempt.status).toBe(403);
      expect(unapprovedUpdateAttempt.body.code).toBe('RELEASE_NOT_APPROVED');

      // 12. Reject Tampered Release when GitHub checksum does not match allowlist (HTTP 400)
      setCustomGitHubReleaseFetcher(async () => ({
        releaseId: 'v2.1.0',
        version: '2.1.0',
        commitSha:
          'bad0000000000000000000000000000000000000', // Tampered commit on GitHub
        checksumSha256: approvedChecksum,
        publishedAt: '2026-11-29T03:00:00.000Z',
        releaseNotes: 'Tampered commit',
        sourceUrl: 'https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone',
      }));

      const tamperedUpdateAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_tampered_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(tamperedUpdateAttempt.status).toBe(400);
      expect(tamperedUpdateAttempt.body.code).toBe('RELEASE_INTEGRITY_FAILED');

      // Restore valid GitHub fetcher
      setCustomGitHubReleaseFetcher(async () => ({
        releaseId: 'v2.1.0',
        version: '2.1.0',
        commitSha: approvedCommit,
        checksumSha256: approvedChecksum,
        publishedAt: '2026-11-29T03:00:00.000Z',
        releaseNotes:
          'FEATURE 03: Built-in System Update & Background Service (SAM-DEV V1.2)',
        sourceUrl:
          'https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone/releases/tag/v2.1.0',
      }));

      // 13. Simulate Build Failure in Staging -> Live Database and existing application remain intact
      const countBeforeBuildFail = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM procurements`
      );

      setCustomIndependentUpdaterExecutor(async (req, rel) => {
        writeUpdateJobStatus({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          targetVersion: rel.version,
          targetCommit: rel.commitSha,
          previousVersion: '2.0.0',
          previousCommit: rollbackCommit,
          stage: 'FAILED',
          stageLabel: UPDATE_STAGE_THAI_LABELS.FAILED,
          startedAt: req.requestedAt,
          updatedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          healthVerified: false,
          rollbackPerformed: false,
          errorMessage:
            'Staging Build Failed (npm run build exited with code 1). Live service and database untouched.',
          requestedBy: req.requestedBy,
        });
        appendUpdateHistory({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          fromVersion: '2.0.0',
          fromCommit: rollbackCommit,
          toVersion: rel.version,
          toCommit: rel.commitSha,
          status: 'FAILED',
          stageLabel: UPDATE_STAGE_THAI_LABELS.FAILED,
          healthVerified: false,
          rollbackPerformed: false,
          requestedBy: req.requestedBy,
          startedAt: req.requestedAt,
          completedAt: new Date().toISOString(),
          details: 'Staging Build Failed — ระบบเดิมและฐานข้อมูลไม่ได้รับผลกระทบ',
        });
        const lockPath = path.join(tmpStateDir, 'update-queue', 'update-lock.json');
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      });

      const buildFailRes = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_build_fail_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(buildFailRes.status).toBe(200);
      expect(buildFailRes.body.jobStatus.stage).toBe('FAILED');
      expect(buildFailRes.body.jobStatus.stageLabel).toBe('อัปเดตไม่สำเร็จ');

      const countAfterBuildFail = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM procurements`
      );
      expect(countAfterBuildFail[0].cnt).toBe(countBeforeBuildFail[0].cnt);

      // 14. Replay Protection: Re-sending the same requestId ('req_build_fail_01') MUST be rejected (HTTP 409)
      const replayAttempt = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_build_fail_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(replayAttempt.status).toBe(409);
      expect(replayAttempt.body.code).toBe('DUPLICATE_REQUEST_ID');

      // 15. Concurrent Update Protection: While a job is in BUILDING stage, a second update request MUST return HTTP 409
      setCustomIndependentUpdaterExecutor(async (req, rel) => {
        // Leave job in BUILDING stage to test concurrent rejection
        writeUpdateJobStatus({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          targetVersion: rel.version,
          targetCommit: rel.commitSha,
          previousVersion: '2.0.0',
          previousCommit: rollbackCommit,
          stage: 'BUILDING',
          stageLabel: UPDATE_STAGE_THAI_LABELS.BUILDING,
          startedAt: req.requestedAt,
          updatedAt: new Date().toISOString(),
          completedAt: null,
          healthVerified: false,
          rollbackPerformed: false,
          errorMessage: null,
          requestedBy: req.requestedBy,
        });
      });

      const firstConcurrent = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_in_progress_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(firstConcurrent.status).toBe(200);
      expect(firstConcurrent.body.jobStatus.stage).toBe('BUILDING');

      const secondConcurrent = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_in_progress_02',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(secondConcurrent.status).toBe(409);
      expect(secondConcurrent.body.code).toBe('UPDATE_ALREADY_IN_PROGRESS');

      // Clear lock and complete the job to test Update Success & Health Check Rollback
      const lockPath = path.join(tmpStateDir, 'update-queue', 'update-lock.json');
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      writeUpdateJobStatus({
        ...firstConcurrent.body.jobStatus,
        stage: 'IDLE',
        stageLabel: UPDATE_STAGE_THAI_LABELS.IDLE,
      });

      // 16. Simulate Full Update Success (All stages -> Health Check Verified -> COMPLETED)
      setCustomIndependentUpdaterExecutor(async (req, rel) => {
        writeUpdateJobStatus({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          targetVersion: rel.version,
          targetCommit: rel.commitSha,
          previousVersion: '2.0.0',
          previousCommit: rollbackCommit,
          stage: 'COMPLETED',
          stageLabel: UPDATE_STAGE_THAI_LABELS.COMPLETED,
          startedAt: req.requestedAt,
          updatedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          healthVerified: true,
          rollbackPerformed: false,
          errorMessage: null,
          requestedBy: req.requestedBy,
        });
        appendUpdateHistory({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          fromVersion: '2.0.0',
          fromCommit: rollbackCommit,
          toVersion: rel.version,
          toCommit: rel.commitSha,
          status: 'COMPLETED',
          stageLabel: UPDATE_STAGE_THAI_LABELS.COMPLETED,
          healthVerified: true,
          rollbackPerformed: false,
          requestedBy: req.requestedBy,
          startedAt: req.requestedAt,
          completedAt: new Date().toISOString(),
          details: 'อัปเดตสำเร็จและผ่านการตรวจสอบ HTTPS, Health Check และ Version',
        });
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      });

      const successUpdateRes = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_update_success_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(successUpdateRes.status).toBe(200);
      expect(successUpdateRes.body.jobStatus.stage).toBe('COMPLETED');
      expect(successUpdateRes.body.jobStatus.stageLabel).toBe('อัปเดตสำเร็จ');
      expect(successUpdateRes.body.jobStatus.healthVerified).toBe(true);

      // 17a. Strict Rollback Target Policy: Reject rollback to release with isRollbackTarget: false (HTTP 403)
      const disallowedRollbackRes = await request(updateApp)
        .post('/api/Procurement/system/rollback')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'ROLLBACK',
          requestId: 'req_rollback_disallowed_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(disallowedRollbackRes.status).toBe(403);
      expect(disallowedRollbackRes.body.code).toBe('ROLLBACK_TARGET_NOT_ALLOWED');

      // 17b. Simulate Health Check Failure -> Automatic Application Rollback (ROLLED_BACK) without touching Database
      setCustomIndependentUpdaterExecutor(async (req, rel) => {
        writeUpdateJobStatus({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          targetVersion: rel.version,
          targetCommit: rel.commitSha,
          previousVersion: '2.0.0',
          previousCommit: rollbackCommit,
          stage: 'ROLLED_BACK',
          stageLabel: UPDATE_STAGE_THAI_LABELS.ROLLED_BACK,
          startedAt: req.requestedAt,
          updatedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          healthVerified: true,
          rollbackPerformed: true,
          errorMessage:
            'Health Check ไม่ผ่านหลังอัปเดต ระบบจึง Rollback แอปพลิเคชันกลับไปยังเวอร์ชัน 2.0.0 อัตโนมัติ',
          requestedBy: req.requestedBy,
        });
        appendUpdateHistory({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          fromVersion: '2.1.0',
          fromCommit: approvedCommit,
          toVersion: '2.0.0',
          toCommit: rollbackCommit,
          status: 'ROLLED_BACK',
          stageLabel: UPDATE_STAGE_THAI_LABELS.ROLLED_BACK,
          healthVerified: true,
          rollbackPerformed: true,
          requestedBy: req.requestedBy,
          startedAt: req.requestedAt,
          completedAt: new Date().toISOString(),
          details: 'Rollback แอปพลิเคชันสำเร็จหลัง Health Check ไม่ผ่าน โดยไม่ย้อนกลับฐานข้อมูล',
        });
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      });

      const rollbackRes = await request(updateApp)
        .post('/api/Procurement/system/rollback')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.0.0-stable',
          operation: 'ROLLBACK',
          requestId: 'req_rollback_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(rollbackRes.status).toBe(200);
      expect(rollbackRes.body.jobStatus.stage).toBe('ROLLED_BACK');
      expect(rollbackRes.body.jobStatus.stageLabel).toBe('Rollback สำเร็จ');
      expect(rollbackRes.body.jobStatus.rollbackPerformed).toBe(true);

      // 17c. Verify OS-level exclusive atomic lock ('wx' / EEXIST) blocks parallel enqueue race
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ requestId: 'req_external_lock', lockedAt: Date.now() }),
        'utf8'
      );
      const atomicLockRaceRes = await request(updateApp)
        .post('/api/Procurement/system/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          releaseId: 'v2.1.0',
          operation: 'UPDATE',
          requestId: 'req_race_attempt_01',
          adminPassword: 'Samchuk@2570',
          confirmDowntime: true,
        });
      expect(atomicLockRaceRes.status).toBe(409);
      expect(atomicLockRaceRes.body.code).toBe('UPDATE_ALREADY_IN_PROGRESS');
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);

      // 18. Verify Update History & System Logs endpoints
      const historyRes = await request(updateApp)
        .get('/api/Procurement/system/history')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(historyRes.status).toBe(200);
      expect(historyRes.body.history.length).toBeGreaterThanOrEqual(3);

      const logsRes = await request(updateApp)
        .get('/api/Procurement/system/logs')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(logsRes.status).toBe(200);
      expect(Array.isArray(logsRes.body.applicationLogs)).toBe(true);
      expect(Array.isArray(logsRes.body.securityLogs)).toBe(true);

      // 19. Verify Standard SAM-DEV V1.2 Entry-Point Scripts, Targeted Updater Hardening & Pinned WinSW Runtime
      const standardScripts = [
        'Install.ps1',
        'Update.ps1',
        'Backup.ps1',
        'Restore.ps1',
        'Uninstall.ps1',
        'scripts/invoke-independent-updater.ps1',
        'scripts/register-updater-task.ps1',
        'scripts/stage-release.ps1',
      ];
      for (const scriptRel of standardScripts) {
        const fullScriptPath = path.resolve(process.cwd(), scriptRel);
        expect(fs.existsSync(fullScriptPath)).toBe(true);
        const scriptText = fs.readFileSync(fullScriptPath, 'utf8');
        expect(scriptText).toContain('$LASTEXITCODE');
        expect(scriptText).not.toMatch(/DROP\s+DATABASE/i);
        expect(scriptText).not.toMatch(/git\s+reset\s+--hard/i);
      }

      const updaterPs1 = fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/invoke-independent-updater.ps1'),
        'utf8'
      );
      expect(updaterPs1).toContain('Get-FileHash');
      expect(updaterPs1).toContain('FileMode]::CreateNew');
      expect(updaterPs1).toContain('Replay detected');
      expect(updaterPs1).toContain('isRollbackTarget');
      expect(updaterPs1).toContain('Verify-LiveHealthAndCommit');
      expect(updaterPs1).toContain('/api/Procurement/health/ready');
      expect(updaterPs1).toContain('/api/Procurement/health/version');
      expect(updaterPs1).toContain('-ActivateStagedOnly');
      expect(updaterPs1).toContain('-TargetCommit');
      expect(updaterPs1).not.toMatch(/Start-Sleep\s+-Seconds\s+1/);
      expect(updaterPs1).not.toMatch(/&\s+npm\b/);

      const registerTaskPs1 = fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/register-updater-task.ps1'),
        'utf8'
      );
      expect(registerTaskPs1).toContain('$InstallRoot\\Updater');
      expect(registerTaskPs1).toContain('ProcurementStandaloneBuilder');
      expect(registerTaskPs1).toContain('icacls.exe');
      expect(registerTaskPs1).toContain('/Query /TN $TaskName /XML');

      const stageReleasePs1 = fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/stage-release.ps1'),
        'utf8'
      );
      expect(stageReleasePs1).toContain('IsSystem');
      expect(stageReleasePs1).toContain('npm ci --ignore-scripts');
      expect(stageReleasePs1).toContain('release_manifest.sha256');
      expect(stageReleasePs1).toContain('Update-RealStageStatus');

      const deployPs1Text = fs.readFileSync(
        path.resolve(process.cwd(), 'deployment/Deploy_Procurement.ps1'),
        'utf8'
      );
      expect(deployPs1Text).toContain('$ActivateStagedOnly');
      expect(deployPs1Text).toContain('$StagedReleaseDir');
      expect(deployPs1Text).toContain('Write-DeployStatusStage');
      expect(deployPs1Text).toContain('npm ci --ignore-scripts');
      expect(deployPs1Text).not.toMatch(/Copy-Item[^\n]*\$appDir\\\.env/);

      const installServicePs1Text = fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/install-windows-service.ps1'),
        'utf8'
      );
      expect(installServicePs1Text).toContain('PROCUREMENT_ENV_FILE');
      expect(installServicePs1Text).not.toMatch(/Copy-Item[^\n]*\$envPath/);

      const restorePs1Text = fs.readFileSync(
        path.resolve(process.cwd(), 'Restore.ps1'),
        'utf8'
      );
      expect(restorePs1Text).toContain('PROCUREMENT_ENV_FILE');
      expect(restorePs1Text).not.toMatch(/Copy-Item[^\n]*\$appDir\\\.env/);

      const winSwXml = fs.readFileSync(
        path.resolve(process.cwd(), 'service', 'ProcurementStandalone.xml'),
        'utf8'
      );
      expect(winSwXml).toContain(
        '<executable>D:\\WebApps\\Procurement\\Runtime\\node-v22.23.5-win-x64\\node.exe</executable>'
      );
      expect(winSwXml).toContain(
        '<env name="PROCUREMENT_ENV_FILE" value="D:\\WebApps\\Procurement\\Config\\.env.production" />'
      );
    } finally {
      setCustomGitHubReleaseFetcher(null);
      setCustomIndependentUpdaterExecutor(null);
      if (prevStateDir === undefined) {
        delete process.env.PROCUREMENT_SYSTEM_STATE_DIR;
      } else {
        process.env.PROCUREMENT_SYSTEM_STATE_DIR = prevStateDir;
      }
      if (prevBuiltinEnabled === undefined) {
        delete process.env.BUILTIN_SYSTEM_UPDATE_ENABLED;
      } else {
        process.env.BUILTIN_SYSTEM_UPDATE_ENABLED = prevBuiltinEnabled;
      }
      fs.rmSync(tmpStateDir, { recursive: true, force: true });
    }
  });
});

describe('Part 6: Thai Character Encoding & MariaDB init_connect tis620 Override Protection (BUG FIX 04)', () => {
  it('enforces SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci and verifies session variables on every newly created, concurrent, and recreated pool connection before any query, prepared statement, or transaction executes', async () => {
    const dbSource = fs.readFileSync(
      path.resolve(process.cwd(), 'backend/db.ts'),
      'utf8'
    );
    // 1. Retain mysql2 charset: 'utf8mb4' alongside explicit session initialization
    expect(dbSource).toContain("charset: 'utf8mb4'");
    expect(dbSource).toContain(
      "export const MYSQL_SESSION_INIT_SQL = 'SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci'"
    );

    // 2. Simulate a MariaDB 10.11 Pool where global init_connect = 'SET NAMES tis620'
    //    overrides every newly created or reset connection to tis620 / tis620_thai_ci
    const EventEmitter = (await import('events')).EventEmitter;
    let nextConnId = 0;

    class SimulatedMariaDbConnection extends EventEmitter {
      public readonly id: number;
      public charsetClient = 'tis620';
      public charsetConnection = 'tis620';
      public charsetResults = 'tis620';
      public collationConnection = 'tis620_thai_ci';
      public commandLog: string[] = [];
      public destroyed = false;
      public releasedCount = 0;
      public inTx = false;
      public refuseUtf8mb4 = false;
      public failInitWithError = false;
      public readonly connection: SimulatedMariaDbConnection;

      constructor() {
        super();
        nextConnId += 1;
        this.id = nextConnId;
        this.connection = this;
      }

      async query(sql: string, params?: any[]): Promise<[any, any]> {
        const cleanSql = String(sql).trim();
        this.commandLog.push(`query:${cleanSql}`);

        if (cleanSql.toUpperCase() === MYSQL_SESSION_INIT_SQL.toUpperCase()) {
          if (this.failInitWithError) {
            throw new Error('Simulated session initialization error');
          }
          if (!this.refuseUtf8mb4) {
            this.charsetClient = 'utf8mb4';
            this.charsetConnection = 'utf8mb4';
            this.charsetResults = 'utf8mb4';
            this.collationConnection = 'utf8mb4_unicode_ci';
          }
          return [{ affectedRows: 0 }, []];
        }

        if (cleanSql.includes('@@character_set_client')) {
          return [
            [
              {
                character_set_client: this.charsetClient,
                character_set_connection: this.charsetConnection,
                character_set_results: this.charsetResults,
                collation_connection: this.collationConnection,
              },
            ],
            [],
          ];
        }

        // Assert initialization completed BEFORE any app SELECT/INSERT/UPDATE ran
        if (
          this.charsetClient !== 'utf8mb4' ||
          this.charsetConnection !== 'utf8mb4' ||
          this.charsetResults !== 'utf8mb4' ||
          this.collationConnection !== 'utf8mb4_unicode_ci'
        ) {
          throw new Error(
            `MOJIBAKE_BUG: query executed while session was ${this.charsetClient}/${this.collationConnection}`
          );
        }

        return [[{ echo: params?.[0] ?? 'ok', connId: this.id }], []];
      }

      async execute(sql: string, params?: any[]): Promise<[any, any]> {
        const cleanSql = String(sql).trim();
        this.commandLog.push(`execute:${cleanSql}`);
        if (
          this.charsetClient !== 'utf8mb4' ||
          this.charsetConnection !== 'utf8mb4' ||
          this.charsetResults !== 'utf8mb4' ||
          this.collationConnection !== 'utf8mb4_unicode_ci'
        ) {
          throw new Error(
            `MOJIBAKE_BUG: prepared statement executed while session was ${this.charsetClient}/${this.collationConnection}`
          );
        }
        return [{ affectedRows: 1, echo: params?.[0] ?? null }, []];
      }

      async beginTransaction() {
        this.commandLog.push('beginTransaction');
        this.inTx = true;
      }

      async commit() {
        this.commandLog.push('commit');
        this.inTx = false;
      }

      async rollback() {
        this.commandLog.push('rollback');
        this.inTx = false;
      }

      reset() {
        this.charsetClient = 'tis620';
        this.charsetConnection = 'tis620';
        this.charsetResults = 'tis620';
        this.collationConnection = 'tis620_thai_ci';
      }

      destroy() {
        this.destroyed = true;
        this.emit('close');
      }

      release() {
        this.releasedCount += 1;
        if (!this.destroyed) {
          poolReleaseHandler(this);
        }
      }
    }

    const freeConns: SimulatedMariaDbConnection[] = [];
    const allCreatedConns: SimulatedMariaDbConnection[] = [];
    let forceNewMode = true;
    const poolReleaseHandler = (c: SimulatedMariaDbConnection) => {
      freeConns.push(c);
    };

    const rawFakePool: any = {
      async getConnection() {
        if (!forceNewMode && freeConns.length > 0) {
          const reused = freeConns.shift()!;
          if (!reused.destroyed) return reused;
        }
        const created = new SimulatedMariaDbConnection();
        allCreatedConns.push(created);
        return created;
      },
      async end() {
        freeConns.length = 0;
      },
    };

    const wrappedPool = wrapMysqlPoolWithUtf8mb4(rawFakePool);

    // Verify 5 distinct concurrent pool connections (not only the first!) initialize utf8mb4 BEFORE app queries
    await Promise.all([
      wrappedPool.query('SELECT ? AS text_val', ['โรงพยาบาลสามชุก']),
      wrappedPool.execute('INSERT INTO procurements (id, remarks) VALUES (?, ?)', ['p1', 'เวชภัณฑ์ปลอดเชื้อ']),
      wrappedPool.execute('UPDATE procurements SET company = ? WHERE id = ?', ['บริษัท ไทยจำกัด', 'p1']),
      wrappedPool.query('SELECT 1'),
      (async () => {
        const txConn: any = await wrappedPool.getConnection();
        try {
          await txConn.beginTransaction();
          await txConn.execute('INSERT INTO audit_logs (id, details) VALUES (?, ?)', ['a1', 'บันทึกภาษาไทย']);
          await txConn.commit();
        } finally {
          txConn.release();
        }
      })(),
    ]);

    expect(allCreatedConns.length).toBe(5);
    for (const c of allCreatedConns) {
      expect(c.charsetClient).toBe(MYSQL_REQUIRED_CHARSET);
      expect(c.charsetConnection).toBe(MYSQL_REQUIRED_CHARSET);
      expect(c.charsetResults).toBe(MYSQL_REQUIRED_CHARSET);
      expect(c.collationConnection).toBe(MYSQL_REQUIRED_COLLATION);
      expect(c.commandLog[0]).toBe(`query:${MYSQL_SESSION_INIT_SQL}`);
      expect(c.commandLog[1]).toContain('@@character_set_client');
      expect(c.releasedCount).toBe(1);
    }

    // Verify connection recreation & reset() re-initialization across all idle connections
    forceNewMode = false;
    for (const c of allCreatedConns) {
      c.reset(); // Simulates server/pool resetting every connection back to tis620 init_connect
      expect(c.charsetClient).toBe('tis620');
    }

    const firstConn = allCreatedConns[0];
    // Re-acquiring from pool must re-run SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci before executing query
    await wrappedPool.query('SELECT ? AS after_reset', ['สพ ๐๐๓๓.๐๖/๑๔/๑']);
    expect(firstConn.charsetClient).toBe('utf8mb4');
    expect(firstConn.collationConnection).toBe('utf8mb4_unicode_ci');

    // Simulate connection drop ('end' event) -> new connection created and initialized
    firstConn.emit('end');
    firstConn.destroyed = true;
    const beforeDropCount = allCreatedConns.length;
    forceNewMode = true;
    await wrappedPool.query('SELECT ? AS recreated', ['จัดซื้อวัสดุการแพทย์']);
    expect(allCreatedConns.length).toBe(beforeDropCount + 1);
    const recreatedConn = allCreatedConns[allCreatedConns.length - 1];
    expect(recreatedConn.commandLog[0]).toBe(`query:${MYSQL_SESSION_INIT_SQL}`);
    expect(recreatedConn.charsetClient).toBe('utf8mb4');

    // Verify Fail-Safe behavior when session remains tis620 or initialization throws
    const badTis620Conn = new SimulatedMariaDbConnection();
    badTis620Conn.refuseUtf8mb4 = true;
    await expect(initializeMysqlConnectionSession(badTis620Conn)).rejects.toThrow(
      /session charset verification failed/i
    );
    expect(badTis620Conn.destroyed).toBe(true);

    const errInitConn = new SimulatedMariaDbConnection();
    errInitConn.failInitWithError = true;
    await expect(initializeMysqlConnectionSession(errInitConn)).rejects.toThrow(
      /Simulated session initialization error/i
    );
    expect(errInitConn.destroyed).toBe(true);
  });

  it('preserves exact Unicode & UTF-8 byte equality for Thai text across SELECT, INSERT, UPDATE, PO/HO records, and transactions without altering existing records', async () => {
    await resetTestDatabase(':memory:');
    const thaiApp = await createApp({ skipVite: true });

    const officerLogin = await request(thaiApp)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(officerLogin.status).toBe(200);
    const token = officerLogin.body.token;

    // If running against live MariaDB/MySQL, directly verify session variables and concurrent pool connections
    if (getActiveDbEngine() === 'mysql') {
      const sessChecks = await Promise.all(
        Array.from({ length: 6 }, () =>
          dbQuery<{
            cs_client: string;
            cs_connection: string;
            cs_results: string;
            collation_conn: string;
          }>(
            `SELECT @@character_set_client AS cs_client,
                    @@character_set_connection AS cs_connection,
                    @@character_set_results AS cs_results,
                    @@collation_connection AS collation_conn`
          )
        )
      );
      for (const rows of sessChecks) {
        expect(rows[0].cs_client.toLowerCase()).toBe('utf8mb4');
        expect(rows[0].cs_connection.toLowerCase()).toBe('utf8mb4');
        expect(rows[0].cs_results.toLowerCase()).toBe('utf8mb4');
        expect(rows[0].collation_conn.toLowerCase()).toBe('utf8mb4_unicode_ci');
      }
    }

    // Verify seeded existing Thai record remains intact with exact UTF-8 bytes
    const existingSeedRows = await dbQuery<{ company: string; remarks: string }>(
      `SELECT company, remarks FROM procurements WHERE id = ?`,
      ['proc_seed_1']
    );
    expect(existingSeedRows).toHaveLength(1);
    const expectedExistingCompany = 'หจก. สุพรรณบุรี สเตชั่นเนอรี่ แอนด์ ซัพพลาย';
    expect(existingSeedRows[0].company).toBe(expectedExistingCompany);
    expect(
      Buffer.from(existingSeedRows[0].company, 'utf8').equals(
        Buffer.from(expectedExistingCompany, 'utf8')
      )
    ).toBe(true);

    // Complex Thai Unicode strings (vowels above/below, tone marks, Thai numerals, parentheses)
    const poCompany = 'บริษัท โรงพยาบาลสามชุก เวชภัณฑ์ จำกัด (มหาชน) — สาขาที่ ๑';
    const poRemarks = 'จัดซื้อชุดน้ำยาตรวจวิเคราะห์ทางห้องปฏิบัติการ (กุมภาพันธ์ ๒๕๗๐) น้ำเกลือ 0.9%';
    const hoCompany = 'หจก. สุพรรณบุรี วิศวกรรมบริการ และซ่อมบำรุงเครื่องมือแพทย์';
    const hoRemarks = 'จ้างเหมาบำรุงรักษาเครื่องเอกซเรย์และระบบปรับอากาศปลอดเชื้อ (HO)';

    // INSERT PO & HO via HTTP API (uses withTransaction + INSERT + SELECT)
    const createPoRes = await request(thaiApp)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${token}`)
      .send({
        requestDate: '2026-11-20',
        category: 'วัสดุการแพทย์',
        itemCount: 5,
        amount: 18500.75,
        company: poCompany,
        remarks: poRemarks,
        type: 'PURCHASE',
        force: true,
      });
    expect(createPoRes.status).toBe(201);
    expect(createPoRes.body.officialNumber).toMatch(/^พด\.\s+\d+\/2570$/);

    const getPoRes = await request(thaiApp)
      .get(`/api/Procurement/procurements/${createPoRes.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(getPoRes.status).toBe(200);
    expect(getPoRes.body.record.company).toBe(poCompany);
    expect(getPoRes.body.record.remarks).toBe(poRemarks);
    expect(
      Buffer.from(getPoRes.body.record.company, 'utf8').equals(Buffer.from(poCompany, 'utf8'))
    ).toBe(true);

    const createHoRes = await request(thaiApp)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${token}`)
      .send({
        requestDate: '2026-11-21',
        category: 'จ้างเหมาบริการและซ่อมบำรุง',
        itemCount: 1,
        amount: 42000.0,
        company: hoCompany,
        remarks: hoRemarks,
        type: 'HIRING',
        force: true,
      });
    expect(createHoRes.status).toBe(201);
    expect(createHoRes.body.officialNumber).toMatch(/^พด\.\s+\d+\/2570$/);

    const getHoRes = await request(thaiApp)
      .get(`/api/Procurement/procurements/${createHoRes.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(getHoRes.status).toBe(200);
    expect(getHoRes.body.record.company).toBe(hoCompany);
    expect(getHoRes.body.record.remarks).toBe(hoRemarks);

    // UPDATE Thai fields and verify exact Unicode & UTF-8 byte round-trip via SELECT & Prepared Statement
    const updatedPoRemarks = 'แก้ไขหมายเหตุ: ปรับปรุงจำนวนเวชภัณฑ์ที่เบิกจ่ายและตรวจรับพัสดุเรียบร้อยแล้ว ๑๐๐%';
    const patchPoRes = await request(thaiApp)
      .patch(`/api/Procurement/procurements/${createPoRes.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ remarks: updatedPoRemarks });
    expect(patchPoRes.status).toBe(200);

    const getPatchedPoRes = await request(thaiApp)
      .get(`/api/Procurement/procurements/${createPoRes.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(getPatchedPoRes.status).toBe(200);
    expect(getPatchedPoRes.body.record.remarks).toBe(updatedPoRemarks);

    const dbReadBack = await dbQuery<{ company: string; remarks: string }>(
      `SELECT company, remarks FROM procurements WHERE id = ?`,
      [createPoRes.body.id]
    );
    expect(dbReadBack).toHaveLength(1);
    expect(dbReadBack[0].company).toBe(poCompany);
    expect(dbReadBack[0].remarks).toBe(updatedPoRemarks);
    expect(
      Buffer.from(dbReadBack[0].remarks, 'utf8').equals(
        Buffer.from(updatedPoRemarks, 'utf8')
      )
    ).toBe(true);

    // Prepared statement write + transactional read-back test
    const txThaiCompany = 'บริษัท ทดสอบ Transaction ภาษาไทย จำกัด — สำนักงานใหญ่';
    await withTransaction(async (tx) => {
      await tx.execute(`UPDATE procurements SET company = ? WHERE id = ?`, [
        txThaiCompany,
        createHoRes.body.id,
      ]);
      const inTxRows = await tx.query<{ company: string }>(
        `SELECT company FROM procurements WHERE id = ?`,
        [createHoRes.body.id]
      );
      expect(inTxRows[0].company).toBe(txThaiCompany);
    });

    const afterTxRows = await dbQuery<{ company: string }>(
      `SELECT company FROM procurements WHERE id = ?`,
      [createHoRes.body.id]
    );
    expect(
      Buffer.from(afterTxRows[0].company, 'utf8').equals(
        Buffer.from(txThaiCompany, 'utf8')
      )
    ).toBe(true);

    // Verify dbExecute + existing record unchanged after our writes
    await dbExecute(`UPDATE procurements SET remarks = ? WHERE id = ?`, [
      poRemarks,
      createPoRes.body.id,
    ]);
    const existingSeedAfter = await dbQuery<{ company: string }>(
      `SELECT company FROM procurements WHERE id = ?`,
      ['proc_seed_1']
    );
    expect(existingSeedAfter[0].company).toBe(expectedExistingCompany);
  });
});

describe('Part 7: Procurement Category Dropdown & Categories API Verification (BUG FIX 05)', () => {
  it('replaces input/datalist with a standard select dropdown, empty placeholder default, historical category preservation, and clear empty-list Thai message', () => {
    const viewSource = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'ProcurementRegistryView.tsx'),
      'utf8'
    );

    // Must use a standard <select> with visible dropdown arrow and no datalist
    expect(viewSource).not.toContain('<datalist');
    expect(viewSource).not.toContain('list="procurement-category-list"');
    expect(viewSource).toContain('<select');
    expect(viewSource).toContain('id="procurement-category-select"');
    expect(viewSource).toContain('appearance-auto');
    expect(viewSource).toContain('<option value="">-- เลือกหมวดพัสดุ --</option>');

    // openCreateModal must default to empty category without hardcoded category names
    const createModalMatch = viewSource.match(
      /const openCreateModal = \(\) => \{[\s\S]*?setIsFormOpen\(true\);/
    );
    expect(createModalMatch).not.toBeNull();
    expect(createModalMatch![0]).toContain("category: '',");
    expect(createModalMatch![0]).not.toContain('defaultCat');
    expect(createModalMatch![0]).not.toContain('วัสดุสำนักงาน');

    // Empty category list must display a clear Thai message
    expect(viewSource).toContain(
      'ไม่พบข้อมูลหมวดพัสดุที่เปิดใช้งานในระบบ กรุณาติดต่อผู้ดูแลระบบเพื่อเพิ่มหรือเปิดใช้งานหมวดพัสดุ'
    );

    // Dynamic options: returns all active categories across departments without filtering by user dept
    const sampleCategories = [
      { id: 'cat_1', name: 'ยาและเวชภัณฑ์มิใช่ยา', departmentId: 'dept_5', isActive: true },
      { id: 'cat_2', name: 'วัสดุการแพทย์', departmentId: 'dept_3', isActive: true },
      { id: 'cat_3', name: 'ครุภัณฑ์', departmentId: 'dept_1', isActive: true },
      { id: 'cat_4', name: 'หมวดปิดใช้งานเก่า', departmentId: 'dept_1', isActive: false },
    ];

    const createResult = buildProcurementCategoryOptions(sampleCategories, null);
    expect(createResult.hasActiveCategories).toBe(true);
    expect(createResult.options.map((o) => o.value)).toEqual([
      'ยาและเวชภัณฑ์มิใช่ยา',
      'วัสดุการแพทย์',
      'ครุภัณฑ์',
    ]);
    expect(createResult.options.every((o) => !o.isHistorical)).toBe(true);

    // Editing a record with a known inactive category preserves it with exact value string
    const editInactiveResult = buildProcurementCategoryOptions(
      sampleCategories,
      'หมวดปิดใช้งานเก่า'
    );
    expect(editInactiveResult.hasActiveCategories).toBe(true);
    expect(editInactiveResult.options[0]).toMatchObject({
      value: 'หมวดปิดใช้งานเก่า',
      label: 'หมวดปิดใช้งานเก่า (ปิดใช้งานแล้ว)',
      isHistorical: true,
    });

    // Editing a legacy record with a historical category not in master table preserves it
    const editLegacyResult = buildProcurementCategoryOptions(
      sampleCategories,
      'ครุภัณฑ์เฉพาะทางเดิม (2565)'
    );
    expect(editLegacyResult.options[0]).toMatchObject({
      value: 'ครุภัณฑ์เฉพาะทางเดิม (2565)',
      label: 'ครุภัณฑ์เฉพาะทางเดิม (2565) (หมวดเดิม)',
      isHistorical: true,
    });

    // Empty active category list returns hasActiveCategories: false
    const emptyResult = buildProcurementCategoryOptions(
      [{ id: 'cat_x', name: 'ปิดใช้งานทั้งหมด', departmentId: 'dept_1', isActive: false }],
      ''
    );
    expect(emptyResult.hasActiveCategories).toBe(false);
    expect(emptyResult.options).toHaveLength(0);
  });

  it('verifies GET /categories returns all active Thai categories and enforces required category selection for PO and HO create/edit in isolated DB', async () => {
    await resetTestDatabase(':memory:');
    const app = await createApp({ skipVite: true });

    const adminLogin = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'admin', password: process.env.INITIAL_ADMIN_PASSWORD || 'Samchuk@2570' });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token;

    const userLogin = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(userLogin.status).toBe(200);
    const userToken = userLogin.body.token;

    // Both ADMIN and USER receive all 9 seeded active Thai categories across departments
    for (const token of [adminToken, userToken]) {
      const catRes = await request(app)
        .get('/api/Procurement/categories')
        .set('Authorization', `Bearer ${token}`);
      expect(catRes.status).toBe(200);
      expect(Array.isArray(catRes.body)).toBe(true);
      const activeCats = catRes.body.filter((c: any) => c.isActive);
      expect(activeCats.length).toBeGreaterThanOrEqual(9);
      const names = activeCats.map((c: any) => c.name);
      expect(names).toContain('ยาและเวชภัณฑ์มิใช่ยา');
      expect(names).toContain('วัสดุการแพทย์');
      expect(names).toContain('วัสดุสำนักงาน');
      expect(names).toContain('จ้างเหมาบริการและซ่อมบำรุง');
      expect(names).toContain('ครุภัณฑ์การแพทย์และสิ่งก่อสร้าง');
    }

    // Creating PO / HO with missing or whitespace category must be rejected (HTTP 400)
    for (const recType of ['PURCHASE', 'HIRING']) {
      const missingCatRes = await request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          requestDate: '2026-11-25',
          category: '   ',
          itemCount: 1,
          amount: 1000,
          company: 'บริษัท ทดสอบ จำกัด',
          type: recType,
          force: true,
        });
      expect(missingCatRes.status).toBe(400);
    }

    // Create PO and HO with non-default Thai categories and verify persistence
    const createPo = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-25',
        category: 'ยาและเวชภัณฑ์มิใช่ยา',
        itemCount: 3,
        amount: 15000,
        company: 'บริษัท เภสัชกรรมไทย จำกัด',
        remarks: 'จัดซื้อยาตามหมวดที่เลือก',
        type: 'PURCHASE',
        force: true,
      });
    expect(createPo.status).toBe(201);

    const createHo = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-25',
        category: 'วัสดุไฟฟ้าและวิทยุ',
        itemCount: 2,
        amount: 8500,
        company: 'หจก. สามชุกการไฟฟ้า',
        remarks: 'จ้างซ่อมระบบไฟฟ้า',
        type: 'HIRING',
        force: true,
      });
    expect(createHo.status).toBe(201);

    // Reject PATCH with empty category
    const rejectEmptyPatch = await request(app)
      .patch(`/api/Procurement/procurements/${createPo.body.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ category: '' });
    expect(rejectEmptyPatch.status).toBe(400);

    // Deactivate 'วัสดุไฟฟ้าและวิทยุ' and verify existing HO record preserves its category on read & edit
    await dbExecute(`UPDATE procurement_categories SET is_active = 0 WHERE name = ?`, [
      'วัสดุไฟฟ้าและวิทยุ',
    ]);
    const hoAfterDeactivate = await request(app)
      .get(`/api/Procurement/procurements/${createHo.body.id}`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(hoAfterDeactivate.status).toBe(200);
    expect(hoAfterDeactivate.body.record.category).toBe('วัสดุไฟฟ้าและวิทยุ');

    // Editing another field preserves the inactive category and existing document numbers
    const patchHoRemarks = await request(app)
      .patch(`/api/Procurement/procurements/${createHo.body.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        category: 'วัสดุไฟฟ้าและวิทยุ',
        remarks: 'อัปเดตหมายเหตุโดยคงหมวดเดิมที่ปิดใช้งาน',
      });
    expect(patchHoRemarks.status).toBe(200);

    const hoAfterPatch = await request(app)
      .get(`/api/Procurement/procurements/${createHo.body.id}`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(hoAfterPatch.status).toBe(200);
    expect(hoAfterPatch.body.record.category).toBe('วัสดุไฟฟ้าและวิทยุ');
    expect(hoAfterPatch.body.record.officialNumber).toBe(createHo.body.officialNumber);
    expect(hoAfterPatch.body.record.requestId).toBe(createHo.body.requestId);
  });
});

describe('Part 8: SAM-DEV V1.3 Final Edition — Static Script & Docs Contract Checks (Live Windows Server 2025 Runtime NOT TESTED here)', () => {
  it('verifies BAT/, PowerShell/, unified docs/ (without Docs/), and root README.txt / README.md exist cleanly', () => {
    const rootEntries = fs.readdirSync(process.cwd());

    expect(rootEntries).toContain('docs');
    expect(rootEntries).not.toContain('Docs');

    const requiredFiles = [
      'README.md',
      'README.txt',
      'BAT/Install_Procurement.bat',
      'BAT/Update_Procurement.bat',
      'BAT/Rollback_Procurement.bat',
      'BAT/Backup_Procurement.bat',
      'BAT/Check_Procurement.bat',
      'BAT/Restart_Procurement.bat',
      'BAT/README.txt',
      'PowerShell/Install.ps1',
      'PowerShell/Update.ps1',
      'PowerShell/Rollback.ps1',
      'PowerShell/Backup.ps1',
      'PowerShell/Check.ps1',
      'PowerShell/Restart.ps1',
      'PowerShell/Restore.ps1',
      'PowerShell/Uninstall.ps1',
      'PowerShell/README.txt',
      'docs/README.txt',
      'docs/EASY_DEPLOYMENT_KIT_GUIDE.md',
    ];

    for (const relPath of requiredFiles) {
      const fullPath = path.join(process.cwd(), relPath);
      expect(fs.existsSync(fullPath)).toBe(true);
      const stat = fs.statSync(fullPath);
      expect(stat.size).toBeGreaterThan(100);
    }

    const bilingualReadmes = [
      'README.txt',
      'BAT/README.txt',
      'PowerShell/README.txt',
      'docs/README.txt',
    ];

    for (const relPath of bilingualReadmes) {
      const content = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      const thaiIdx = content.indexOf('[ภาษาไทย]');
      const engIdx = content.indexOf('[ENGLISH]');
      expect(thaiIdx).toBeGreaterThanOrEqual(0);
      expect(engIdx).toBeGreaterThan(thaiIdx);
      expect(content).toContain('ProcurementStandalone');
      expect(content).toContain('4102');
    }
  });

  it('verifies all BAT/*.bat wrappers enforce UTF-8, relative paths, quoted SCRIPT_PATH, and EXIT /B %EXIT_CODE%', () => {
    const batMappings: Array<{ bat: string; ps1: string }> = [
      { bat: 'BAT/Install_Procurement.bat', ps1: 'Install.ps1' },
      { bat: 'BAT/Update_Procurement.bat', ps1: 'Update.ps1' },
      { bat: 'BAT/Rollback_Procurement.bat', ps1: 'Rollback.ps1' },
      { bat: 'BAT/Backup_Procurement.bat', ps1: 'Backup.ps1' },
      { bat: 'BAT/Check_Procurement.bat', ps1: 'Check.ps1' },
      { bat: 'BAT/Restart_Procurement.bat', ps1: 'Restart.ps1' },
    ];

    for (const { bat, ps1 } of batMappings) {
      const content = fs.readFileSync(path.join(process.cwd(), bat), 'utf8');
      expect(content).toContain('chcp 65001');
      expect(content).toContain(`SET "SCRIPT_PATH=%~dp0..\\PowerShell\\${ps1}"`);
      expect(content).toContain('-NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%"');
      expect(content).toContain('SET "EXIT_CODE=%ERRORLEVEL%"');
      expect(content).toContain('EXIT /B %EXIT_CODE%');
      expect(content).toContain('ProcurementStandalone');
      expect(content).toContain('10.2.0.23:4102');
    }
  });

  it('verifies PowerShell/*.ps1 implement P0-01 Privilege Separation, P0-02 Config Preservation, P0-03 Safe Rollback, P0-04 Owner-Only Lock + FileShare::ReadWrite, and P1-02 Backup Verification', () => {
    const installPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Install.ps1'), 'utf8');
    const updatePs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Update.ps1'), 'utf8');
    const rollbackPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Rollback.ps1'), 'utf8');
    const backupPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Backup.ps1'), 'utf8');
    const checkPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Check.ps1'), 'utf8');
    const restartPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Restart.ps1'), 'utf8');
    const uninstallPs1 = fs.readFileSync(path.join(process.cwd(), 'PowerShell/Uninstall.ps1'), 'utf8');

    // P0-04: Exclusive lock file, ownerId, and FileShare::ReadWrite reader across lock-aware scripts
    for (const scriptContent of [installPs1, updatePs1, rollbackPs1, backupPs1, restartPs1, uninstallPs1, checkPs1]) {
      expect(scriptContent).toContain('deployment-operation.lock');
      expect(scriptContent).toContain('FileShare]::ReadWrite');
      expect(scriptContent).not.toContain('DROP DATABASE');
      expect(scriptContent).not.toContain('TRUNCATE TABLE');
    }
    for (const scriptContent of [installPs1, updatePs1, rollbackPs1, restartPs1, uninstallPs1]) {
      expect(scriptContent).toContain('[System.IO.FileMode]::CreateNew');
      expect(scriptContent).toContain('ownerId');
    }
    expect(backupPs1).toContain('-ParentLockOwnerId');
    expect(updatePs1).toContain('-ParentLockOwnerId');
    expect(rollbackPs1).toContain('-ParentLockOwnerId');

    // P0-01: Low-privilege build execution (NT AUTHORITY\NetworkService /RL LIMITED)
    for (const scriptContent of [installPs1, updatePs1]) {
      expect(scriptContent).toContain('NT AUTHORITY\\NetworkService');
      expect(scriptContent).toContain('/RL');
      expect(scriptContent).toContain('LIMITED');
      expect(scriptContent).toContain('node-v22.23.5-win-x64');
      expect(scriptContent).toContain('NT AUTHORITY\\LocalService');
      expect(scriptContent).toContain('icacls.exe');
    }

    // Update.ps1 contracts (In-Place Update + Safe Rollback on Failure)
    expect(updatePs1).toContain('Backup.ps1');
    expect(updatePs1).toContain('git fetch origin');
    expect(updatePs1).toContain('checkout --detach');
    expect(updatePs1).toContain('ci --ignore-scripts');
    expect(updatePs1).toContain('run lint');
    expect(updatePs1).toContain('run build');
    expect(updatePs1).toContain('--import tsx');
    expect(updatePs1).toContain('Invoke-AutomaticAppRollback');
    expect(updatePs1).toContain('FailedApp_');
    expect(updatePs1).not.toMatch(/git\s+reset\s+--hard/i);

    // P0-02 & P0-03: Rollback.ps1 never restores .env.production and archives failed App first
    expect(rollbackPs1).toContain('backup_manifest.json');
    expect(rollbackPs1).toContain('release_metadata.json');
    expect(rollbackPs1).toContain('ไม่ย้อนกลับฐานข้อมูล');
    expect(rollbackPs1).toContain('FailedApp_');
    expect(rollbackPs1).toContain('db-schema-audit.ts');
    expect(rollbackPs1).not.toContain('RestoreConfig');

    // P1-02: Backup.ps1 verifies SHA-256 hashes, backup_manifest.json, dist assets, tsx runtime, and ACL
    expect(backupPs1).toContain('Get-FileHash');
    expect(backupPs1).toContain('backup_manifest.json');
    expect(backupPs1).toContain('release_metadata.json');
    expect(backupPs1).toContain('dist\\index.html');
    expect(backupPs1).toContain('icacls.exe');

    // Check.ps1 is 100% Read-Only, verifies SAN/Subject & Health APIs, and masks secrets
    expect(checkPs1).toContain('Read-Only');
    expect(checkPs1).toContain('ProcurementStandalone');
    expect(checkPs1).toContain('4102');
    expect(checkPs1).toContain('2.5.29.17');
    expect(checkPs1).toContain('Mask-SensitiveLogLine');
    expect(checkPs1).not.toContain('Stop-Service');
    expect(checkPs1).not.toContain('Restart-Service');

    const envExample = fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toContain('BUILTIN_SYSTEM_UPDATE_ENABLED=false');
  });
});

describe('Part 9: Global Backdated Record Support (PO / HO / OTHER, Steps 1–3, All Departments & Fiscal Years)', () => {
  let app: Express;
  let adminToken: string;
  let userToken: string;
  let dept2UserToken: string;
  let dept2Id: string;

  beforeAll(async () => {
    await resetTestDatabase(':memory:');
    app = await createApp({ skipVite: true });

    const adminLogin = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'admin', password: process.env.INITIAL_ADMIN_PASSWORD || 'Samchuk@2570' });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.token;

    const userLogin = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(userLogin.status).toBe(200);
    userToken = userLogin.body.token;

    // Look up a second department for cross-department & RBAC tests
    const deptsRes = await request(app)
      .get('/api/Procurement/departments')
      .set('Authorization', `Bearer ${adminToken}`);
    const deptList = Array.isArray(deptsRes.body) ? deptsRes.body : deptsRes.body.items || [];
    const otherDept = deptList.find((d: any) => d.id !== 'dept_1');
    dept2Id = otherDept.id;

    // Create a user in dept2
    const createU2 = await request(app)
      .post('/api/Procurement/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'user_dept2_backdate',
        password: 'Password@2026!',
        name: 'เจ้าหน้าที่ฝ่ายอื่น',
        email: 'dept2@samchuk.local',
        role: 'USER',
        departmentId: dept2Id,
      });
    expect(createU2.status).toBe(201);

    const loginU2 = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'user_dept2_backdate', password: 'Password@2026!' });
    expect(loginU2.status).toBe(200);
    dept2UserToken = loginU2.body.token;
  });

  it('supports backdated create across PO, HO, and OTHER (valued, null, and 0.00 Baht), emits 409 warningDetails, preserves numbers on cancel, and succeeds on force=true with audit logs', async () => {
    const types = [
      { type: RecordType.PURCHASE, amount: 15000, label: 'PO' },
      { type: RecordType.HIRING, amount: 22000, label: 'HO' },
      { type: RecordType.OTHER, amount: null, label: 'OTHER-null' },
      { type: RecordType.PURCHASE, amount: 0, label: 'PO-zero' },
      { type: RecordType.HIRING, amount: null, label: 'HO-null' },
    ];

    // First create latest chronological baseline records on 2026-11-25 in dept_1
    const basePo = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestDate: '2026-11-25',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 9000,
        company: 'Baseline PO',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
      });
    expect(basePo.status).toBe(201);

    const baseHo = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestDate: '2026-11-25',
        category: 'จ้างเหมาบริการ',
        itemCount: 1,
        amount: 12000,
        company: 'Baseline HO',
        type: RecordType.HIRING,
        departmentId: 'dept_1',
      });
    expect(baseHo.status).toBe(201);

    const baseOther = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestDate: '2026-11-25',
        category: 'วัสดุการแพทย์',
        itemCount: 1,
        amount: null,
        company: 'Baseline OTHER',
        type: RecordType.OTHER,
        departmentId: 'dept_1',
      });
    expect(baseOther.status).toBe(201);

    for (const tc of types) {
      // Attempt backdated save (2026-11-10 < 2026-11-25) without force
      const warnRes = await request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          requestDate: '2026-11-10',
          category: 'วัสดุสำนักงาน',
          itemCount: 1,
          amount: tc.amount,
          company: `Backdated ${tc.label}`,
          type: tc.type,
          departmentId: 'dept_1',
        });

      expect(warnRes.status).toBe(409);
      expect(warnRes.body.isWarning).toBe(true);
      expect(warnRes.body.warningDetails).toBeTruthy();
      expect(warnRes.body.warningDetails.step).toBe('PROCUREMENT_CREATE');
      expect(warnRes.body.warningDetails.requestedDate).toBe('2026-11-10');
      expect(warnRes.body.warningDetails.latestDate).toBe('2026-11-25');
      expect(warnRes.body.warningDetails.expectedRequestId).toBeTruthy();
      expect(warnRes.body.warningDetails.fiscalYear).toBe(2570);

      // Confirm with force: true
      const forceRes = await request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          requestDate: '2026-11-10',
          category: 'วัสดุสำนักงาน',
          itemCount: 1,
          amount: tc.amount,
          company: `Backdated ${tc.label}`,
          type: tc.type,
          departmentId: 'dept_1',
          force: true,
        });

      expect(forceRes.status).toBe(201);
      expect(forceRes.body.requestId).toBeTruthy();
      expect(forceRes.body.fiscalYear).toBe(2570);
    }

    // Existing baseline records must remain completely unchanged
    const afterPo = await request(app)
      .get(`/api/Procurement/procurements/${basePo.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterPo.body.record.requestId).toBe(basePo.body.requestId);
    expect(afterPo.body.record.officialNumber).toBe(basePo.body.officialNumber);

    // Audit log must record confirmed backdated creation
    const logs = await dbQuery(
      `SELECT * FROM audit_logs WHERE details LIKE '%ยืนยันบันทึกย้อนหลัง%'`
    );
    expect(logs.length).toBeGreaterThanOrEqual(5);
  });

  it('enforces backdated warning and force confirmation on PATCH (Edit) across PO/HO/OTHER without renumbering existing records', async () => {
    const recRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-26',
        category: 'วัสดุสำนักงาน',
        itemCount: 2,
        amount: 5000,
        company: 'Edit Chronology Co.',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
      });
    expect(recRes.status).toBe(201);

    // Edit date backwards to 2026-11-05 without force -> 409 Soft Warning
    const editWarn = await request(app)
      .patch(`/api/Procurement/procurements/${recRes.body.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-05',
      });
    expect(editWarn.status).toBe(409);
    expect(editWarn.body.isWarning).toBe(true);
    expect(editWarn.body.warningDetails.step).toBe('PROCUREMENT_EDIT');
    expect(editWarn.body.warningDetails.issuesNumber).toBe(false);

    // Verify record was NOT updated yet (simulates clicking "กลับไปแก้ไข")
    const beforeConfirm = await request(app)
      .get(`/api/Procurement/procurements/${recRes.body.id}`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(beforeConfirm.body.record.requestDate).toBe('2026-11-26');

    // Confirm edit backdate with force: true
    const editConfirm = await request(app)
      .patch(`/api/Procurement/procurements/${recRes.body.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-05',
        force: true,
      });
    expect(editConfirm.status).toBe(200);
    expect(editConfirm.body.requestId).toBe(recRes.body.requestId);
    expect(editConfirm.body.officialNumber).toBe(recRes.body.officialNumber);

    const afterConfirm = await request(app)
      .get(`/api/Procurement/procurements/${recRes.body.id}`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(afterConfirm.body.record.requestDate).toBe('2026-11-05');
  });

  it('supports backdated Step 2 (Consideration) and Step 3 (Receiving) across registries with confirmation warning and audit log', async () => {
    // Record A: later dates
    const recA = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestDate: '2026-11-20',
        category: 'จ้างเหมาบริการ',
        itemCount: 1,
        amount: 14000,
        company: 'Step Chronology A',
        type: RecordType.HIRING,
        departmentId: 'dept_1',
        force: true,
      });
    expect(recA.status).toBe(201);

    const consA = await request(app)
      .put(`/api/Procurement/procurements/${recA.body.id}/consideration`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ considerationDate: '2026-11-27' });
    expect(consA.status).toBe(200);

    const recvA = await request(app)
      .put(`/api/Procurement/procurements/${recA.body.id}/receiving`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receiveDate: '2026-11-28' });
    expect(recvA.status).toBe(200);

    // Record B: earlier request date 2026-11-01 -> Step 2 (2026-11-03) and Step 3 (2026-11-04) are valid vs recB.requestDate, but backdated vs A's 27/28!
    const recB = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestDate: '2026-11-01',
        category: 'จ้างเหมาบริการ',
        itemCount: 1,
        amount: 8000,
        company: 'Step Chronology B',
        type: RecordType.HIRING,
        departmentId: 'dept_1',
        force: true,
      });
    expect(recB.status).toBe(201);

    const consBWarn = await request(app)
      .put(`/api/Procurement/procurements/${recB.body.id}/consideration`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ considerationDate: '2026-11-03' });
    expect(consBWarn.status).toBe(409);
    expect(consBWarn.body.isWarning).toBe(true);
    expect(consBWarn.body.warningDetails.step).toBe('CONSIDERATION');
    expect(consBWarn.body.warningDetails.latestDate).toBe('2026-11-27');

    const consBForce = await request(app)
      .put(`/api/Procurement/procurements/${recB.body.id}/consideration`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ considerationDate: '2026-11-03', force: true });
    expect(consBForce.status).toBe(200);
    expect(consBForce.body.considerationDate).toBe('2026-11-03');
    expect(consBForce.body.considerationNumber).not.toBe(consA.body.considerationNumber);

    const recvBWarn = await request(app)
      .put(`/api/Procurement/procurements/${recB.body.id}/receiving`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receiveDate: '2026-11-04' });
    expect(recvBWarn.status).toBe(409);
    expect(recvBWarn.body.isWarning).toBe(true);
    expect(recvBWarn.body.warningDetails.step).toBe('RECEIVING');
    expect(recvBWarn.body.warningDetails.latestDate).toBe('2026-11-28');

    const recvBForce = await request(app)
      .put(`/api/Procurement/procurements/${recB.body.id}/receiving`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receiveDate: '2026-11-04', force: true });
    expect(recvBForce.status).toBe(200);
    expect(recvBForce.body.receiveDate).toBe('2026-11-04');
    expect(recvBForce.body.deliveryNoteNo).not.toBe(recvA.body.deliveryNoteNo);
  });

  it('handles cross-month, cross-calendar-year (Dec <-> Jan), cross-fiscal-year (Sep 30 vs Oct 1), and cross-department isolation cleanly', async () => {
    // 1. Cross-calendar-year within FY 2570: 2027-01-15 vs backdated 2026-12-20
    const janRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${dept2UserToken}`)
      .send({
        requestDate: '2027-01-15',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: 3000,
        company: 'Jan 2027 Co.',
        type: RecordType.PURCHASE,
        departmentId: dept2Id,
      });
    expect(janRes.status).toBe(201);
    expect(janRes.body.fiscalYear).toBe(2570);

    const decWarn = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${dept2UserToken}`)
      .send({
        requestDate: '2026-12-20',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: 2500,
        company: 'Dec 2026 Co.',
        type: RecordType.PURCHASE,
        departmentId: dept2Id,
      });
    expect(decWarn.status).toBe(409);
    expect(decWarn.body.warningDetails.fiscalYear).toBe(2570);

    const decOk = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${dept2UserToken}`)
      .send({
        requestDate: '2026-12-20',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: 2500,
        company: 'Dec 2026 Co.',
        type: RecordType.PURCHASE,
        departmentId: dept2Id,
        force: true,
      });
    expect(decOk.status).toBe(201);
    expect(decOk.body.fiscalYear).toBe(2570);

    // 2. Cross-fiscal-year: 2026-09-25 belongs to FY 2569 and MUST NOT collide with FY 2570!
    const fy2569Res = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${dept2UserToken}`)
      .send({
        requestDate: '2026-09-25',
        category: 'วัสดุคอมพิวเตอร์',
        itemCount: 1,
        amount: 4200,
        company: 'FY 2569 Backdated',
        type: RecordType.PURCHASE,
        departmentId: dept2Id,
      });
    expect(fy2569Res.status).toBe(201);
    expect(fy2569Res.body.fiscalYear).toBe(2569);
    expect(fy2569Res.body.officialNumber).toContain('/2569');
  });

  it('prevents duplicate sequential numbers during concurrent confirmed backdated submissions', async () => {
    const concurrentReqs = Array.from({ length: 5 }, (_, idx) =>
      request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          requestDate: '2026-10-15',
          category: 'วัสดุสำนักงาน',
          itemCount: 1,
          amount: 1000 + idx,
          company: `Concurrent Backdate ${idx}`,
          type: RecordType.PURCHASE,
          departmentId: 'dept_1',
          force: true,
        })
    );

    const results = await Promise.all(concurrentReqs);
    for (const r of results) {
      expect(r.status).toBe(201);
    }

    const reqIds = results.map((r) => r.body.requestId);
    const offNums = results.map((r) => r.body.officialNumber);
    expect(new Set(reqIds).size).toBe(5);
    expect(new Set(offNums).size).toBe(5);
  });

  it('NEVER lets force=true bypass Hard Validation rules (invalid date, step chronology violation, locked record, RBAC cross-dept)', async () => {
    const recRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-15',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 6000,
        company: 'Hard Validation Guard',
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        force: true,
      });
    expect(recRes.status).toBe(201);
    const recId = recRes.body.id;

    // 1. Invalid ISO calendar date + force: true -> 400
    const badDateRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-02-30',
        category: 'วัสดุสำนักงาน',
        itemCount: 1,
        amount: 5000,
        type: RecordType.PURCHASE,
        departmentId: 'dept_1',
        force: true,
      });
    expect(badDateRes.status).toBe(400);

    // 2. Consideration date < requestDate even with force: true -> 400
    const consBeforeReq = await request(app)
      .put(`/api/Procurement/procurements/${recId}/consideration`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        considerationDate: '2026-11-10',
        force: true,
      });
    expect(consBeforeReq.status).toBe(400);

    // Save valid consideration 2026-11-18
    const consOk = await request(app)
      .put(`/api/Procurement/procurements/${recId}/consideration`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        considerationDate: '2026-11-18',
        force: true,
      });
    expect(consOk.status).toBe(200);

    // 3. Receiving date < considerationDate even with force: true -> 400
    const recvBeforeCons = await request(app)
      .put(`/api/Procurement/procurements/${recId}/receiving`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        receiveDate: '2026-11-17',
        force: true,
      });
    expect(recvBeforeCons.status).toBe(400);

    // Save valid receiving 2026-11-20
    const recvOk = await request(app)
      .put(`/api/Procurement/procurements/${recId}/receiving`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        receiveDate: '2026-11-20',
        force: true,
      });
    expect(recvOk.status).toBe(200);

    // 4. Editing considerationDate > receiveDate even with force: true -> 400
    const consAfterRecv = await request(app)
      .put(`/api/Procurement/procurements/${recId}/consideration`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        considerationDate: '2026-11-25',
        force: true,
      });
    expect(consAfterRecv.status).toBe(400);

    // 5. Editing requestDate > considerationDate even with force: true -> 400
    const reqAfterCons = await request(app)
      .patch(`/api/Procurement/procurements/${recId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        requestDate: '2026-11-19',
        force: true,
      });
    expect(reqAfterCons.status).toBe(400);

    // 6. Cross-department USER cannot edit Step 2/Step 3 even with force: true -> 403
    const crossDeptCons = await request(app)
      .put(`/api/Procurement/procurements/${recId}/consideration`)
      .set('Authorization', `Bearer ${dept2UserToken}`)
      .send({
        considerationDate: '2026-11-18',
        force: true,
      });
    expect(crossDeptCons.status).toBe(403);

    // 7. Lock record & verify USER cannot bypass lock even with force: true -> 403
    const lockRes = await request(app)
      .post(`/api/Procurement/procurements/${recId}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isLocked: true, reason: 'Hard validation lock check' });
    expect(lockRes.status).toBe(200);

    const lockedPatch = await request(app)
      .patch(`/api/Procurement/procurements/${recId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ remarks: 'Cannot bypass lock', force: true });
    expect(lockedPatch.status).toBe(403);

    const lockedCons = await request(app)
      .put(`/api/Procurement/procurements/${recId}/consideration`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ considerationDate: '2026-11-18', force: true });
    expect(lockedCons.status).toBe(403);
  });

  it('verifies Frontend ProcurementRegistryView contract handles ApiError.data.isWarning, submitLockRef, inline errors, and Backdated Confirmation Modal buttons cleanly', () => {
    const uiCode = fs.readFileSync(
      path.join(process.cwd(), 'src/components/ProcurementRegistryView.tsx'),
      'utf8'
    );

    expect(uiCode).toContain('const payload = err?.data || err;');
    expect(uiCode).toContain('submitLockRef');
    expect(uiCode).toContain('formError');
    expect(uiCode).toContain('docModalError');
    expect(uiCode).toContain('ยืนยันการบันทึกข้อมูลลงวันที่ย้อนหลัง');
    expect(uiCode).toContain('กลับไปแก้ไข');
    expect(uiCode).toContain('ยืนยันบันทึกย้อนหลัง');
    expect(uiCode).toContain("target: 'MAIN_FORM'");
    expect(uiCode).toContain("target: 'LINKED_DOC'");
  });
});
