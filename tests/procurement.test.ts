/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * Samchuk Hospital Procurement Registry System — Standalone Production Hardening V1.0
 * Comprehensive 45-Case Automated Regression, Concurrency (100 simultaneous requests),
 * Production Fail-Closed, Single-Port HTTPS, WinSW & Deployment Verification Suite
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
} from '../backend/app';
import {
  dbExecute,
  dbQuery,
  generateMasterSequenceTx,
  generateOfficialNumberTx,
  resetTestDatabase,
  validateDatabaseCompatibility,
  validateProductionDatabaseEnv,
  withTransaction,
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

describe('Part 1: Numbering Engine, Thai Numerals & Fiscal Year Boundary (Cases 11-14, 16-17, 26-27)', () => {
  it('[Case 27] converts between Arabic and Thai numerals accurately', () => {
    expect(toThaiNum(2570)).toBe('๒๕๗๐');
    expect(toThaiNum('สพ 0033.06/14/15')).toBe('สพ ๐๐๓๓.๐๖/๑๔/๑๕');
    expect(toArabic('สพ ๐๐๓๓.๐๖/๑๔/๑๕')).toBe('สพ 0033.06/14/15');
  });

  it('[Case 26] computes Thai Fiscal Year accurately across Sep 30 / Oct 1 boundary', () => {
    expect(getFiscalYear('2026-09-30')).toBe(2569);
    expect(getFiscalYear('2026-10-01')).toBe(2570);
    expect(getFiscalYear('2026-11-13')).toBe(2570);
    expect(getFiscalYear('2027-09-30')).toBe(2570);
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

describe('Part 2: API, Auth, RBAC, Business Logic, Concurrency & Backup Suite (Cases 1-10, 15, 18-25, 28-33, 41-43)', () => {
  let app: Express;
  let adminToken = '';
  let officerToken = '';
  let nurseToken = '';
  let execToken = '';

  beforeAll(async () => {
    await resetTestDatabase(':memory:');
    app = await createApp({ skipVite: true });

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

  it('[Cases 42-43] passes health/live, health/ready, and health/version checks', async () => {
    const live = await request(app).get('/api/Procurement/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('UP');
    expect(live.body.service).toBe('ProcurementStandalone');

    const ready = await request(app).get('/api/Procurement/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');
    expect(ready.body.schemaCompatible).toBe(true);

    const ver = await request(app).get('/api/Procurement/health/version');
    expect(ver.status).toBe(200);
    expect(ver.body.applicationVersion).toBe('2.0.0');
  });

  it('[Cases 2-3] handles logout and session expiration properly', async () => {
    // Login a temporary session to test logout & expiration
    const loginRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(loginRes.status).toBe(200);
    const tempToken = loginRes.body.token;

    // Verify token works initially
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
    // Unauthenticated rejected
    expect((await request(app).get('/api/Procurement/procurements')).status).toBe(401);

    // [Case 6] EXECUTIVE can view executive dashboard but cannot create records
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

    // [Case 5] USER cannot view executive dashboard or users list
    const userExecDash = await request(app)
      .get('/api/Procurement/dashboard/executive')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userExecDash.status).toBe(403);

    const userUsersList = await request(app)
      .get('/api/Procurement/users')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userUsersList.status).toBe(403);

    // [Case 4] ADMIN can view users list
    const adminUsersList = await request(app)
      .get('/api/Procurement/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminUsersList.status).toBe(200);

    // [Case 7] Department Access Control: nurse_proc (dept_3, wg_2) cannot modify officer's record in dept_1 (wg_1)
    const blockCrossDeptEdit = await request(app)
      .patch('/api/Procurement/procurements/proc_seed_3')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ remarks: 'พยายามแก้ไขข้ามหน่วยงาน' });
    expect(blockCrossDeptEdit.status).toBe(403);
  });

  it('[Cases 8-15] creates PURCHASE, HIRING, OTHER with NULL, 0, <1, =1 Baht and auto-issues Official Number on edit', async () => {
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
  });

  it('[Cases 18-25] handles Consideration, Receiving, Lock/Unlock, Soft Delete, Restore, Permanent Delete Guard & Audit Log', async () => {
    // Create unvalued record for delete lifecycle test
    const draftRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-13',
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

    // Now create valued record for Consideration, Receiving, Lock/Unlock & Permanent Delete Protection
    const createRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-13',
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
      .send({ considerationDate: '2026-11-14' });
    expect(consRes.status).toBe(200);
    const consSeqNum = parseMasterSequenceNumber(consRes.body.considerationNumber);
    expect(consSeqNum).toBe(reqSeqNum + 1);

    // [Case 19] Issue Receiving
    const recvRes = await request(app)
      .put(`/api/Procurement/procurements/${procId}/receiving`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ receiveDate: '2026-11-15' });
    expect(recvRes.status).toBe(200);
    const recvSeqNum = parseMasterSequenceNumber(recvRes.body.deliveryNoteNo);
    expect(recvSeqNum).toBe(consSeqNum + 1);

    // [Case 23] Document Lock
    const lockRes = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ isLocked: true, reason: 'ตรวจรับครบถ้วน' });
    expect(lockRes.status).toBe(200);

    // USER cannot unlock or edit locked document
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

    // [Case 22] Permanent Delete Protection: records with official PO/HO or receiving MUST NOT be permanently deleted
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

  it('[Cases 28-30] handles 100 concurrent requests, concurrent sequence initialization, and transaction rollback', async () => {
    // [Case 28] 100 Concurrent Requests
    const concurrencyCount = 100;
    const promises = Array.from({ length: concurrencyCount }, (_, idx) =>
      request(app)
        .post('/api/Procurement/procurements')
        .set('Authorization', `Bearer ${officerToken}`)
        .send({
          requestDate: '2026-11-13',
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

    // [Case 29] Concurrent Sequence Initialization for a brand-new fiscal year (e.g. FY 2575) where no row exists in document_sequences yet
    const newFyConcurrency = 20;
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

    // [Case 30] Transaction Rollback on error ensures sequence counter and table rows are rolled back cleanly
    const beforeRows = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`);
    const countBefore = Number(beforeRows[0].cnt);

    await expect(
      withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO procurements (
            id, request_id, request_date, fiscal_year, category, item_count, amount,
            company, remarks, official_number, type, department_id, created_by,
            created_at, updated_at, is_deleted, is_locked
          ) VALUES ('proc_rollback_test', 'สพ/๙๙๙๙', '2026-11-15', 2570, 'วัสดุ', 1, 100, 'Co', 'Rem', NULL, 'PURCHASE', 'dept_1', 'usr_admin', 1, 1, 0, 0)`
        );
        throw new Error('SIMULATED_TRANSACTION_FAILURE');
      })
    ).rejects.toThrow('SIMULATED_TRANSACTION_FAILURE');

    const afterRows = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM procurements`);
    expect(Number(afterRows[0].cnt)).toBe(countBefore);
  });

  it('[Cases 31-33] creates verified backups, previews restore, and rejects invalid SHA-256 checksum', async () => {
    const bkpRes = await request(app)
      .post('/api/Procurement/backups')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Automated CI Backup Verification' });
    expect(bkpRes.status).toBe(201);
    expect(bkpRes.body.backup.checksumSha256).toHaveLength(64);

    // [Case 32] Restore Preview
    const previewRes = await request(app)
      .post('/api/Procurement/backups/restore-preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: bkpRes.body.payload });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.checksumValid).toBe(true);

    // [Case 33] Tampered payload rejected
    const tampered = JSON.parse(JSON.stringify(bkpRes.body.payload));
    tampered.data.workGroups.push({ id: 'wg_hack', name: 'Tampered', prefix: 'XX.' });
    const badRestore = await request(app)
      .post('/api/Procurement/backups/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: tampered });
    expect(badRestore.status).toBe(400);
  });

  it('[Case 41] returns JSON 404 for unknown API routes and blocks HTTP access to sensitive files', async () => {
    const unknownApi = await request(app).get('/api/Procurement/non-existent-endpoint');
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers['content-type']).toMatch(/application\/json/);
    expect(unknownApi.body.success).toBe(false);

    const unknownRootApi = await request(app).get('/api/OtherSystem/test');
    expect(unknownRootApi.status).toBe(404);
    expect(unknownRootApi.headers['content-type']).toMatch(/application\/json/);

    // Sensitive file access attempts MUST be blocked with 403 Forbidden
    expect((await request(app).get('/.env')).status).toBe(403);
    expect((await request(app).get('/data/procurement_standalone_test.sqlite')).status).toBe(403);
    expect((await request(app).get('/Certs/server.key')).status).toBe(403);
    expect((await request(app).get('/backend/db.ts')).status).toBe(403);
  });
});

describe('Part 3: Production Hardening, HTTPS Single-Port, Frontend Base Path & WinSW/Deploy Verification (Cases 34-40, 44-45)', () => {
  it('[Cases 34-36] enforces Production Database Fail-Closed, Seed Disabled, and Auto-Migration Disabled', async () => {
    // Rejects SQLite in production
    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'sqlite',
      })
    ).toThrow(/Production requires PROCUREMENT_DB_ENGINE=mysql/);

    // Rejects ALLOW_SQLITE_FALLBACK=true in production
    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        ALLOW_SQLITE_FALLBACK: 'true',
      })
    ).toThrow(/ALLOW_SQLITE_FALLBACK=true is strictly forbidden/);

    // Rejects USE_MOCK_DATA=true in production
    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        USE_MOCK_DATA: 'true',
      })
    ).toThrow(/USE_MOCK_DATA=true is strictly forbidden/);

    // Rejects missing DB credentials in production
    expect(() =>
      validateProductionDatabaseEnv({
        NODE_ENV: 'production',
        PROCUREMENT_DB_ENGINE: 'mysql',
        PROCUREMENT_DB_HOST: '10.1.0.201',
      })
    ).toThrow(/Missing required production database configuration/);

    // [Case 35] Rejects SKIP_INITIAL_SEED=false in production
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

    // [Case 36] Rejects AUTO_MIGRATE=true and AUTO_BACKFILL=true in production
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

    // Passes when properly configured for production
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

    // Verify Read-Only Database Compatibility Report structure
    const compatReport = await validateDatabaseCompatibility();
    expect(compatReport.compatible).toBe(true);
    expect(compatReport.missingTables).toHaveLength(0);
    expect(compatReport.missingColumns).toHaveLength(0);
  });

  it('[Cases 37-38] enforces HTTPS Startup with valid TLS certificates and fails closed on invalid or missing certificates', async () => {
    // [Case 38] Fails closed if HTTPS is disabled in production
    expect(() =>
      validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'false',
      })
    ).toThrow(/Production requires HTTPS_ENABLED=true/);

    // Fails closed if cert or key path does not exist
    expect(() =>
      validateHttpsCredentials({
        NODE_ENV: 'production',
        HTTPS_ENABLED: 'true',
        HTTPS_CERT_PATH: '/nonexistent/server.crt',
        HTTPS_KEY_PATH: '/nonexistent/server.key',
      })
    ).toThrow(/HTTPS Certificate file not found/);

    // Fails closed if cert/key content is invalid PEM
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

    // [Case 37] Generate real self-signed certificate with SAN IP:10.2.0.23 and verify HTTPS server startup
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

  it('[Cases 39-40] serves Frontend under /Procurement/ base path and supports SPA refresh fallback', async () => {
    expect(normalizeFrontendBasePath('/Procurement')).toBe('/Procurement/');
    expect(normalizeFrontendBasePath('/Procurement/')).toBe('/Procurement/');
    expect(normalizeApiBasePath('/api/Procurement/')).toBe('/api/Procurement');

    // Ensure dist/index.html exists for static serving test
    const distDir = path.join(process.cwd(), 'dist');
    const distIndex = path.join(distDir, 'index.html');
    const hadDist = fs.existsSync(distIndex);
    if (!hadDist) {
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(
        distIndex,
        '<!doctype html><html lang="th"><head><title>Samchuk Procurement</title></head><body><div id="root"></div></body></html>',
        'utf8'
      );
    }

    const feApp = await createApp({ attachFrontend: true, skipVite: false });

    // [Case 39] /Procurement/ returns HTML 200
    const rootRes = await request(feApp).get('/Procurement/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toMatch(/text\/html/);

    // [Case 40] SPA refresh on /Procurement/purchase or /Procurement/executive returns index.html
    const spaRefreshRes = await request(feApp).get('/Procurement/purchase');
    expect(spaRefreshRes.status).toBe(200);
    expect(spaRefreshRes.headers['content-type']).toMatch(/text\/html/);
  });

  it('[Cases 44-45] verifies WinSW Windows Service configuration, process isolation, and One-Click Deployment Rollback scripts', () => {
    const winSwXmlPath = path.resolve(process.cwd(), 'service', 'ProcurementStandalone.xml');
    expect(fs.existsSync(winSwXmlPath)).toBe(true);
    const xml = fs.readFileSync(winSwXmlPath, 'utf8');
    expect(xml).toContain('<id>ProcurementStandalone</id>');
    expect(xml).toContain('<workingdirectory>D:\\WebApps\\Procurement\\App</workingdirectory>');
    expect(xml).toContain('delay="5 sec"');
    expect(xml).toContain('delay="30 sec"');
    expect(xml).toContain('delay="60 sec"');

    // Ensure NO operational or deployment script contains forbidden global kill/reset commands
    const scriptFiles = [
      'scripts/install-windows-service.ps1',
      'scripts/uninstall-windows-service.ps1',
      'scripts/start-service.ps1',
      'scripts/stop-service.ps1',
      'scripts/restart-service.ps1',
      'scripts/status-service.ps1',
      'scripts/check-health.ps1',
      'deployment/Deploy_Procurement.ps1',
      'Deploy_Procurement.bat',
    ];

    for (const relPath of scriptFiles) {
      const fullPath = path.resolve(process.cwd(), relPath);
      expect(fs.existsSync(fullPath)).toBe(true);
      const content = fs.readFileSync(fullPath, 'utf8');
      expect(content).not.toMatch(/taskkill\s+\/IM\s+node\.exe/i);
      expect(content).not.toMatch(/Stop-Process\s+-Name\s+node/i);
      expect(content).not.toMatch(/iisreset/i);
      expect(content).not.toMatch(/git\s+reset\s+--hard/i);
      expect(content).not.toMatch(/git\s+clean\s+-fd/i);
    }

    const deployPs1 = fs.readFileSync(
      path.resolve(process.cwd(), 'deployment/Deploy_Procurement.ps1'),
      'utf8'
    );
    expect(deployPs1).toContain('Invoke-AppRollback');
    expect(deployPs1).toContain('$CheckOnly');
    expect(deployPs1).toContain('$DryRun');
    expect(deployPs1).toContain('$ApproveMigrations');
  });
});
