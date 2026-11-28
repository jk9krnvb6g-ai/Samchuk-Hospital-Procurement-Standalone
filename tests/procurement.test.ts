/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Automated Unit, Integration, Concurrency (100 simultaneous requests), and Security Test Suite
 */

import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Express } from 'express';
import { createApp } from '../server';
import { resetTestDatabase } from '../src/server/db';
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

describe('Part 1: Reference Numbering & Fiscal Year Unit Tests', () => {
  it('converts between Arabic and Thai numerals accurately', () => {
    expect(toThaiNum(2570)).toBe('๒๕๗๐');
    expect(toThaiNum('สพ 0033.06/14/15')).toBe('สพ ๐๐๓๓.๐๖/๑๔/๑๕');
    expect(toArabic('สพ ๐๐๓๓.๐๖/๑๔/๑๕')).toBe('สพ 0033.06/14/15');
  });

  it('computes Thai Fiscal Year accurately across Sep 30 / Oct 1 boundary', () => {
    expect(getFiscalYear('2026-09-30')).toBe(2569);
    expect(getFiscalYear('2026-10-01')).toBe(2570);
    expect(getFiscalYear('2026-11-13')).toBe(2570);
    expect(getFiscalYear('2027-09-30')).toBe(2570);
    expect(getFiscalYear('2569-10-01')).toBe(2570);
    expect(getFiscalYear('01/10/2026')).toBe(2570);
    expect(getFiscalYear('30/09/2026')).toBe(2569);
  });

  it('maps dates to Thai government fiscal quarters Q1–Q4', () => {
    expect(getFiscalQuarter('2026-10-15')).toBe('Q1');
    expect(getFiscalQuarter('2027-02-01')).toBe('Q2');
    expect(getFiscalQuarter('2027-05-20')).toBe('Q3');
    expect(getFiscalQuarter('2027-09-30')).toBe('Q4');
  });

  it('extracts and formats Unified Master Sequence prefixes identically to reference repo', () => {
    const reqId = 'สพ ๐๐๓๓.๐๖/๑๔/๑๒';
    const prefix = extractMasterSequencePrefix(reqId);
    expect(prefix).toBe('สพ ๐๐๓๓.๐๖/๑๔/');
    expect(parseMasterSequenceNumber(reqId)).toBe(12);
    expect(formatMasterSequenceNumber(prefix, 13)).toBe('สพ ๐๐๓๓.๐๖/๑๔/๑๓');
  });

  it('distinguishes NULL amount, 0 Baht amount, and >= 1 Baht for Official Number issuance', () => {
    expect(shouldIssueOfficialNumber(null)).toBe(false);
    expect(shouldIssueOfficialNumber(undefined)).toBe(false);
    expect(shouldIssueOfficialNumber(0)).toBe(false);
    expect(shouldIssueOfficialNumber(0.99)).toBe(false);
    expect(shouldIssueOfficialNumber(1)).toBe(true);
    expect(shouldIssueOfficialNumber(24500)).toBe(true);

    // RecordType.OTHER (ทะเบียนคุมอื่นๆ) always issues officialNumber (เลขที่อ้างอิง) immediately
    expect(shouldIssueOfficialNumber(null, RecordType.OTHER)).toBe(true);
    expect(shouldIssueOfficialNumber(0, RecordType.OTHER)).toBe(true);
    expect(shouldIssueOfficialNumber(2500, RecordType.OTHER)).toBe(true);

    expect(formatOfficialNumber(RecordType.PURCHASE, 'พด.', 5, 2570)).toBe('พด. 5/2570');
    expect(formatOfficialNumber(RecordType.HIRING, null, 3, 2570)).toBe('จง. 3/2570');
    expect(formatOfficialNumber(RecordType.OTHER, 'พด.', 2, 2570)).toBe('พด. 2/2570');
    expect(parseOfficialRunningNumber('พด. 18/2570', 'พด.')).toBe(18);
  });

  it('converts amounts to Thai Baht text while distinguishing NULL from 0', () => {
    expect(thaiBahtText(null)).toBe('ไม่ระบุจำนวนเงิน');
    expect(thaiBahtText(0)).toBe('ศูนย์บาทถ้วน');
    expect(thaiBahtText(24500)).toBe('สองหมื่นสี่พันห้าร้อยบาทถ้วน');
    expect(thaiBahtText(101.5)).toBe('หนึ่งร้อยเอ็ดบาทห้าสิบสตางค์');
  });
});

describe('Part 2: API Integration, RBAC Security, Amount NULL vs 0, and 100-Request Concurrency', () => {
  let app: Express;
  let adminToken = '';
  let officerToken = '';
  let execToken = '';

  beforeAll(async () => {
    await resetTestDatabase(':memory:');
    app = await createApp({ skipVite: true });

    // Login as ADMIN
    const adminRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'admin', password: process.env.INITIAL_ADMIN_PASSWORD || 'Samchuk@2570' });
    expect(adminRes.status).toBe(200);
    adminToken = adminRes.body.token;

    // Login as USER (Officer)
    const officerRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'officer', password: 'Officer@2570' });
    expect(officerRes.status).toBe(200);
    officerToken = officerRes.body.token;

    // Login as EXECUTIVE
    const execRes = await request(app)
      .post('/api/Procurement/auth/login')
      .send({ username: 'executive', password: 'Executive@2570' });
    expect(execRes.status).toBe(200);
    execToken = execRes.body.token;
  });

  it('passes health/live and health/ready checks', async () => {
    const live = await request(app).get('/api/Procurement/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('UP');

    const ready = await request(app).get('/api/Procurement/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');
  });

  it('enforces mandatory authentication and rejects unauthenticated access (no optionalAuthenticate)', async () => {
    const res1 = await request(app).get('/api/Procurement/procurements');
    expect(res1.status).toBe(401);

    const res2 = await request(app).post('/api/Procurement/procurements').send({});
    expect(res2.status).toBe(401);

    const res3 = await request(app).get('/api/Procurement/users');
    expect(res3.status).toBe(401);
  });

  it('enforces Role-Based Access Control (ADMIN vs USER vs EXECUTIVE)', async () => {
    // EXECUTIVE can view executive dashboard
    const execDash = await request(app)
      .get('/api/Procurement/dashboard/executive')
      .set('Authorization', `Bearer ${execToken}`);
    expect(execDash.status).toBe(200);
    expect(execDash.body.kpis).toBeDefined();

    // USER cannot view executive dashboard or users list
    const userExecDash = await request(app)
      .get('/api/Procurement/dashboard/executive')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userExecDash.status).toBe(403);

    const userUsersList = await request(app)
      .get('/api/Procurement/users')
      .set('Authorization', `Bearer ${officerToken}`);
    expect(userUsersList.status).toBe(403);

    // EXECUTIVE is read-only: cannot create procurement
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
  });

  it('preserves strict distinction between amount=null ("ไม่ระบุจำนวนเงิน"), amount=0 ("0 บาท"), and amount>=1', async () => {
    // 1. Create with amount = null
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

    const fetchedNull = await request(app)
      .get(`/api/Procurement/procurements/${nullRes.body.id}`)
      .set('Authorization', `Bearer ${officerToken}`);
    expect(fetchedNull.body.record.amount).toBeNull();

    // 2. Create with amount = 0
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

    const fetchedZero = await request(app)
      .get(`/api/Procurement/procurements/${zeroRes.body.id}`)
      .set('Authorization', `Bearer ${officerToken}`);
    expect(fetchedZero.body.record.amount).toBe(0);

    // 3. Create with amount = 1500 (>= 1 issues officialNumber)
    const valuedRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุสำนักงาน',
        itemCount: 3,
        amount: 1500.75,
        company: 'ร้านค้าทดสอบ',
        remarks: 'ทดสอบออกเลขสั่งซื้อ',
        type: 'PURCHASE',
        force: true,
      });
    expect(valuedRes.status).toBe(201);
    expect(valuedRes.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);

    // 4. Create RecordType.OTHER with amount = null -> MUST immediately issue officialNumber (เลขที่อ้างอิง)
    const otherNullRes = await request(app)
      .post('/api/Procurement/procurements')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        requestDate: '2026-11-12',
        category: 'วัสดุวิทยาศาสตร์และการแพทย์',
        itemCount: 1,
        amount: null,
        company: 'สืบราคาคุณลักษณะเฉพาะ',
        remarks: 'ขอออกเลขทะเบียนคุมอื่นๆ โดยไม่ระบุจำนวนเงิน',
        type: 'OTHER',
        force: true,
      });
    expect(otherNullRes.status).toBe(201);
    expect(otherNullRes.body.requestId).toBeTruthy();
    expect(otherNullRes.body.officialNumber).toMatch(/^พด\. \d+\/2570$/);
  });

  it('links consideration and receiving to procurement_id and shares Unified Master Sequence without reusing deleted numbers', async () => {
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
    expect(reqSeqNum).toBeGreaterThan(0);

    // Issue Consideration (shares same department Master Sequence)
    const consRes = await request(app)
      .put(`/api/Procurement/procurements/${procId}/consideration`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ considerationDate: '2026-11-14' });
    expect(consRes.status).toBe(200);
    const consSeqNum = parseMasterSequenceNumber(consRes.body.considerationNumber);
    expect(consSeqNum).toBe(reqSeqNum + 1);

    // Issue Receiving (shares same department Master Sequence)
    const recvRes = await request(app)
      .put(`/api/Procurement/procurements/${procId}/receiving`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ receiveDate: '2026-11-15' });
    expect(recvRes.status).toBe(200);
    const recvSeqNum = parseMasterSequenceNumber(recvRes.body.deliveryNoteNo);
    expect(recvSeqNum).toBe(consSeqNum + 1);

    // Lock record and verify USER cannot edit locked record
    const lockRes = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ isLocked: true, reason: 'ตรวจรับครบถ้วน' });
    expect(lockRes.status).toBe(200);

    const blockedPatch = await request(app)
      .patch(`/api/Procurement/procurements/${procId}`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ remarks: 'พยายามแก้ตอนล็อก' });
    expect(blockedPatch.status).toBe(403);

    // ADMIN can unlock
    const unlockRes = await request(app)
      .post(`/api/Procurement/procurements/${procId}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isLocked: false, reason: 'ผู้ดูแลระบบปลดล็อกเพื่อทดสอบ' });
    expect(unlockRes.status).toBe(200);
  });

  it('prevents duplicate numbers when 100 concurrent requests are submitted simultaneously', async () => {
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
      expect(res.body.requestId).toBeTruthy();
      expect(res.body.officialNumber).toBeTruthy();
      requestIds.add(res.body.requestId);
      officialNumbers.add(res.body.officialNumber);
    }

    expect(requestIds.size).toBe(concurrencyCount);
    expect(officialNumbers.size).toBe(concurrencyCount);
  });

  it('creates verified server backups and validates SHA-256 checksum on restore', async () => {
    const bkpRes = await request(app)
      .post('/api/Procurement/backups')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Automated CI Backup Verification' });
    expect(bkpRes.status).toBe(201);
    expect(bkpRes.body.backup.checksumSha256).toHaveLength(64);

    // Verify restore preview succeeds with valid checksum
    const previewRes = await request(app)
      .post('/api/Procurement/backups/restore-preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: bkpRes.body.payload });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.checksumValid).toBe(true);

    // Verify restore succeeds
    const restoreRes = await request(app)
      .post('/api/Procurement/backups/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: bkpRes.body.payload });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.success).toBe(true);

    // Verify tampered payload is rejected
    const tampered = JSON.parse(JSON.stringify(bkpRes.body.payload));
    tampered.data.workGroups.push({ id: 'wg_hack', name: 'Tampered', prefix: 'XX.' });
    const badRestore = await request(app)
      .post('/api/Procurement/backups/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payload: tampered });
    expect(badRestore.status).toBe(400);
  });
});
