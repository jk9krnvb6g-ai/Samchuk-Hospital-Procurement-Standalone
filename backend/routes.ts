/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] ระบบจัดการเส้นทาง API และกฎการควบคุมสิทธิ์ (REST API Router & RBAC Controller)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้รวบรวม REST API Endpoints ทั้งหมดภายใต้เส้นทาง `/api/Procurement/*` แบ่งเป็น 9 หมวดหมู่:
 *   1. ระบบรักษาความปลอดภัย, Rate Limit, CAPTCHA และ RBAC Middleware (`requireAuth`, `requireRole`)
 *   2. ระบบยืนยันตัวตนและสมัครสมาชิก (`/auth/login`, `/auth/logout`, `/auth/me`, `/auth/register`)
 *   3. ระบบประมวลผลข้อมูล Dashboard ภาพรวม และ Executive Dashboard 4 ไตรมาส (`/dashboard/*`)
 *   4. ระบบจัดการทะเบียนคุมพัสดุหลัก PO, HO, OTHER (`/procurements/*`)
 *   5. ระบบบันทึกเลขรายงานขอซื้อ/จ้าง (ขั้นตอนที่ 2) และใบตรวจรับพัสดุ (ขั้นตอนที่ 3)
 *   6. ระบบจัดการข้อมูลหลัก: กลุ่มงาน (`/work-groups`), ฝ่าย/งาน (`/departments`), หมวดพัสดุ (`/categories`)
 *   7. ระบบจัดการบัญชีผู้ใช้งานและการอนุมัติสมาชิกใหม่ (`/users`, `/registrations/pending`)
 *   8. ระบบบันทึกประวัติการใช้งาน (`/audit-logs`) และการตั้งค่าระบบ (`/settings`)
 *   9. ระบบสำรองข้อมูลและกู้คืนข้อมูลพร้อมตรวจสอบรหัส SHA-256 Checksum (`/backups/*`)
 */

import express, { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  checkBackdatedChronologyTx,
  checkStepBackdatedChronologyTx,
  dbExecute,
  dbQuery,
  formatDbTimestamp,
  generateMasterSequenceTx,
  generateOfficialNumberTx,
  getActiveDbEngine,
  hasColumn,
  hasTable,
  normalizeDbDate,
  parseDbTimestamp,
  previewNextNumbersTx,
  validateDatabaseCompatibility,
  withTransaction,
} from './db';
import { logger } from './logger';
import {
  enqueueAndTriggerIndependentUpdate,
  fetchLatestGitHubRelease,
  getCurrentReleaseIdentity,
  getSystemManagementStatus,
  isUpdateJobCurrentlyRunning,
  readApprovedReleases,
  readSystemLogsTail,
  readUpdateHistory,
  readUpdateJobStatus,
  validateBoundedUpdatePayload,
  verifyReleaseIntegrity,
} from './systemUpdater';
import {
  extractMasterSequencePrefix,
  getFiscalQuarter,
  getFiscalYear,
  isValidIsoDateString,
  parseMasterSequenceNumber,
  parseOfficialRunningNumber,
  shouldIssueOfficialNumber,
} from '../src/shared/numbering';
import {
  AuditAction,
  AuditFieldChange,
  BackdateWarningDetails,
  ProcurementRecord,
  ProcurementState,
  RecordType,
  UserRole,
} from '../src/types';

export interface AuthenticatedUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: UserRole;
  departmentId: string;
  status: string;
  tokenHash: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

const router = express.Router();

// ============================================================================
// Security: Secret Management, Rate Limiting & Legacy Fallback Stores
// ============================================================================

interface MemorySessionEntry {
  token_hash: string;
  user_id: string;
  expires_at: number;
  created_at: number;
  revoked_at: number | null;
  ip_address: string;
  user_agent: string;
}

/**
 * In-memory session & settings fallback store สำหรับกรณีที่ฐานข้อมูลเดิมมีเฉพาะ 8 ตารางหลัก
 * (ยังไม่ได้รัน SQL สร้างตารางเสริม `sessions` หรือ `app_settings`)
 */
const legacyMemorySessions = new Map<string, MemorySessionEntry>();
const legacyMemorySettings = new Map<string, string>([
  ['hospital_name', 'โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี'],
  ['default_request_prefix', 'สพ ๐๐๓๓.๐๖/๑๔/'],
  ['allow_null_amount_types', 'PURCHASE,HIRING,OTHER'],
  ['permanent_delete_policy', 'ADMIN_MULTI_STEP_ONLY'],
]);

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production') {
    if (!envSecret || envSecret.length < 16 || envSecret.includes('CHANGE_ME')) {
      throw new Error(
        '[SECURITY FAIL-CLOSED] SESSION_SECRET must be set to a strong secret (>=16 chars) in production.'
      );
    }
    return envSecret;
  }
  return envSecret || 'dev_samchuk_standalone_test_hmac_secret_2570';
}

const loginRateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const windowMs = 60_000; // 1 minute
  const maxAttempts = 25;
  const entry = loginRateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    loginRateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
    return { allowed: true };
  }
  entry.count += 1;
  if (entry.count > maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((entry.resetAt - now) / 1000),
    };
  }
  return { allowed: true };
}

function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

function verifyPasswordHash(plainPassword: string, storedHash: string): boolean {
  if (!plainPassword || !storedHash) return false;
  if (
    storedHash.startsWith('$2a$') ||
    storedHash.startsWith('$2b$') ||
    storedHash.startsWith('$2y$')
  ) {
    return bcrypt.compareSync(plainPassword, storedHash);
  }
  const a = Buffer.from(plainPassword);
  const b = Buffer.from(storedHash);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * P0-02: Safe Cross-Database JSON Column Parser (MySQL 8.0 / MariaDB 10.11 JSON/LONGTEXT vs SQLite TEXT)
 */
export function safeParseJsonColumn<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) {
    return fallback;
  }
  if (typeof raw === 'object') {
    if (Buffer.isBuffer(raw)) {
      const str = raw.toString('utf8').trim();
      if (!str) return fallback;
      try {
        const parsed = JSON.parse(str);
        return (parsed ?? fallback) as T;
      } catch (err: any) {
        console.warn(`[JSON_PARSE_WARN] Malformed JSON Buffer column: ${err?.message || err}`);
        return fallback;
      }
    }
    if (Array.isArray(fallback)) {
      return (Array.isArray(raw) ? raw : fallback) as T;
    }
    return raw as T;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return fallback;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed === null || parsed === undefined) {
        return fallback;
      }
      if (Array.isArray(fallback) && !Array.isArray(parsed)) {
        return fallback;
      }
      return parsed as T;
    } catch (err: any) {
      console.warn(`[JSON_PARSE_WARN] Malformed JSON string column: ${err?.message || err}`);
      return fallback;
    }
  }
  return fallback;
}

async function writeAuditLog(params: {
  userId: string;
  userName: string;
  action: AuditAction;
  recordId?: string | null;
  requestId?: string | null;
  details: string;
  changes?: AuditFieldChange[];
}): Promise<void> {
  const id = `audit_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
  const now = Date.now();
  await dbExecute(
    `INSERT INTO audit_logs (
      id, timestamp, user_id, user_name, action, record_id, request_id, details, changes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      formatDbTimestamp('audit_logs', 'timestamp', now),
      params.userId,
      params.userName,
      params.action,
      params.recordId || null,
      params.requestId || null,
      params.details,
      JSON.stringify(params.changes || []),
    ]
  );
}

// ============================================================================
// Mandatory Authentication & Role-Based Access Control Middleware
// ============================================================================

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        success: false,
        code: 'AUTH_REQUIRED',
        message: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Authentication Required)',
      });
      return;
    }

    const rawToken = authHeader.slice(7).trim();
    if (!rawToken) {
      res.status(401).json({
        success: false,
        code: 'INVALID_TOKEN',
        message: 'ไม่พบ Token สำหรับยืนยันตัวตน',
      });
      return;
    }

    const tokenHash = hashToken(rawToken);
    const now = Date.now();

    let sessionUserId: string | null = null;
    let sessionExpiresAt = 0;
    let sessionRevokedAt: number | null = null;

    if (hasTable('sessions')) {
      const sessionRows = await dbQuery<{
        token_hash: string;
        user_id: string;
        expires_at: number | string;
        revoked_at: number | string | null;
      }>(
        `SELECT token_hash, user_id, expires_at, revoked_at
         FROM sessions WHERE token_hash = ?`,
        [tokenHash]
      );
      if (sessionRows.length > 0) {
        sessionUserId = sessionRows[0].user_id;
        sessionExpiresAt = parseDbTimestamp(sessionRows[0].expires_at);
        sessionRevokedAt =
          sessionRows[0].revoked_at !== null && sessionRows[0].revoked_at !== undefined
            ? parseDbTimestamp(sessionRows[0].revoked_at) || 1
            : null;
      }
    } else {
      const memSession = legacyMemorySessions.get(tokenHash);
      if (memSession) {
        sessionUserId = memSession.user_id;
        sessionExpiresAt = memSession.expires_at;
        sessionRevokedAt = memSession.revoked_at;
      }
    }

    if (
      !sessionUserId ||
      sessionRevokedAt !== null ||
      sessionExpiresAt <= now
    ) {
      res.status(401).json({
        success: false,
        code: 'SESSION_EXPIRED',
        message: 'เซสชันหมดอายุหรือถูกยกเลิกแล้ว กรุณาเข้าสู่ระบบใหม่',
      });
      return;
    }

    const userRows = await dbQuery<{
      id: string;
      username: string;
      name: string;
      email?: string;
      role: UserRole;
      department_id: string;
      status: string;
    }>(
      `SELECT * FROM users WHERE id = ?`,
      [sessionUserId]
    );

    const rawUserStatus = userRows[0]?.status ? String(userRows[0].status).toUpperCase() : 'ACTIVE';
    const userStatus = rawUserStatus === 'APPROVED' ? 'ACTIVE' : rawUserStatus;
    if (userRows.length === 0 || userStatus !== 'ACTIVE') {
      res.status(403).json({
        success: false,
        code: 'ACCOUNT_INACTIVE',
        message: 'บัญชีผู้ใช้งานไม่ได้อยู่ในสถานะเปิดใช้งาน (ACTIVE)',
      });
      return;
    }

    const u = userRows[0];
    req.user = {
      id: u.id,
      username: u.username,
      name: u.name,
      email: u.email || '',
      role: (u.role || 'USER') as UserRole,
      departmentId: u.department_id || '',
      status: userStatus,
      tokenHash,
    };
    next();
  } catch (err: any) {
    res.status(500).json({
      success: false,
      code: 'AUTH_ERROR',
      message: 'เกิดข้อผิดพลาดในการตรวจสอบสิทธิ์ผู้ใช้งาน',
    });
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        code: 'AUTH_REQUIRED',
        message: 'กรุณาเข้าสู่ระบบก่อนใช้งาน',
      });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        code: 'FORBIDDEN_ROLE',
        message: `สิทธิ์การใช้งานไม่เพียงพอ (ต้องการสิทธิ์: ${allowedRoles.join(' หรือ ')})`,
      });
      return;
    }
    next();
  };
}

// ============================================================================
// Helper: Hydrate Procurement Records with Linked Consideration, Receiving & State
// ============================================================================

function computeProcurementState(
  isDeleted: boolean,
  isLocked: boolean,
  hasConsideration: boolean,
  hasReceiving: boolean
): ProcurementState {
  if (isDeleted) return 'DELETED';
  if (isLocked) return 'LOCKED';
  if (hasReceiving) return 'RECEIVED';
  if (hasConsideration) return 'PENDING_RECEIVING';
  return 'PENDING_CONSIDERATION';
}

async function fetchHydratedProcurements(options?: {
  includeDeleted?: boolean;
  onlyDeleted?: boolean;
  user?: AuthenticatedUser;
}): Promise<ProcurementRecord[]> {
  const [procRows, consRows, recvRows, deptRows, wgRows, userRows] = await Promise.all([
    dbQuery(`SELECT * FROM procurements`),
    dbQuery(`SELECT * FROM considerations`),
    dbQuery(`SELECT * FROM receivings`),
    dbQuery(`SELECT * FROM departments`),
    dbQuery(`SELECT * FROM work_groups`),
    dbQuery(`SELECT id, name, department_id FROM users`),
  ]);

  // รองรับทั้งการจับคู่ด้วย procurement_id และการจับคู่ย้อนหลังด้วย request_id (กรณีข้อมูล Legacy ที่ procurement_id เป็น NULL)
  const consByProcId = new Map<string, any>();
  const consByReqId = new Map<string, any>();
  for (const c of consRows) {
    if (c.procurement_id) consByProcId.set(c.procurement_id, c);
    if (c.request_id && !consByReqId.has(c.request_id)) consByReqId.set(c.request_id, c);
  }

  const recvByProcId = new Map<string, any>();
  const recvByReqId = new Map<string, any>();
  for (const r of recvRows) {
    if (r.procurement_id) recvByProcId.set(r.procurement_id, r);
    if (r.request_id && !recvByReqId.has(r.request_id)) recvByReqId.set(r.request_id, r);
  }

  const deptMap = new Map<string, any>();
  for (const d of deptRows) deptMap.set(d.id, d);

  const wgMap = new Map<string, any>();
  for (const w of wgRows) wgMap.set(w.id, w);

  const userMap = new Map<string, any>();
  for (const u of userRows) userMap.set(u.id, u);

  let records: ProcurementRecord[] = procRows.map((p) => {
    const isDeleted = Boolean(Number(p.is_deleted ?? 0));
    const isLocked = Boolean(Number(p.is_locked ?? 0));
    const cons = consByProcId.get(p.id) || (p.request_id ? consByReqId.get(p.request_id) : null) || null;
    const recv = recvByProcId.get(p.id) || (p.request_id ? recvByReqId.get(p.request_id) : null) || null;
    const dept = deptMap.get(p.department_id);
    const wg = dept ? wgMap.get(dept.work_group_id) : null;
    const creator = userMap.get(p.created_by);
    const cleanReqDate = normalizeDbDate(p.request_date);

    const parsedAmount =
      p.amount === null || p.amount === undefined || p.amount === ''
        ? null
        : Number(p.amount);

    const hasCons = Boolean(
      cons && cons.consideration_number && String(cons.consideration_number).trim() !== '-'
    );
    const hasRecv = Boolean(
      recv && recv.delivery_note_no && String(recv.delivery_note_no).trim() !== '-'
    );

    const createdAtMs = parseDbTimestamp(p.created_at);
    const updatedAtMs = parseDbTimestamp(p.updated_at) || createdAtMs;

    return {
      id: p.id,
      requestId: p.request_id || '',
      requestDate: cleanReqDate,
      fiscalYear: Number(p.fiscal_year || getFiscalYear(cleanReqDate)),
      category: p.category || '',
      itemCount: Number(p.item_count ?? 1),
      amount: parsedAmount,
      company: p.company || '',
      remarks: p.remarks || '',
      officialNumber: p.official_number || null,
      type: (p.type as RecordType) || RecordType.PURCHASE,
      departmentId: p.department_id || '',
      createdBy: p.created_by || '',
      createdByName: creator?.name || p.created_by || 'ไม่ระบุ',
      departmentName: dept?.name || 'ไม่ระบุฝ่าย',
      workGroupId: dept?.work_group_id || '',
      workGroupName: wg?.name || 'ไม่ระบุกลุ่มงาน',
      createdAt: createdAtMs,
      updatedAt: updatedAtMs,
      isDeleted,
      deletedAt: p.deleted_at ? parseDbTimestamp(p.deleted_at) : null,
      deletedBy: p.deleted_by || null,
      deleteReason: p.delete_reason || null,
      isLocked,
      lockedAt: p.locked_at ? parseDbTimestamp(p.locked_at) : null,
      lockedBy: p.locked_by || null,
      lockReason: p.lock_reason || null,
      consideration: cons
        ? {
            id: cons.id,
            procurementId: cons.procurement_id || p.id,
            requestId: cons.request_id || p.request_id,
            considerationNumber: cons.consideration_number,
            considerationDate: normalizeDbDate(cons.consideration_date),
            createdBy: cons.created_by || p.created_by || '',
            createdAt: parseDbTimestamp(cons.created_at) || createdAtMs,
            updatedAt: parseDbTimestamp(cons.updated_at) || createdAtMs,
          }
        : null,
      receiving: recv
        ? {
            id: recv.id,
            procurementId: recv.procurement_id || p.id,
            requestId: recv.request_id || p.request_id,
            deliveryNoteNo: recv.delivery_note_no,
            receiveDate: normalizeDbDate(recv.receive_date),
            createdBy: recv.created_by || p.created_by || '',
            createdAt: parseDbTimestamp(recv.created_at) || createdAtMs,
            updatedAt: parseDbTimestamp(recv.updated_at) || createdAtMs,
          }
        : null,
      state: computeProcurementState(isDeleted, isLocked, hasCons, hasRecv),
    };
  });

  if (options?.onlyDeleted) {
    records = records.filter((r) => r.isDeleted);
  } else if (!options?.includeDeleted) {
    records = records.filter((r) => !r.isDeleted);
  }

  // Enforce Role-Based Department / WorkGroup Visibility on Backend
  if (options?.user && options.user.role === 'USER') {
    const userDept = deptMap.get(options.user.departmentId);
    const userWgId = userDept?.work_group_id;
    records = records.filter((r) => {
      if (r.createdBy === options.user!.id) return true;
      if (r.departmentId && r.departmentId === options.user!.departmentId) return true;
      if (userWgId && r.workGroupId && r.workGroupId === userWgId) return true;
      return false;
    });
  }

  // Compute chronology warnings per work group, type, and fiscal year
  const activeWithOfficial = records.filter((r) => !r.isDeleted && r.officialNumber);
  for (const rec of activeWithOfficial) {
    const recNum = parseOfficialRunningNumber(rec.officialNumber);
    const recTime = new Date(rec.requestDate).getTime();
    rec.hasChronologyWarning = activeWithOfficial.some((other) => {
      if (
        other.id === rec.id ||
        other.type !== rec.type ||
        other.fiscalYear !== rec.fiscalYear ||
        other.workGroupId !== rec.workGroupId
      ) {
        return false;
      }
      const otherNum = parseOfficialRunningNumber(other.officialNumber);
      const otherTime = new Date(other.requestDate).getTime();
      return otherNum < recNum && otherTime > recTime;
    });
  }

  // Sort by numeric Master Sequence (descending) then createdAt (descending)
  records.sort((a, b) => {
    if (b.fiscalYear !== a.fiscalYear) return b.fiscalYear - a.fiscalYear;
    const seqA = parseMasterSequenceNumber(a.requestId);
    const seqB = parseMasterSequenceNumber(b.requestId);
    if (seqB !== seqA) return seqB - seqA;
    return b.createdAt - a.createdAt;
  });

  return records;
}

// ============================================================================
// 1. Health, Readiness & Version Endpoints (Phase 11 — Application Monitoring)
//    - /health/live    : ตรวจสอบสถานะโปรเซสของแอปพลิเคชัน (HTTP 200)
//    - /health/ready   : ตรวจสอบการเชื่อมต่อฐานข้อมูลและความเข้ากันได้ของ Schema (HTTP 200 หรือ 503)
//    - /health/version : ตรวจสอบเวอร์ชันของระบบ, Build Version, Git Commit และ Timestamp
// ============================================================================

export interface FrontendBuildArtifactReport {
  valid: boolean;
  indexExists: boolean;
  referencedAssets: string[];
  missingAssets: string[];
  error?: string;
}

/**
 * ตรวจสอบว่าไฟล์ dist/index.html และไฟล์ JavaScript / CSS Assets ที่อ้างอิงอยู่มีอยู่จริงบนดิสก์ (P0-07)
 * ห้ามส่ง Empty HTML พร้อม HTTP 200 เพื่อให้ Health Check ผ่านโดยไม่มี Build จริง
 */
export function verifyFrontendBuildArtifacts(
  customDistDir?: string,
  requireAssets = process.env.NODE_ENV === 'production'
): FrontendBuildArtifactReport {
  const distDir = customDistDir || path.join(process.cwd(), 'dist');
  const indexHtmlPath = path.join(distDir, 'index.html');

  if (!fs.existsSync(indexHtmlPath)) {
    return {
      valid: false,
      indexExists: false,
      referencedAssets: [],
      missingAssets: [],
      error: `Missing dist/index.html at ${indexHtmlPath}`,
    };
  }

  let html = '';
  try {
    html = fs.readFileSync(indexHtmlPath, 'utf8');
  } catch (err: any) {
    return {
      valid: false,
      indexExists: false,
      referencedAssets: [],
      missingAssets: [],
      error: `Unable to read dist/index.html: ${err?.message || 'read error'}`,
    };
  }

  const assetRegex =
    /<(?:script\b[^>]*?\bsrc|link\b[^>]*?\brel=["']stylesheet["'][^>]*?\bhref|link\b[^>]*?\bhref=["'][^"']+\.css["'])=["']([^"']+)["']/gi;
  const scriptSrcRegex = /<script\b[^>]*?\bsrc=["']([^"']+)["']/gi;
  const cssHrefRegex = /<link\b[^>]*?\bhref=["']([^"']+\.css(?:\?[^"']*)?)["']/gi;

  const rawRefs = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = scriptSrcRegex.exec(html)) !== null) {
    if (m[1]) rawRefs.add(m[1]);
  }
  while ((m = cssHrefRegex.exec(html)) !== null) {
    if (m[1]) rawRefs.add(m[1]);
  }
  while ((m = assetRegex.exec(html)) !== null) {
    if (m[1]) rawRefs.add(m[1]);
  }

  const referencedAssets: string[] = [];
  const missingAssets: string[] = [];
  const feBase = (process.env.FRONTEND_BASE_PATH || '/Procurement/').replace(/\/+$/, '');

  for (const ref of rawRefs) {
    if (/^(https?:)?\/\//i.test(ref) || ref.startsWith('data:')) continue;
    const cleanRef = ref.split('?')[0].split('#')[0];
    referencedAssets.push(cleanRef);

    let relPath = cleanRef;
    if (feBase && relPath.toLowerCase().startsWith(feBase.toLowerCase() + '/')) {
      relPath = relPath.slice(feBase.length + 1);
    } else if (relPath.toLowerCase().startsWith('/procurement/')) {
      relPath = relPath.slice('/procurement/'.length);
    } else if (relPath.startsWith('/')) {
      relPath = relPath.slice(1);
    } else if (relPath.startsWith('./')) {
      relPath = relPath.slice(2);
    }

    const resolvedAsset = path.resolve(distDir, relPath);
    if (
      !resolvedAsset.startsWith(path.resolve(distDir)) ||
      !fs.existsSync(resolvedAsset)
    ) {
      missingAssets.push(cleanRef);
    }
  }

  if (requireAssets && referencedAssets.length === 0) {
    return {
      valid: false,
      indexExists: true,
      referencedAssets,
      missingAssets,
      error: 'dist/index.html does not reference any compiled JS/CSS assets.',
    };
  }

  if (missingAssets.length > 0) {
    return {
      valid: false,
      indexExists: true,
      referencedAssets,
      missingAssets,
      error: `Missing referenced frontend asset files in dist/: ${missingAssets.join(', ')}`,
    };
  }

  return {
    valid: true,
    indexExists: true,
    referencedAssets,
    missingAssets: [],
  };
}

function resolveReleaseIdentity(): {
  gitCommit: string;
  buildVersion: string;
  buildTimestamp: string;
} {
  let gitCommit = process.env.GIT_COMMIT || '';
  let buildVersion = process.env.BUILD_VERSION || '';
  let buildTimestamp = process.env.BUILD_TIMESTAMP || '';

  const metaPath = path.join(process.cwd(), 'release_metadata.json');
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (!gitCommit && meta.gitCommit) gitCommit = String(meta.gitCommit);
      if (!buildVersion && meta.buildVersion) buildVersion = String(meta.buildVersion);
      if (!buildTimestamp && (meta.deployedAt || meta.backedUpAt)) {
        buildTimestamp = String(meta.deployedAt || meta.backedUpAt);
      }
    } catch {
      // ignore metadata parse error
    }
  }

  return {
    gitCommit: gitCommit || 'production-hardening-v1.1',
    buildVersion: buildVersion || '2.0.0-production-fix-v1.1',
    buildTimestamp: buildTimestamp || '2026-11-28T00:00:00.000Z',
  };
}

router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'UP',
    service: 'ProcurementStandalone',
    engine: getActiveDbEngine(),
    standalone: true,
    timestamp: new Date().toISOString(),
  });
});

router.get('/health/live', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'UP',
    healthy: true,
    service: 'ProcurementStandalone',
    displayName: 'Samchuk Hospital Procurement Standalone Service',
    pid: process.pid,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

router.get('/health/ready', async (_req: Request, res: Response) => {
  try {
    const isProd = process.env.NODE_ENV === 'production';
    const engine = getActiveDbEngine();
    await dbQuery(`SELECT 1 AS ok`);
    const compat = await validateDatabaseCompatibility();
    const feCheck = verifyFrontendBuildArtifacts(undefined, isProd);
    const engineValid = !isProd || engine === 'mysql';
    const frontendReady = isProd ? feCheck.valid : true;

    if (!compat.compatible || !engineValid || !frontendReady) {
      res.status(503).json({
        status: 'NOT_READY',
        healthy: false,
        service: 'ProcurementStandalone',
        databaseConnected: true,
        databaseEngine: engine,
        schemaCompatible: compat.compatible,
        legacyCompatibleMode: compat.legacyCompatibleMode ?? false,
        transactionCompatible: compat.transactionCompatible,
        sequenceCompositePkValid: compat.sequenceCompositePkValid,
        criticalBlockersCount: compat.criticalBlockers.length,
        warningsCount: compat.warnings.length,
        frontendReady: feCheck.valid,
        frontendReferencedAssets: feCheck.referencedAssets,
        missingFrontendAssets: feCheck.missingAssets,
        pid: process.pid,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    res.status(200).json({
      status: 'READY',
      healthy: true,
      service: 'ProcurementStandalone',
      databaseConnected: true,
      databaseEngine: engine,
      schemaCompatible: true,
      legacyCompatibleMode: compat.legacyCompatibleMode ?? false,
      transactionCompatible: compat.transactionCompatible,
      sequenceCompositePkValid: compat.sequenceCompositePkValid,
      criticalBlockersCount: 0,
      warningsCount: compat.warnings.length,
      frontendReady: feCheck.valid,
      frontendReferencedAssets: feCheck.referencedAssets,
      pid: process.pid,
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      status: 'NOT_READY',
      healthy: false,
      service: 'ProcurementStandalone',
      databaseConnected: false,
      schemaCompatible: false,
      error: 'Database connectivity or readiness check failed',
      timestamp: new Date().toISOString(),
    });
  }
});

router.get('/health/version', (_req: Request, res: Response) => {
  const identity = resolveReleaseIdentity();
  const feCheck = verifyFrontendBuildArtifacts(undefined, false);
  res.status(200).json({
    status: 'OK',
    service: 'ProcurementStandalone',
    applicationVersion: process.env.APP_VERSION || '2.0.0',
    buildVersion: identity.buildVersion,
    gitCommit: identity.gitCommit,
    buildTimestamp: identity.buildTimestamp,
    nodeVersion: process.version,
    databaseEngine: getActiveDbEngine(),
    frontendBasePath: process.env.FRONTEND_BASE_PATH || '/Procurement/',
    apiBasePath: process.env.API_BASE_PATH || '/api/Procurement',
    frontendAssetsValid: feCheck.valid,
    referencedAssetsCount: feCheck.referencedAssets.length,
    pid: process.pid,
    timestamp: new Date().toISOString(),
  });
});

// ============================================================================
// 2. Authentication & Session Endpoints (/auth/*)
// ============================================================================

router.post('/auth/login', async (req: Request, res: Response) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = checkLoginRateLimit(clientIp);
  if (!rate.allowed) {
    res.status(429).json({
      success: false,
      message: `พยายามเข้าสู่ระบบเกินจำนวนครั้งที่กำหนด กรุณารอ ${rate.retryAfterSec} วินาที`,
    });
    return;
  }

  const { username, password } = req.body || {};
  if (!username || !password) {
    res.status(400).json({
      success: false,
      message: 'กรุณากรอกชื่อผู้ใช้งานและรหัสผ่านให้ครบถ้วน',
    });
    return;
  }

  try {
    const rows = await dbQuery<any>(
      `SELECT * FROM users WHERE LOWER(username) = LOWER(?)`,
      [String(username).trim()]
    );

    if (rows.length === 0) {
      res.status(401).json({
        success: false,
        message: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง',
      });
      return;
    }

    const user = rows[0];
    const userStatus = user.status ? String(user.status).toUpperCase() : 'ACTIVE';

    if (userStatus === 'PENDING') {
      res.status(403).json({
        success: false,
        message: 'บัญชีของท่านอยู่ระหว่างรอผู้ดูแลระบบ (ADMIN) อนุมัติสิทธิ์การเข้าใช้งาน',
      });
      return;
    }

    if (userStatus === 'SUSPENDED') {
      res.status(403).json({
        success: false,
        message: 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบงานพัสดุ',
      });
      return;
    }

    const validPassword = verifyPasswordHash(String(password), user.password);
    if (!validPassword) {
      await writeAuditLog({
        userId: user.id,
        userName: user.name,
        action: 'SECURITY_ALERT',
        details: `พยายามเข้าสู่ระบบไม่สำเร็จ (รหัสผ่านไม่ถูกต้อง) สำหรับผู้ใช้ @${user.username}`,
      });
      res.status(401).json({
        success: false,
        message: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง',
      });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const ttlHours = Number(process.env.SESSION_TTL_HOURS || 8);
    const now = Date.now();
    const expiresAt = now + ttlHours * 3600_000;
    const ipSlice = clientIp.slice(0, 60);
    const uaSlice = String(req.headers['user-agent'] || '').slice(0, 250);

    if (hasTable('sessions')) {
      await dbExecute(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, revoked_at, ip_address, user_agent)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`,
        [
          tokenHash,
          user.id,
          formatDbTimestamp('sessions', 'expires_at', expiresAt),
          formatDbTimestamp('sessions', 'created_at', now),
          ipSlice,
          uaSlice,
        ]
      );
    } else {
      legacyMemorySessions.set(tokenHash, {
        token_hash: tokenHash,
        user_id: user.id,
        expires_at: expiresAt,
        created_at: now,
        revoked_at: null,
        ip_address: ipSlice,
        user_agent: uaSlice,
      });
    }

    await writeAuditLog({
      userId: user.id,
      userName: user.name,
      action: 'LOGIN',
      details: `เข้าสู่ระบบสำเร็จ (${user.role || 'USER'})`,
    });

    res.json({
      success: true,
      token: rawToken,
      expiresAt,
      user: {
        id: user.id,
        username: user.username,
        name: user.name,
        email: user.email || '',
        role: user.role || 'USER',
        departmentId: user.department_id || '',
        status: userStatus,
        providerId: user.provider_id ?? null,
        position: user.position ?? null,
        licenseNo: user.license_no ?? null,
        createdAt: parseDbTimestamp(user.created_at),
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: 'เกิดข้อผิดพลาดในการเข้าสู่ระบบ',
    });
  }
});

router.post('/auth/logout', requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.user) {
      const now = Date.now();
      if (hasTable('sessions')) {
        await dbExecute(
          `UPDATE sessions SET revoked_at = ? WHERE token_hash = ?`,
          [formatDbTimestamp('sessions', 'revoked_at', now), req.user.tokenHash]
        );
      } else {
        const mem = legacyMemorySessions.get(req.user.tokenHash);
        if (mem) {
          mem.revoked_at = now;
        }
      }
      await writeAuditLog({
        userId: req.user.id,
        userName: req.user.name,
        action: 'LOGOUT',
        details: 'ออกจากระบบและยกเลิกเซสชันเรียบร้อย',
      });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดในการออกจากระบบ' });
  }
});

router.get('/auth/me', requireAuth, async (req: Request, res: Response) => {
  const userRows = await dbQuery<any>(
    `SELECT * FROM users WHERE id = ?`,
    [req.user!.id]
  );
  const u = userRows[0];
  res.json({
    success: true,
    user: {
      id: u.id,
      username: u.username,
      name: u.name,
      email: u.email || '',
      role: u.role || 'USER',
      departmentId: u.department_id || '',
      status: u.status ? String(u.status).toUpperCase() : 'ACTIVE',
      providerId: u.provider_id ?? null,
      position: u.position ?? null,
      licenseNo: u.license_no ?? null,
      createdAt: parseDbTimestamp(u.created_at),
    },
  });
});

router.post('/auth/verify-password', requireAuth, async (req: Request, res: Response) => {
  const { password } = req.body || {};
  if (!password) {
    res.status(400).json({ success: false, message: 'กรุณากรอกรหัสผ่านเพื่อปลดล็อกหน้าจอ' });
    return;
  }
  const rows = await dbQuery<{ password: string }>(
    `SELECT password FROM users WHERE id = ?`,
    [req.user!.id]
  );
  if (rows.length === 0 || !verifyPasswordHash(String(password), rows[0].password)) {
    res.status(401).json({ success: false, message: 'รหัสผ่านไม่ถูกต้อง' });
    return;
  }
  res.json({ success: true });
});

router.post('/auth/register', async (req: Request, res: Response) => {
  const { username, password, name, email, departmentId, position, providerId, licenseNo } =
    req.body || {};

  if (!username || !password || !name || !departmentId) {
    res.status(400).json({
      success: false,
      message: 'กรุณากรอกชื่อผู้ใช้ รหัสผ่าน ชื่อ-นามสกุล และหน่วยงานสังกัดให้ครบถ้วน',
    });
    return;
  }

  if (String(password).trim().length < 6) {
    res.status(400).json({
      success: false,
      message: 'รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร',
    });
    return;
  }

  try {
    const existing = await dbQuery<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(username) = LOWER(?)`,
      [String(username).trim()]
    );
    if (existing.length > 0) {
      res.status(409).json({
        success: false,
        message: 'ชื่อผู้ใช้งาน (Username) นี้มีอยู่ในระบบแล้ว',
      });
      return;
    }

    const newId = `usr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const hashed = bcrypt.hashSync(String(password).trim(), 10);
    const now = Date.now();

    const cols = ['id', 'username', 'password', 'name', 'role', 'department_id', 'status'];
    const vals: any[] = [
      newId,
      String(username).trim(),
      hashed,
      String(name).trim(),
      'USER',
      String(departmentId),
      'PENDING',
    ];

    if (hasColumn('users', 'email')) {
      cols.push('email');
      vals.push(email ? String(email).trim() : '');
    }

    if (hasColumn('users', 'provider_id')) {
      cols.push('provider_id');
      vals.push(providerId ? String(providerId).trim() : null);
    }
    if (hasColumn('users', 'position')) {
      cols.push('position');
      vals.push(position ? String(position).trim() : null);
    }
    if (hasColumn('users', 'license_no')) {
      cols.push('license_no');
      vals.push(licenseNo ? String(licenseNo).trim() : null);
    }
    if (hasColumn('users', 'created_at')) {
      cols.push('created_at');
      vals.push(formatDbTimestamp('users', 'created_at', now));
    }
    if (hasColumn('users', 'updated_at')) {
      cols.push('updated_at');
      vals.push(formatDbTimestamp('users', 'updated_at', now));
    }

    await dbExecute(
      `INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      vals
    );

    await writeAuditLog({
      userId: newId,
      userName: String(name).trim(),
      action: 'REGISTER',
      recordId: newId,
      details: `ลงทะเบียนขอสิทธิ์เข้าใช้งานใหม่ (@${String(username).trim()}) สถานะ PENDING รอผู้ดูแลระบบอนุมัติ`,
    });

    res.status(201).json({
      success: true,
      message: 'ส่งคำขอสมัครสมาชิกเรียบร้อยแล้ว กรุณารอผู้ดูแลระบบ (ADMIN) อนุมัติสิทธิ์การเข้าใช้งาน',
      userId: newId,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: 'เกิดข้อผิดพลาดในการสมัครสมาชิก',
    });
  }
});

// Public lookup of active departments for the registration form
router.get('/auth/public-departments', async (_req: Request, res: Response) => {
  const [depts, wgs] = await Promise.all([
    dbQuery(`SELECT * FROM departments ORDER BY id`),
    dbQuery(`SELECT * FROM work_groups ORDER BY id`),
  ]);
  const activeDepts = depts.filter(
    (d) => d.is_active === null || d.is_active === undefined || Number(d.is_active) === 1
  );
  const activeWgs = wgs.filter(
    (w) => w.is_active === null || w.is_active === undefined || Number(w.is_active) === 1
  );
  res.json({
    departments: activeDepts.map((d) => ({
      id: d.id,
      name: d.name,
      workGroupId: d.work_group_id,
    })),
    workGroups: activeWgs.map((w) => ({
      id: w.id,
      name: w.name,
      prefix: w.prefix,
    })),
  });
});

// ============================================================================
// 3. ระบบประมวลผล Dashboard ภาพรวม และ Executive Dashboard (/dashboard/*)
//    - คำนวณยอดรวมในหน่วยสตางค์ (Cents) เพื่อป้องกันปัญหาทศนิยมคลาดเคลื่อน (Floating-Point Error)
//    - แยกแยะรายการที่ไม่ระบุจำนวนเงิน (NULL) ออกจากรายการ 0.00 บาทอย่างชัดเจน
// ============================================================================

router.get('/dashboard/summary', requireAuth, async (req: Request, res: Response) => {
  try {
    const allRecords = await fetchHydratedProcurements({
      includeDeleted: false,
      user: req.user,
    });

    const currentFy = getFiscalYear();
    const yearsSet = new Set<number>([currentFy]);
    for (const r of allRecords) {
      yearsSet.add(r.fiscalYear);
    }
    const availableFiscalYears = Array.from(yearsSet).sort((a, b) => b - a);

    const requestedFy = req.query.fiscalYear
      ? Number(req.query.fiscalYear)
      : currentFy;
    const workGroupId = req.query.workGroupId ? String(req.query.workGroupId) : 'ALL';
    const departmentId = req.query.departmentId ? String(req.query.departmentId) : 'ALL';

    const filtered = allRecords.filter((r) => {
      if (requestedFy && r.fiscalYear !== requestedFy) return false;
      if (workGroupId !== 'ALL' && r.workGroupId !== workGroupId) return false;
      if (departmentId !== 'ALL' && r.departmentId !== departmentId) return false;
      return true;
    });

    const computeBucket = (items: ProcurementRecord[]) => {
      let knownAmountCents = 0;
      let unvaluedCount = 0;
      let zeroAmountCount = 0;
      let pendingConsiderationCount = 0;
      let pendingReceivingCount = 0;
      let receivedCount = 0;

      for (const item of items) {
        if (item.amount === null || item.amount === undefined) {
          unvaluedCount += 1;
        } else if (Number(item.amount) === 0) {
          zeroAmountCount += 1;
        } else {
          knownAmountCents += Math.round(Number(item.amount) * 100);
        }

        const hasCons = Boolean(item.consideration?.considerationNumber);
        const hasRecv = Boolean(item.receiving?.deliveryNoteNo);
        if (hasRecv) receivedCount += 1;
        else if (hasCons) pendingReceivingCount += 1;
        else pendingConsiderationCount += 1;
      }

      return {
        totalCount: items.length,
        knownAmountTotal: (knownAmountCents / 100).toFixed(2),
        unvaluedCount,
        zeroAmountCount,
        pendingConsiderationCount,
        pendingReceivingCount,
        receivedCount,
      };
    };

    const poBucket = computeBucket(filtered.filter((r) => r.type === RecordType.PURCHASE));
    const hoBucket = computeBucket(filtered.filter((r) => r.type === RecordType.HIRING));
    const otherBucket = computeBucket(filtered.filter((r) => r.type === RecordType.OTHER));
    const allBucket = computeBucket(filtered);

    let committedCents = 0;
    let receivedCents = 0;
    let lockedCount = 0;

    for (const item of filtered) {
      if (item.isLocked) lockedCount += 1;
      const amtCents =
        item.amount !== null && item.amount !== undefined
          ? Math.round(Number(item.amount) * 100)
          : 0;
      if (item.officialNumber || item.consideration?.considerationNumber) {
        committedCents += amtCents;
      }
      if (item.receiving?.deliveryNoteNo) {
        receivedCents += amtCents;
      }
    }

    res.json({
      fiscalYear: requestedFy,
      availableFiscalYears,
      byType: {
        PURCHASE: poBucket,
        HIRING: hoBucket,
        OTHER: otherBucket,
      },
      totals: {
        allCount: allBucket.totalCount,
        ...allBucket,
        committedAmountTotal: (committedCents / 100).toFixed(2),
        receivedAmountTotal: (receivedCents / 100).toFixed(2),
        lockedCount,
      },
      recentRecords: filtered.slice(0, 12),
    });
  } catch (err: any) {
    const errMeta = {
      endpoint: '/api/Procurement/dashboard/summary',
      errorCode: err?.code || 'DASHBOARD_SUMMARY_ERROR',
      errno: err?.errno ?? null,
      sqlState: err?.sqlState ?? null,
      fiscalYear: req.query.fiscalYear ?? null,
      workGroupId: req.query.workGroupId ?? null,
      departmentId: req.query.departmentId ?? null,
      errorMessage: err?.message || 'Unknown error',
    };
    logger.error('Dashboard summary processing failed', errMeta);
    console.error('[DASHBOARD_SUMMARY_ERROR]', JSON.stringify(errMeta));
    res.status(500).json({
      success: false,
      code: errMeta.errorCode,
      message: 'เกิดข้อผิดพลาดในการดึงข้อมูลสรุป Dashboard',
    });
  }
});

router.get(
  '/dashboard/executive',
  requireAuth,
  requireRole(['ADMIN', 'EXECUTIVE']),
  async (req: Request, res: Response) => {
    try {
      const allRecords = await fetchHydratedProcurements({ includeDeleted: false });
      const currentFy = getFiscalYear();
      const fiscalYear = req.query.fiscalYear ? Number(req.query.fiscalYear) : currentFy;
      const quarter = (req.query.quarter ? String(req.query.quarter) : 'ALL') as
        | 'ALL'
        | 'Q1'
        | 'Q2'
        | 'Q3'
        | 'Q4';

      const fyRecords = allRecords.filter((r) => r.fiscalYear === fiscalYear);
      const scopedRecords =
        quarter === 'ALL'
          ? fyRecords
          : fyRecords.filter((r) => getFiscalQuarter(r.requestDate) === quarter);

      // Look up real allocated budget from app_settings (if table exists) or legacyMemorySettings fallback
      // If no budget is configured, return null (never 0 or mock data)
      const budgetKey = `allocated_budget_${fiscalYear}`;
      let rawBudgetValue: string | null = null;
      if (hasTable('app_settings')) {
        const settingRows = await dbQuery<{ setting_value: string }>(
          `SELECT setting_value FROM app_settings WHERE setting_key = ?`,
          [budgetKey]
        );
        if (
          settingRows.length > 0 &&
          settingRows[0].setting_value !== null &&
          settingRows[0].setting_value !== undefined
        ) {
          rawBudgetValue = String(settingRows[0].setting_value).trim();
        }
      } else if (legacyMemorySettings.has(budgetKey)) {
        rawBudgetValue = String(legacyMemorySettings.get(budgetKey) || '').trim();
      }

      const parsedBudget =
        rawBudgetValue && rawBudgetValue !== '' && !Number.isNaN(Number(rawBudgetValue))
          ? Number(rawBudgetValue)
          : null;
      const allocatedBudget =
        parsedBudget !== null && parsedBudget > 0 ? parsedBudget.toFixed(2) : null;

      let poCount = 0;
      let poCents = 0;
      let hoCount = 0;
      let hoCents = 0;
      let otherCount = 0;
      let otherCents = 0;
      let committedCents = 0;
      let receivedCents = 0;
      let unvaluedRecordsCount = 0;
      let zeroAmountRecordsCount = 0;
      let pendingConsiderationCount = 0;
      let pendingReceivingCount = 0;

      const highValueItems: ProcurementRecord[] = [];
      const pendingItems: ProcurementRecord[] = [];

      for (const r of scopedRecords) {
        const cents =
          r.amount !== null && r.amount !== undefined
            ? Math.round(Number(r.amount) * 100)
            : 0;

        if (r.amount === null || r.amount === undefined) {
          unvaluedRecordsCount += 1;
        } else if (Number(r.amount) === 0) {
          zeroAmountRecordsCount += 1;
        }

        if (r.type === RecordType.PURCHASE) {
          poCount += 1;
          poCents += cents;
        } else if (r.type === RecordType.HIRING) {
          hoCount += 1;
          hoCents += cents;
        } else {
          otherCount += 1;
          otherCents += cents;
        }

        if (r.officialNumber || r.consideration?.considerationNumber) {
          committedCents += cents;
        }
        if (r.receiving?.deliveryNoteNo) {
          receivedCents += cents;
        }

        if (!r.consideration?.considerationNumber) {
          pendingConsiderationCount += 1;
          pendingItems.push(r);
        } else if (!r.receiving?.deliveryNoteNo) {
          pendingReceivingCount += 1;
          pendingItems.push(r);
        }

        if (r.amount !== null && Number(r.amount) >= 500_000) {
          highValueItems.push(r);
        }
      }

      const highValueCents = highValueItems.reduce(
        (acc, item) => acc + Math.round(Number(item.amount || 0) * 100),
        0
      );

      // Quarterly Matrix across full fiscalYear
      const qDefs: Array<{
        quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
        label: string;
        months: string;
      }> = [
        { quarter: 'Q1', label: 'ไตรมาส 1', months: 'ต.ค. – ธ.ค.' },
        { quarter: 'Q2', label: 'ไตรมาส 2', months: 'ม.ค. – มี.ค.' },
        { quarter: 'Q3', label: 'ไตรมาส 3', months: 'เม.ย. – มิ.ย.' },
        { quarter: 'Q4', label: 'ไตรมาส 4', months: 'ก.ค. – ก.ย.' },
      ];

      const quarterlyMatrix = qDefs.map((q) => {
        const qItems = fyRecords.filter((r) => getFiscalQuarter(r.requestDate) === q.quarter);
        let qPoCents = 0;
        let qHoCents = 0;
        let qTotalCents = 0;
        let qRecvCents = 0;
        let qUnvalued = 0;
        let qCompleted = 0;

        for (const item of qItems) {
          if (item.amount === null || item.amount === undefined) {
            qUnvalued += 1;
          } else {
            const c = Math.round(Number(item.amount) * 100);
            qTotalCents += c;
            if (item.type === RecordType.PURCHASE) qPoCents += c;
            if (item.type === RecordType.HIRING) qHoCents += c;
            if (item.receiving?.deliveryNoteNo) qRecvCents += c;
          }
          if (item.consideration?.considerationNumber && item.receiving?.deliveryNoteNo) {
            qCompleted += 1;
          }
        }

        return {
          quarter: q.quarter,
          label: q.label,
          months: q.months,
          count: qItems.length,
          poAmount: (qPoCents / 100).toFixed(2),
          hoAmount: (qHoCents / 100).toFixed(2),
          totalAmount: (qTotalCents / 100).toFixed(2),
          receivedAmount: (qRecvCents / 100).toFixed(2),
          unvaluedCount: qUnvalued,
          completedCount: qCompleted,
        };
      });

      // Monthly Series (Oct to Sep)
      const fiscalMonths = [
        { m: 10, label: 'ต.ค.' },
        { m: 11, label: 'พ.ย.' },
        { m: 12, label: 'ธ.ค.' },
        { m: 1, label: 'ม.ค.' },
        { m: 2, label: 'ก.พ.' },
        { m: 3, label: 'มี.ค.' },
        { m: 4, label: 'เม.ย.' },
        { m: 5, label: 'พ.ค.' },
        { m: 6, label: 'มิ.ย.' },
        { m: 7, label: 'ก.ค.' },
        { m: 8, label: 'ส.ค.' },
        { m: 9, label: 'ก.ย.' },
      ];

      const monthlySeries = fiscalMonths.map((fm) => {
        const mItems = fyRecords.filter((r) => {
          const parts = r.requestDate.split('-');
          const m = parseInt(parts[1], 10);
          return m === fm.m;
        });
        let mPo = 0;
        let mHo = 0;
        let mOther = 0;
        for (const item of mItems) {
          const val = item.amount ? Number(item.amount) : 0;
          if (item.type === RecordType.PURCHASE) mPo += val;
          else if (item.type === RecordType.HIRING) mHo += val;
          else mOther += val;
        }
        return {
          monthKey: String(fm.m).padStart(2, '0'),
          monthLabel: fm.label,
          poAmount: Number(mPo.toFixed(2)),
          hoAmount: Number(mHo.toFixed(2)),
          otherAmount: Number(mOther.toFixed(2)),
          totalCount: mItems.length,
        };
      });

      // Top Categories
      const catMap = new Map<
        string,
        { category: string; count: number; totalCents: number; unvaluedCount: number }
      >();
      for (const item of scopedRecords) {
        const key = item.category || 'ไม่ระบุหมวดพัสดุ';
        const entry = catMap.get(key) || {
          category: key,
          count: 0,
          totalCents: 0,
          unvaluedCount: 0,
        };
        entry.count += 1;
        if (item.amount === null || item.amount === undefined) {
          entry.unvaluedCount += 1;
        } else {
          entry.totalCents += Math.round(Number(item.amount) * 100);
        }
        catMap.set(key, entry);
      }

      const topCategories = Array.from(catMap.values())
        .map((c) => ({
          category: c.category,
          count: c.count,
          totalAmount: Number((c.totalCents / 100).toFixed(2)),
          unvaluedCount: c.unvaluedCount,
        }))
        .sort((a, b) => b.totalAmount - a.totalAmount || b.count - a.count)
        .slice(0, 6);

      // By WorkGroup
      const wgs = await dbQuery(`SELECT id, name, prefix FROM work_groups ORDER BY id`);
      const byWorkGroup = wgs.map((wg) => {
        const wgItems = scopedRecords.filter((r) => r.workGroupId === wg.id);
        let totalCents = 0;
        let recvCents = 0;
        let unvaluedCount = 0;
        for (const item of wgItems) {
          if (item.amount === null || item.amount === undefined) {
            unvaluedCount += 1;
          } else {
            const c = Math.round(Number(item.amount) * 100);
            totalCents += c;
            if (item.receiving?.deliveryNoteNo) recvCents += c;
          }
        }
        return {
          workGroupId: wg.id,
          workGroupName: wg.name,
          prefix: wg.prefix || '',
          count: wgItems.length,
          totalAmount: Number((totalCents / 100).toFixed(2)),
          receivedAmount: Number((recvCents / 100).toFixed(2)),
          unvaluedCount,
        };
      });

      res.json({
        fiscalYear,
        quarter,
        allocatedBudget,
        kpis: {
          totalRecords: scopedRecords.length,
          poCount,
          poAmount: (poCents / 100).toFixed(2),
          hoCount,
          hoAmount: (hoCents / 100).toFixed(2),
          otherCount,
          otherAmount: (otherCents / 100).toFixed(2),
          totalCommittedAmount: (committedCents / 100).toFixed(2),
          totalReceivedAmount: (receivedCents / 100).toFixed(2),
          unvaluedRecordsCount,
          zeroAmountRecordsCount,
          highValueCount: highValueItems.length,
          highValueAmount: (highValueCents / 100).toFixed(2),
          pendingConsiderationCount,
          pendingReceivingCount,
        },
        quarterlyMatrix,
        monthlySeries,
        topCategories,
        byWorkGroup,
        highValueItems,
        pendingItems: pendingItems.slice(0, 20),
      });
    } catch (err: any) {
      const errMeta = {
        endpoint: '/api/Procurement/dashboard/executive',
        errorCode: err?.code || 'DASHBOARD_EXECUTIVE_ERROR',
        errno: err?.errno ?? null,
        sqlState: err?.sqlState ?? null,
        fiscalYear: req.query.fiscalYear ?? null,
        quarter: req.query.quarter ?? null,
        errorMessage: err?.message || 'Unknown error',
      };
      logger.error('Executive dashboard processing failed', errMeta);
      console.error('[DASHBOARD_EXECUTIVE_ERROR]', JSON.stringify(errMeta));
      res.status(500).json({
        success: false,
        code: errMeta.errorCode,
        message: 'เกิดข้อผิดพลาดในการประมวลผล Dashboard ผู้บริหาร',
      });
    }
  }
);

// ============================================================================
// 4. ระบบจัดการทะเบียนคุมพัสดุหลัก (/procurements)
//    - รองรับการค้นหา กรองตามปีงบประมาณ กลุ่มงาน ฝ่าย/งาน และสถานะ 3 ขั้นตอน
//    - บันทึกรายการใหม่พร้อมออกเลขคำขอ (Master Sequence) และเลข PO/HO/OTHER อัตโนมัติภายใต้ Transaction
// ============================================================================

router.get('/procurements', requireAuth, async (req: Request, res: Response) => {
  try {
    const onlyDeleted = req.query.onlyDeleted === 'true';
    const includeDeleted = req.query.includeDeleted === 'true';

    if ((onlyDeleted || includeDeleted) && req.user!.role !== 'ADMIN') {
      res.status(403).json({
        success: false,
        message: 'เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่สามารถเข้าถึงถังขยะข้อมูลได้',
      });
      return;
    }

    let records = await fetchHydratedProcurements({
      onlyDeleted,
      includeDeleted,
      user: req.user,
    });

    const { type, fiscalYear, workGroupId, departmentId, state, search } = req.query;

    if (type && type !== 'ALL') {
      records = records.filter((r) => r.type === String(type));
    }
    if (fiscalYear && fiscalYear !== 'ALL') {
      records = records.filter((r) => String(r.fiscalYear) === String(fiscalYear));
    }
    if (workGroupId && workGroupId !== 'ALL') {
      records = records.filter((r) => r.workGroupId === String(workGroupId));
    }
    if (departmentId && departmentId !== 'ALL') {
      records = records.filter((r) => r.departmentId === String(departmentId));
    }
    if (state && state !== 'ALL') {
      if (state === 'HIGH_VALUE') {
        records = records.filter((r) => r.amount !== null && Number(r.amount) >= 500_000);
      } else if (state === 'UNVALUED') {
        records = records.filter((r) => r.amount === null);
      } else if (state === 'MY_ITEMS') {
        records = records.filter((r) => r.createdBy === req.user!.id);
      } else {
        records = records.filter((r) => r.state === String(state));
      }
    }

    if (search && String(search).trim()) {
      const q = String(search).trim().toLowerCase();
      records = records.filter(
        (r) =>
          r.requestId.toLowerCase().includes(q) ||
          r.requestDate.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.company.toLowerCase().includes(q) ||
          r.remarks.toLowerCase().includes(q) ||
          (r.officialNumber && r.officialNumber.toLowerCase().includes(q)) ||
          (r.consideration?.considerationNumber &&
            r.consideration.considerationNumber.toLowerCase().includes(q)) ||
          (r.receiving?.deliveryNoteNo &&
            r.receiving.deliveryNoteNo.toLowerCase().includes(q)) ||
          (r.createdByName && r.createdByName.toLowerCase().includes(q)) ||
          (r.amount !== null && String(r.amount).includes(q))
      );
    }

    res.json({
      success: true,
      total: records.length,
      items: records,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: 'เกิดข้อผิดพลาดในการดึงข้อมูลทะเบียนคุมพัสดุ',
    });
  }
});

// Preview next numbers before saving (Read-only preview)
router.post(
  '/procurements/preview-numbers',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    try {
      const { type, amount, requestDate, departmentId } = req.body || {};
      const targetDeptId = departmentId || req.user!.departmentId;
      const targetDate = normalizeDbDate(requestDate) || new Date().toISOString().split('T')[0];

      if (!isValidIsoDateString(targetDate)) {
        res.status(400).json({
          success: false,
          message: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
        });
        return;
      }

      const parsedAmount =
        amount === null || amount === undefined || amount === '' ? null : Number(amount);

      const preview = await previewNextNumbersTx(
        { query: dbQuery },
        {
          type: type || RecordType.PURCHASE,
          amount: parsedAmount,
          requestDate: targetDate,
          departmentId: targetDeptId,
        }
      );

      res.json({
        success: true,
        ...preview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'ไม่สามารถคำนวณตัวอย่างเลขทะเบียนล่วงหน้าได้',
      });
    }
  }
);

router.post(
  '/procurements',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const body = req.body || {};
    const {
      requestDate,
      category,
      itemCount,
      amount,
      company,
      remarks,
      type,
      departmentId,
      force,
      considerationDate,
      considerationNumber,
      receiveDate,
      deliveryNoteNo,
    } = body;

    if (!requestDate || !String(category || '').trim() || !type) {
      res.status(400).json({
        success: false,
        message: 'กรุณาระบุวันที่คำขอ หมวดพัสดุ และประเภททะเบียนให้ครบถ้วน',
      });
      return;
    }

    const cleanRequestDate = normalizeDbDate(requestDate);
    if (!isValidIsoDateString(cleanRequestDate)) {
      res.status(400).json({
        success: false,
        message: 'รูปแบบวันที่คำขอไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
      });
      return;
    }

    let cleanInlineConsDate = '';
    if (considerationDate && String(considerationDate).trim()) {
      cleanInlineConsDate = normalizeDbDate(considerationDate);
      if (!isValidIsoDateString(cleanInlineConsDate)) {
        res.status(400).json({
          success: false,
          message: 'รูปแบบวันที่รายงานขอ/พิจารณาไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
        });
        return;
      }
      if (cleanInlineConsDate < cleanRequestDate) {
        res.status(400).json({
          success: false,
          message: `วันที่พิจารณา (${cleanInlineConsDate}) ต้องไม่ย้อนหลังกว่าวันที่คำขอ (${cleanRequestDate})`,
        });
        return;
      }
    }

    let cleanInlineRecvDate = '';
    if (receiveDate && String(receiveDate).trim()) {
      cleanInlineRecvDate = normalizeDbDate(receiveDate);
      if (!isValidIsoDateString(cleanInlineRecvDate)) {
        res.status(400).json({
          success: false,
          message: 'รูปแบบวันที่ตรวจรับพัสดุไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
        });
        return;
      }
      if (cleanInlineRecvDate < cleanRequestDate) {
        res.status(400).json({
          success: false,
          message: `วันที่ตรวจรับ (${cleanInlineRecvDate}) ต้องไม่ย้อนหลังกว่าวันที่คำขอ (${cleanRequestDate})`,
        });
        return;
      }
      if (cleanInlineConsDate && cleanInlineRecvDate < cleanInlineConsDate) {
        res.status(400).json({
          success: false,
          message: `วันที่ตรวจรับ (${cleanInlineRecvDate}) ต้องไม่ย้อนหลังกว่าวันที่รายงานขอ/พิจารณา (${cleanInlineConsDate})`,
        });
        return;
      }
    }

    // Parse nullable amount carefully: "" or null or undefined -> null; "0" or 0 -> 0.00
    let normalizedAmount: number | null = null;
    if (amount !== null && amount !== undefined && String(amount).trim() !== '') {
      const parsed = Number(amount);
      if (Number.isNaN(parsed) || parsed < 0) {
        res.status(400).json({
          success: false,
          message: 'จำนวนเงินต้องเป็นตัวเลขตั้งแต่ 0 บาทขึ้นไป หรือเว้นว่างหากไม่ระบุจำนวนเงิน',
        });
        return;
      }
      normalizedAmount = Number(parsed.toFixed(2));
    }

    const targetDeptId = departmentId || req.user!.departmentId || 'dept_1';
    const isForced = force === true;

    try {
      const result = await withTransaction(async (tx) => {
        const chrono = await checkBackdatedChronologyTx(tx, {
          type,
          amount: normalizedAmount,
          requestDate: cleanRequestDate,
          departmentId: targetDeptId,
        });

        if (!chrono.valid && !isForced) {
          const preview = await previewNextNumbersTx(tx, {
            type,
            amount: normalizedAmount,
            requestDate: cleanRequestDate,
            departmentId: targetDeptId,
          });
          const warningDetails: BackdateWarningDetails = {
            step: 'PROCUREMENT_CREATE',
            requestedDate: cleanRequestDate,
            latestDate: chrono.latestDate || cleanRequestDate,
            latestNumber: chrono.latestNumber || null,
            latestRequestId: chrono.latestRequestId || null,
            expectedRequestId: preview.previewRequestId,
            expectedOfficialNumber: preview.previewOfficialNumber,
            fiscalYear: preview.fiscalYear,
            issuesNumber: true,
            recordType: type,
          };
          return {
            isWarning: true as const,
            message: chrono.message || 'วันที่คำขอย้อนหลังกว่ารายการล่าสุด ยืนยันการบันทึกย้อนหลังหรือไม่?',
            warningDetails,
          };
        }

        const finalRequestId = await generateMasterSequenceTx(tx, {
          deptId: targetDeptId,
          requestDate: cleanRequestDate,
        });

        const finalOfficialNumber = await generateOfficialNumberTx(tx, {
          type,
          amount: normalizedAmount,
          requestDate: cleanRequestDate,
          departmentId: targetDeptId,
        });

        const fy = getFiscalYear(cleanRequestDate);
        const newId = `proc_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        const now = Date.now();

        const procCols = [
          'id',
          'request_id',
          'request_date',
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
        ];
        const procVals: any[] = [
          newId,
          finalRequestId,
          cleanRequestDate,
          String(category).trim(),
          Number(itemCount || 1),
          normalizedAmount === null ? null : normalizedAmount.toFixed(2),
          company ? String(company).trim() : '',
          remarks ? String(remarks).trim() : '',
          finalOfficialNumber,
          type,
          targetDeptId,
          req.user!.id,
          formatDbTimestamp('procurements', 'created_at', now),
        ];

        if (hasColumn('procurements', 'is_deleted')) {
          procCols.push('is_deleted');
          procVals.push(0);
        }
        if (hasColumn('procurements', 'is_locked')) {
          procCols.push('is_locked');
          procVals.push(0);
        }
        if (hasColumn('procurements', 'fiscal_year')) {
          procCols.push('fiscal_year');
          procVals.push(fy);
        }
        if (hasColumn('procurements', 'updated_at')) {
          procCols.push('updated_at');
          procVals.push(formatDbTimestamp('procurements', 'updated_at', now));
        }

        await tx.execute(
          `INSERT INTO procurements (${procCols.join(', ')}) VALUES (${procCols.map(() => '?').join(', ')})`,
          procVals
        );

        let issuedConsiderationNumber: string | null = null;
        if (cleanInlineConsDate) {
          const prefix = extractMasterSequencePrefix(finalRequestId);
          issuedConsiderationNumber =
            considerationNumber && String(considerationNumber).trim()
              ? String(considerationNumber).trim()
              : await generateMasterSequenceTx(tx, {
                  deptId: targetDeptId,
                  explicitPrefix: prefix,
                  requestDate: cleanRequestDate,
                });

          const consCols = [
            'id',
            'request_id',
            'consideration_number',
            'consideration_date',
          ];
          const consVals: any[] = [
            `cons_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
            finalRequestId,
            issuedConsiderationNumber,
            cleanInlineConsDate,
          ];
          if (hasColumn('considerations', 'procurement_id')) {
            consCols.push('procurement_id');
            consVals.push(newId);
          }
          if (hasColumn('considerations', 'created_by')) {
            consCols.push('created_by');
            consVals.push(req.user!.id);
          }
          if (hasColumn('considerations', 'created_at')) {
            consCols.push('created_at');
            consVals.push(formatDbTimestamp('considerations', 'created_at', now));
          }
          if (hasColumn('considerations', 'updated_at')) {
            consCols.push('updated_at');
            consVals.push(formatDbTimestamp('considerations', 'updated_at', now));
          }

          await tx.execute(
            `INSERT INTO considerations (${consCols.join(', ')}) VALUES (${consCols.map(() => '?').join(', ')})`,
            consVals
          );
        }

        let issuedDeliveryNoteNo: string | null = null;
        if (cleanInlineRecvDate) {
          const prefix = extractMasterSequencePrefix(finalRequestId);
          issuedDeliveryNoteNo =
            deliveryNoteNo && String(deliveryNoteNo).trim()
              ? String(deliveryNoteNo).trim()
              : await generateMasterSequenceTx(tx, {
                  deptId: targetDeptId,
                  explicitPrefix: prefix,
                  requestDate: cleanRequestDate,
                });

          const recvCols = [
            'id',
            'request_id',
            'delivery_note_no',
            'receive_date',
          ];
          const recvVals: any[] = [
            `recv_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
            finalRequestId,
            issuedDeliveryNoteNo,
            cleanInlineRecvDate,
          ];
          if (hasColumn('receivings', 'procurement_id')) {
            recvCols.push('procurement_id');
            recvVals.push(newId);
          }
          if (hasColumn('receivings', 'created_by')) {
            recvCols.push('created_by');
            recvVals.push(req.user!.id);
          }
          if (hasColumn('receivings', 'created_at')) {
            recvCols.push('created_at');
            recvVals.push(formatDbTimestamp('receivings', 'created_at', now));
          }
          if (hasColumn('receivings', 'updated_at')) {
            recvCols.push('updated_at');
            recvVals.push(formatDbTimestamp('receivings', 'updated_at', now));
          }

          await tx.execute(
            `INSERT INTO receivings (${recvCols.join(', ')}) VALUES (${recvCols.map(() => '?').join(', ')})`,
            recvVals
          );
        }

        return {
          isWarning: false as const,
          id: newId,
          requestId: finalRequestId,
          officialNumber: finalOfficialNumber,
          considerationNumber: issuedConsiderationNumber,
          deliveryNoteNo: issuedDeliveryNoteNo,
          fiscalYear: fy,
          wasBackdatedOverride: isForced && !chrono.valid,
          chronoLatestDate: chrono.latestDate || null,
          chronoLatestNumber: chrono.latestNumber || chrono.latestRequestId || null,
        };
      }, { operation: 'create_procurement' });

      if (result.isWarning) {
        res.status(409).json({
          success: false,
          isWarning: true,
          message: result.message,
          warningDetails: result.warningDetails,
        });
        return;
      }

      const amountLabel =
        normalizedAmount === null
          ? 'ไม่ระบุจำนวนเงิน'
          : `${normalizedAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })} บาท`;

      const backdateChanges: AuditFieldChange[] = result.wasBackdatedOverride
        ? [
            {
              field: 'backdatedOverride',
              label: 'ยืนยันบันทึกย้อนหลัง',
              oldValue: result.chronoLatestDate
                ? `${result.chronoLatestNumber || '-'} (${result.chronoLatestDate})`
                : '-',
              newValue: `ยืนยันบันทึกวันที่ ${cleanRequestDate}`,
            },
          ]
        : [];

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'CREATE',
        recordId: result.id,
        requestId: result.requestId,
        details: `สร้างทะเบียน ${type}: ${category} (${amountLabel}) เลขที่คำขอ ${result.requestId}${
          result.officialNumber ? ` · เลขทะเบียน ${result.officialNumber}` : ''
        }${result.wasBackdatedOverride ? ` · [ยืนยันบันทึกย้อนหลัง วันที่ ${cleanRequestDate}]` : ''}`,
        changes: backdateChanges.length > 0 ? backdateChanges : undefined,
      });

      res.status(201).json({
        success: true,
        id: result.id,
        requestId: result.requestId,
        officialNumber: result.officialNumber,
        considerationNumber: result.considerationNumber,
        deliveryNoteNo: result.deliveryNoteNo,
        fiscalYear: result.fiscalYear,
      });
    } catch (err: any) {
      console.error(
        JSON.stringify({
          event: 'CREATE_PROCUREMENT_ERROR',
          code: err?.code || null,
          errno: err?.errno || null,
          sqlState: err?.sqlState || null,
          message: err?.message || 'Unknown error',
        })
      );
      res.status(500).json({
        success: false,
        code: err?.code || 'CREATE_PROCUREMENT_FAILED',
        message: 'เกิดข้อผิดพลาดในการบันทึกรายการทะเบียน',
      });
    }
  }
);

router.get('/procurements/:id', requireAuth, async (req: Request, res: Response) => {
  const all = await fetchHydratedProcurements({
    includeDeleted: req.user!.role === 'ADMIN',
    user: req.user,
  });
  const record = all.find((r) => r.id === req.params.id);
  if (!record) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียนที่ระบุ' });
    return;
  }
  res.json({ success: true, record });
});

router.patch(
  '/procurements/:id',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const recordId = req.params.id;
    const body = req.body || {};
    const isForced = body.force === true;

    try {
      const existingRows = await dbQuery(
        `SELECT * FROM procurements WHERE id = ?`,
        [recordId]
      );
      if (existingRows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียนที่ต้องการแก้ไข' });
        return;
      }
      const current = existingRows[0];

      if (Boolean(Number(current.is_deleted ?? 0))) {
        res.status(404).json({
          success: false,
          message: 'ไม่พบรายการทะเบียนที่ต้องการแก้ไข (รายการอยู่ในถังขยะ)',
        });
        return;
      }

      if (Boolean(Number(current.is_locked ?? 0)) && req.user!.role !== 'ADMIN') {
        res.status(403).json({
          success: false,
          message:
            'รายการนี้ถูกล็อกข้อมูลเนื่องจากตรวจรับสมบูรณ์แล้ว ไม่อนุญาตให้แก้ไข ยกเว้นผู้ดูแลระบบ (ADMIN)',
        });
        return;
      }

      if (
        req.user!.role !== 'ADMIN' &&
        current.created_by !== req.user!.id &&
        current.department_id !== req.user!.departmentId
      ) {
        res.status(403).json({
          success: false,
          message: 'คุณไม่มีสิทธิ์แก้ไขรายการของหน่วยงานอื่น',
        });
        return;
      }

      // Normalize nullable amount
      let nextAmount: number | null =
        current.amount === null || current.amount === undefined
          ? null
          : Number(current.amount);

      if ('amount' in body) {
        if (body.amount === null || body.amount === undefined || String(body.amount).trim() === '') {
          nextAmount = null;
        } else {
          const parsed = Number(body.amount);
          if (Number.isNaN(parsed) || parsed < 0) {
            res.status(400).json({
              success: false,
              message: 'จำนวนเงินต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป หรือเว้นว่าง',
            });
            return;
          }
          nextAmount = Number(parsed.toFixed(2));
        }
      }

      if (body.category !== undefined && !String(body.category || '').trim()) {
        res.status(400).json({
          success: false,
          message: 'กรุณาระบุหมวดพัสดุ',
        });
        return;
      }

      const currentReqDate = normalizeDbDate(current.request_date);
      let nextRequestDate = currentReqDate;
      if (body.requestDate !== undefined) {
        if (!String(body.requestDate || '').trim()) {
          res.status(400).json({
            success: false,
            message: 'กรุณาระบุวันที่คำขอ',
          });
          return;
        }
        nextRequestDate = normalizeDbDate(body.requestDate);
        if (!isValidIsoDateString(nextRequestDate)) {
          res.status(400).json({
            success: false,
            message: 'รูปแบบวันที่คำขอไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
          });
          return;
        }
      }

      const nextCategory = body.category !== undefined ? String(body.category).trim() : current.category;
      const nextItemCount =
        body.itemCount !== undefined ? Number(body.itemCount) : Number(current.item_count);
      const nextCompany = body.company !== undefined ? String(body.company).trim() : current.company;
      const nextRemarks = body.remarks !== undefined ? String(body.remarks).trim() : current.remarks;
      const nextDeptId = body.departmentId || current.department_id;
      const nextFy = getFiscalYear(nextRequestDate);

      // Hard Validation against existing linked documents (NEVER bypassable with force)
      const hasConsProcId = hasColumn('considerations', 'procurement_id');
      const consRows = hasConsProcId
        ? await dbQuery<{ consideration_date: string }>(
            `SELECT consideration_date FROM considerations WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
            [recordId, current.request_id]
          )
        : await dbQuery<{ consideration_date: string }>(
            `SELECT consideration_date FROM considerations WHERE request_id = ?`,
            [current.request_id]
          );
      if (consRows.length > 0 && consRows[0].consideration_date) {
        const cleanConsDate = normalizeDbDate(consRows[0].consideration_date);
        if (cleanConsDate && nextRequestDate > cleanConsDate) {
          res.status(400).json({
            success: false,
            message: `วันที่คำขอ (${nextRequestDate}) ต้องไม่เกินวันที่รายงานขอ/พิจารณาเดิม (${cleanConsDate})`,
          });
          return;
        }
      }

      const hasRecvProcId = hasColumn('receivings', 'procurement_id');
      const recvRows = hasRecvProcId
        ? await dbQuery<{ receive_date: string }>(
            `SELECT receive_date FROM receivings WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
            [recordId, current.request_id]
          )
        : await dbQuery<{ receive_date: string }>(
            `SELECT receive_date FROM receivings WHERE request_id = ?`,
            [current.request_id]
          );
      if (recvRows.length > 0 && recvRows[0].receive_date) {
        const cleanRecvDate = normalizeDbDate(recvRows[0].receive_date);
        if (cleanRecvDate && nextRequestDate > cleanRecvDate) {
          res.status(400).json({
            success: false,
            message: `วันที่คำขอ (${nextRequestDate}) ต้องไม่เกินวันที่ตรวจรับเดิม (${cleanRecvDate})`,
          });
          return;
        }
      }

      const changes: AuditFieldChange[] = [];
      const oldAmount =
        current.amount === null || current.amount === undefined
          ? null
          : Number(current.amount);

      if (oldAmount !== nextAmount) {
        changes.push({
          field: 'amount',
          label: 'จำนวนเงิน',
          oldValue: oldAmount === null ? 'ไม่ระบุจำนวนเงิน' : oldAmount,
          newValue: nextAmount === null ? 'ไม่ระบุจำนวนเงิน' : nextAmount,
        });
      }
      if (current.category !== nextCategory) {
        changes.push({
          field: 'category',
          label: 'หมวดพัสดุ',
          oldValue: current.category,
          newValue: nextCategory,
        });
      }
      if (Number(current.item_count) !== nextItemCount) {
        changes.push({
          field: 'itemCount',
          label: 'จำนวนรายการ',
          oldValue: Number(current.item_count),
          newValue: nextItemCount,
        });
      }
      if ((current.company || '') !== (nextCompany || '')) {
        changes.push({
          field: 'company',
          label: 'บริษัท/ผู้ขาย/ผู้รับจ้าง',
          oldValue: current.company || '-',
          newValue: nextCompany || '-',
        });
      }
      if ((current.remarks || '') !== (nextRemarks || '')) {
        changes.push({
          field: 'remarks',
          label: 'หมายเหตุ',
          oldValue: current.remarks || '-',
          newValue: nextRemarks || '-',
        });
      }
      if (currentReqDate !== nextRequestDate) {
        changes.push({
          field: 'requestDate',
          label: 'วันที่คำขอ',
          oldValue: currentReqDate,
          newValue: nextRequestDate,
        });
      }

      const willIssueNewOfficial =
        !current.official_number && shouldIssueOfficialNumber(nextAmount, current.type);
      const shouldCheckChronology =
        currentReqDate !== nextRequestDate ||
        willIssueNewOfficial ||
        nextDeptId !== current.department_id;

      const txResult = await withTransaction(async (tx) => {
        let wasBackdatedOverride = false;
        let chronoLatestDate: string | null = null;
        let chronoLatestLabel: string | null = null;

        if (shouldCheckChronology) {
          const chrono = await checkBackdatedChronologyTx(tx, {
            type: current.type,
            amount: nextAmount,
            requestDate: nextRequestDate,
            departmentId: nextDeptId,
            excludeRecordId: recordId,
          });
          if (!chrono.valid) {
            if (!isForced) {
              const preview = willIssueNewOfficial
                ? await previewNextNumbersTx(tx, {
                    type: current.type,
                    amount: nextAmount,
                    requestDate: nextRequestDate,
                    departmentId: nextDeptId,
                  })
                : null;
              const warningDetails: BackdateWarningDetails = {
                step: 'PROCUREMENT_EDIT',
                requestedDate: nextRequestDate,
                latestDate: chrono.latestDate || nextRequestDate,
                latestNumber: chrono.latestNumber || null,
                latestRequestId: chrono.latestRequestId || null,
                expectedRequestId: current.request_id,
                expectedOfficialNumber:
                  preview?.previewOfficialNumber ?? current.official_number ?? null,
                fiscalYear: nextFy,
                issuesNumber: willIssueNewOfficial,
                recordType: current.type,
              };
              return {
                isWarning: true as const,
                message:
                  chrono.message ||
                  'วันที่คำขอย้อนหลังกว่ารายการล่าสุด ยืนยันการบันทึกย้อนหลังหรือไม่?',
                warningDetails,
              };
            }
            wasBackdatedOverride = true;
            chronoLatestDate = chrono.latestDate || null;
            chronoLatestLabel = chrono.latestNumber || chrono.latestRequestId || null;
          }
        }

        let finalOfficial: string | null = current.official_number || null;

        // If record previously had no official number and now has amount >= 1, issue official number
        if (!finalOfficial && shouldIssueOfficialNumber(nextAmount, current.type)) {
          finalOfficial = await generateOfficialNumberTx(tx, {
            type: current.type,
            amount: nextAmount,
            requestDate: nextRequestDate,
            departmentId: nextDeptId,
          });
          changes.push({
            field: 'officialNumber',
            label: 'เลขที่สั่งซื้อ/สั่งจ้าง',
            oldValue: '-',
            newValue: finalOfficial,
          });
        }

        if (wasBackdatedOverride) {
          changes.push({
            field: 'backdatedOverride',
            label: 'ยืนยันบันทึกย้อนหลัง',
            oldValue: chronoLatestDate
              ? `${chronoLatestLabel || '-'} (${chronoLatestDate})`
              : '-',
            newValue: `ยืนยันบันทึกวันที่ ${nextRequestDate}`,
          });
        }

        const setClauses = [
          'request_date = ?',
          'category = ?',
          'item_count = ?',
          'amount = ?',
          'company = ?',
          'remarks = ?',
          'official_number = ?',
          'department_id = ?',
        ];
        const setParams: any[] = [
          nextRequestDate,
          nextCategory,
          nextItemCount,
          nextAmount === null ? null : nextAmount.toFixed(2),
          nextCompany,
          nextRemarks,
          finalOfficial,
          nextDeptId,
        ];

        if (hasColumn('procurements', 'fiscal_year')) {
          setClauses.push('fiscal_year = ?');
          setParams.push(nextFy);
        }
        if (hasColumn('procurements', 'updated_at')) {
          setClauses.push('updated_at = ?');
          setParams.push(formatDbTimestamp('procurements', 'updated_at', Date.now()));
        }
        setParams.push(recordId);

        await tx.execute(
          `UPDATE procurements SET ${setClauses.join(', ')} WHERE id = ?`,
          setParams
        );

        return {
          isWarning: false as const,
          officialNumber: finalOfficial,
          wasBackdatedOverride,
        };
      }, { operation: 'update_procurement' });

      if (txResult.isWarning) {
        res.status(409).json({
          success: false,
          isWarning: true,
          message: txResult.message,
          warningDetails: txResult.warningDetails,
        });
        return;
      }

      if (changes.length > 0) {
        await writeAuditLog({
          userId: req.user!.id,
          userName: req.user!.name,
          action: 'UPDATE',
          recordId,
          requestId: current.request_id,
          details: `แก้ไขข้อมูลทะเบียน (${changes.map((c) => c.label).join(', ')})${
            txResult.wasBackdatedOverride
              ? ` · [ยืนยันบันทึกย้อนหลัง วันที่ ${nextRequestDate}]`
              : ''
          }`,
          changes,
        });
      }

      res.json({
        success: true,
        requestId: current.request_id,
        officialNumber: txResult.officialNumber,
        fiscalYear: nextFy,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการบันทึกการแก้ไข',
      });
    }
  }
);

router.post(
  '/procurements/:id/lock',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const recordId = req.params.id;
    const { isLocked, reason } = req.body || {};

    try {
      const rows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [recordId]);
      if (rows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียน' });
        return;
      }
      const current = rows[0];
      const targetLock =
        isLocked !== undefined ? Boolean(isLocked) : !Boolean(Number(current.is_locked ?? 0));

      if (!targetLock && req.user!.role !== 'ADMIN') {
        res.status(403).json({
          success: false,
          message: 'เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่สามารถปลดล็อกเอกสารราชการได้',
        });
        return;
      }

      const cleanReason =
        reason && String(reason).trim()
          ? String(reason).trim()
          : targetLock
          ? 'ล็อกรายการหลังตรวจสอบความถูกต้อง'
          : 'ปลดล็อกรายการโดยผู้ดูแลระบบเพื่อปรับปรุงข้อมูล';

      const now = Date.now();
      const setClauses = ['is_locked = ?'];
      const setParams: any[] = [targetLock ? 1 : 0];

      if (hasColumn('procurements', 'locked_at')) {
        setClauses.push('locked_at = ?');
        setParams.push(targetLock ? formatDbTimestamp('procurements', 'locked_at', now) : null);
      }
      if (hasColumn('procurements', 'locked_by')) {
        setClauses.push('locked_by = ?');
        setParams.push(targetLock ? req.user!.name : null);
      }
      if (hasColumn('procurements', 'lock_reason')) {
        setClauses.push('lock_reason = ?');
        setParams.push(cleanReason);
      }
      if (hasColumn('procurements', 'updated_at')) {
        setClauses.push('updated_at = ?');
        setParams.push(formatDbTimestamp('procurements', 'updated_at', now));
      }
      setParams.push(recordId);

      await dbExecute(
        `UPDATE procurements SET ${setClauses.join(', ')} WHERE id = ?`,
        setParams
      );

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: targetLock ? 'LOCK' : 'UNLOCK',
        recordId,
        requestId: current.request_id,
        details: `${targetLock ? 'ล็อกรายการ' : 'ปลดล็อกรายการ'}: ${cleanReason}`,
      });

      res.json({
        success: true,
        isLocked: targetLock,
        message: targetLock ? 'ล็อกข้อมูลรายการเรียบร้อยแล้ว' : 'ปลดล็อกข้อมูลรายการเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการเปลี่ยนสถานะการล็อก',
      });
    }
  }
);

router.delete(
  '/procurements/:id',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const recordId = req.params.id;
    const reason =
      (req.body && req.body.reason) ||
      req.query.reason ||
      'ย้ายรายการเข้าถังขยะโดยเจ้าหน้าที่';

    try {
      const rows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [recordId]);
      if (rows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียน' });
        return;
      }
      const current = rows[0];

      if (Boolean(Number(current.is_locked ?? 0)) && req.user!.role !== 'ADMIN') {
        res.status(403).json({
          success: false,
          message: 'รายการนี้ถูกล็อกข้อมูล ไม่อนุญาตให้ลบ ยกเว้นผู้ดูแลระบบ (ADMIN)',
        });
        return;
      }

      if (
        req.user!.role !== 'ADMIN' &&
        current.created_by !== req.user!.id &&
        current.department_id !== req.user!.departmentId
      ) {
        res.status(403).json({
          success: false,
          message: 'คุณไม่มีสิทธิ์ลบรายการของหน่วยงานอื่น',
        });
        return;
      }

      const now = Date.now();
      const setClauses = ['is_deleted = 1'];
      const setParams: any[] = [];

      if (hasColumn('procurements', 'deleted_at')) {
        setClauses.push('deleted_at = ?');
        setParams.push(formatDbTimestamp('procurements', 'deleted_at', now));
      }
      if (hasColumn('procurements', 'deleted_by')) {
        setClauses.push('deleted_by = ?');
        setParams.push(req.user!.name);
      }
      if (hasColumn('procurements', 'delete_reason')) {
        setClauses.push('delete_reason = ?');
        setParams.push(String(reason));
      }
      if (hasColumn('procurements', 'updated_at')) {
        setClauses.push('updated_at = ?');
        setParams.push(formatDbTimestamp('procurements', 'updated_at', now));
      }
      setParams.push(recordId);

      await dbExecute(
        `UPDATE procurements SET ${setClauses.join(', ')} WHERE id = ?`,
        setParams
      );

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SOFT_DELETE',
        recordId,
        requestId: current.request_id,
        details: `ย้ายรายการเข้าถังขยะ (Soft Delete) เหตุผล: ${String(reason)}`,
      });

      res.json({
        success: true,
        message: 'ย้ายรายการเข้าถังขยะกู้คืนข้อมูลเรียบร้อยแล้ว (เลขทะเบียนเดิมจะไม่ถูกนำกลับมาใช้ซ้ำ)',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการลบรายการ',
      });
    }
  }
);

router.post(
  '/procurements/:id/restore',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const recordId = req.params.id;
    try {
      const rows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [recordId]);
      if (rows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการในถังขยะ' });
        return;
      }
      const current = rows[0];

      const setClauses = ['is_deleted = 0'];
      const setParams: any[] = [];
      if (hasColumn('procurements', 'deleted_at')) {
        setClauses.push('deleted_at = NULL');
      }
      if (hasColumn('procurements', 'deleted_by')) {
        setClauses.push('deleted_by = NULL');
      }
      if (hasColumn('procurements', 'delete_reason')) {
        setClauses.push('delete_reason = NULL');
      }
      if (hasColumn('procurements', 'updated_at')) {
        setClauses.push('updated_at = ?');
        setParams.push(formatDbTimestamp('procurements', 'updated_at', Date.now()));
      }
      setParams.push(recordId);

      await dbExecute(
        `UPDATE procurements SET ${setClauses.join(', ')} WHERE id = ?`,
        setParams
      );

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'RESTORE',
        recordId,
        requestId: current.request_id,
        details: `กู้คืนรายการทะเบียน ${current.request_id} จากถังขยะกลับสู่ระบบ`,
      });

      res.json({
        success: true,
        message: 'กู้คืนรายการกลับสู่ทะเบียนหลักเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการกู้คืนรายการ',
      });
    }
  }
);

router.delete(
  '/procurements/:id/permanent',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const recordId = req.params.id;
    const { confirmRequestId, reason } = req.body || {};

    try {
      const rows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [recordId]);
      if (rows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียน' });
        return;
      }
      const current = rows[0];

      if (!confirmRequestId || String(confirmRequestId).trim() !== current.request_id) {
        res.status(400).json({
          success: false,
          message: `กรุณาพิมพ์เลขที่คำขอ "${current.request_id}" เพื่อยืนยันการลบถาวร`,
        });
        return;
      }

      // Check policy: by default protect records that already have official PO/HO number or receiving report
      const hasConsProcId = hasColumn('considerations', 'procurement_id');
      const hasRecvProcId = hasColumn('receivings', 'procurement_id');
      const recvRows = hasRecvProcId
        ? await dbQuery(
            `SELECT id FROM receivings WHERE procurement_id = ? OR request_id = ?`,
            [recordId, current.request_id]
          )
        : await dbQuery(
            `SELECT id FROM receivings WHERE request_id = ?`,
            [current.request_id]
          );
      if (recvRows.length > 0 || current.official_number) {
        res.status(409).json({
          success: false,
          message:
            'ไม่อนุญาตให้ลบถาวรข้อมูลทะเบียนที่ออกเลขสั่งซื้อ/สั่งจ้างหรือมีประวัติตรวจรับทางราชการแล้ว เพื่อรักษาเส้นทางตรวจสอบ (Audit Trail)',
        });
        return;
      }

      await withTransaction(async (tx) => {
        if (hasConsProcId) {
          await tx.execute(
            `DELETE FROM considerations WHERE procurement_id = ? OR request_id = ?`,
            [recordId, current.request_id]
          );
        } else {
          await tx.execute(`DELETE FROM considerations WHERE request_id = ?`, [
            current.request_id,
          ]);
        }
        if (hasRecvProcId) {
          await tx.execute(
            `DELETE FROM receivings WHERE procurement_id = ? OR request_id = ?`,
            [recordId, current.request_id]
          );
        } else {
          await tx.execute(`DELETE FROM receivings WHERE request_id = ?`, [
            current.request_id,
          ]);
        }
        await tx.execute(`DELETE FROM procurements WHERE id = ?`, [recordId]);
      });

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'PERMANENT_DELETE',
        recordId,
        requestId: current.request_id,
        details: `ลบรายการออกจากฐานข้อมูลอย่างถาวร เหตุผล: ${reason || 'ผู้ดูแลระบบยืนยันการลบถาวร'}`,
      });

      res.json({
        success: true,
        message: 'ลบรายการอย่างถาวรเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการลบถาวร',
      });
    }
  }
);

router.get('/procurements/:id/history', requireAuth, async (req: Request, res: Response) => {
  try {
    const logs = await dbQuery(
      `SELECT * FROM audit_logs WHERE record_id = ? ORDER BY timestamp DESC`,
      [req.params.id]
    );
    res.json({
      success: true,
      history: logs.map((l) => ({
        id: l.id,
        timestamp: parseDbTimestamp(l.timestamp),
        userId: l.user_id,
        userName: l.user_name,
        action: l.action,
        recordId: l.record_id,
        requestId: l.request_id,
        details: l.details,
        changes: safeParseJsonColumn<AuditFieldChange[]>(l.changes, []),
      })),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      code: 'HISTORY_FETCH_FAILED',
      message: 'ไม่สามารถดึงประวัติการแก้ไขรายการได้',
    });
  }
});

// ============================================================================
// 5. ระบบบันทึกเอกสารเชื่อมโยง 3 ขั้นตอน:
//    - ขั้นตอนที่ 2: รายงานขอซื้อ/ขอจ้าง (ผลพิจารณา -> /procurements/:id/consideration)
//    - ขั้นตอนที่ 3: การตรวจรับพัสดุ/ใบส่งของ (ตรวจรับ -> /procurements/:id/receiving)
//    * หากไม่ได้กรอกเลขที่เอกสารมาเอง ระบบจะรันเลขต่อท้ายในชุด Unified Master Sequence อัตโนมัติ
// ============================================================================

router.put(
  '/procurements/:id/consideration',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const procurementId = req.params.id;
    const { considerationNumber, considerationDate, force } = req.body || {};
    const isForced = force === true;

    if (!considerationDate || !String(considerationDate).trim()) {
      res.status(400).json({
        success: false,
        message: 'กรุณาระบุวันที่รายงานขอซื้อ/ขอจ้าง (วันที่พิจารณา)',
      });
      return;
    }

    const cleanConsDate = normalizeDbDate(considerationDate);
    if (!isValidIsoDateString(cleanConsDate)) {
      res.status(400).json({
        success: false,
        message: 'รูปแบบวันที่รายงานขอซื้อ/ขอจ้างไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
      });
      return;
    }

    try {
      const procRows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [
        procurementId,
      ]);
      if (procRows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียนหลัก' });
        return;
      }
      const proc = procRows[0];

      if (Boolean(Number(proc.is_deleted ?? 0))) {
        res.status(404).json({
          success: false,
          message: 'ไม่พบรายการทะเบียนหลัก (รายการอยู่ในถังขยะ)',
        });
        return;
      }

      if (
        req.user!.role !== 'ADMIN' &&
        proc.created_by !== req.user!.id &&
        proc.department_id !== req.user!.departmentId
      ) {
        res.status(403).json({
          success: false,
          message: 'คุณไม่มีสิทธิ์บันทึกผลพิจารณาของหน่วยงานอื่น',
        });
        return;
      }

      const cleanProcReqDate = normalizeDbDate(proc.request_date);
      const procFiscalYear = Number(proc.fiscal_year || getFiscalYear(cleanProcReqDate));

      if (Boolean(Number(proc.is_locked ?? 0)) && req.user!.role !== 'ADMIN') {
        res.status(403).json({
          success: false,
          message: 'รายการนี้ถูกล็อกข้อมูล ไม่อนุญาตให้แก้ไขผลพิจารณา',
        });
        return;
      }

      if (cleanConsDate < cleanProcReqDate) {
        res.status(400).json({
          success: false,
          message: `วันที่พิจารณา (${cleanConsDate}) ต้องไม่ย้อนหลังกว่าวันที่คำขอ (${cleanProcReqDate})`,
        });
        return;
      }

      const result = await withTransaction(async (tx) => {
        const hasRecvProcId = hasColumn('receivings', 'procurement_id');
        const linkedRecv = hasRecvProcId
          ? await tx.query<{ receive_date: string }>(
              `SELECT receive_date FROM receivings WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
              [procurementId, proc.request_id]
            )
          : await tx.query<{ receive_date: string }>(
              `SELECT receive_date FROM receivings WHERE request_id = ?`,
              [proc.request_id]
            );
        if (linkedRecv.length > 0 && linkedRecv[0].receive_date) {
          const cleanRecvDate = normalizeDbDate(linkedRecv[0].receive_date);
          if (cleanRecvDate && cleanConsDate > cleanRecvDate) {
            return {
              status: 'HARD_ERROR' as const,
              message: `วันที่พิจารณา (${cleanConsDate}) ต้องไม่เกินวันที่ตรวจรับพัสดุเดิม (${cleanRecvDate})`,
            };
          }
        }

        const hasConsProcId = hasColumn('considerations', 'procurement_id');
        const existing = hasConsProcId
          ? await tx.query(
              `SELECT * FROM considerations WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
              [procurementId, proc.request_id]
            )
          : await tx.query(`SELECT * FROM considerations WHERE request_id = ?`, [
              proc.request_id,
            ]);

        const oldDate = existing[0]?.consideration_date
          ? normalizeDbDate(existing[0].consideration_date)
          : null;
        const manualNumber = considerationNumber ? String(considerationNumber).trim() : '';
        const shouldCheckChronology = existing.length === 0 || cleanConsDate !== oldDate;

        let wasBackdatedOverride = false;
        let chronoLatestDate: string | null = null;
        let chronoLatestNumber: string | null = null;

        if (shouldCheckChronology) {
          const chrono = await checkStepBackdatedChronologyTx(tx, {
            step: 'CONSIDERATION',
            targetDate: cleanConsDate,
            departmentId: proc.department_id,
            fiscalYear: procFiscalYear,
            excludeProcurementId: procurementId,
          });
          if (!chrono.valid) {
            if (!isForced) {
              const willAutoIssue =
                !manualNumber && !(existing.length > 0 && existing[0].consideration_number);
              const prefix = extractMasterSequencePrefix(proc.request_id);
              const preview = willAutoIssue
                ? await previewNextNumbersTx(tx, {
                    type: proc.type,
                    amount: null,
                    requestDate: cleanProcReqDate,
                    departmentId: proc.department_id,
                    explicitPrefix: prefix,
                  })
                : null;
              const warningDetails: BackdateWarningDetails = {
                step: 'CONSIDERATION',
                requestedDate: cleanConsDate,
                latestDate: chrono.latestDate || cleanConsDate,
                latestNumber: chrono.latestNumber || null,
                expectedDocumentNumber: willAutoIssue
                  ? preview?.previewRequestId || null
                  : manualNumber || existing[0]?.consideration_number || null,
                fiscalYear: procFiscalYear,
                issuesNumber: willAutoIssue,
                recordType: proc.type,
              };
              return {
                status: 'WARNING' as const,
                message:
                  chrono.message ||
                  'วันที่รายงานขอ/พิจารณาย้อนหลังกว่ารายการล่าสุด ยืนยันการบันทึกย้อนหลังหรือไม่?',
                warningDetails,
              };
            }
            wasBackdatedOverride = true;
            chronoLatestDate = chrono.latestDate || null;
            chronoLatestNumber = chrono.latestNumber || null;
          }
        }

        let finalNumber = manualNumber;
        if (!finalNumber) {
          if (existing.length > 0 && existing[0].consideration_number) {
            finalNumber = existing[0].consideration_number;
          } else {
            const prefix = extractMasterSequencePrefix(proc.request_id);
            finalNumber = await generateMasterSequenceTx(tx, {
              deptId: proc.department_id,
              explicitPrefix: prefix,
              requestDate: cleanProcReqDate,
            });
          }
        }

        const now = Date.now();
        if (existing.length > 0) {
          const setClauses = ['consideration_number = ?', 'consideration_date = ?'];
          const setParams: any[] = [finalNumber, cleanConsDate];
          if (hasConsProcId) {
            setClauses.push('procurement_id = ?');
            setParams.push(procurementId);
          }
          if (hasColumn('considerations', 'updated_at')) {
            setClauses.push('updated_at = ?');
            setParams.push(formatDbTimestamp('considerations', 'updated_at', now));
          }
          setParams.push(existing[0].id);

          await tx.execute(
            `UPDATE considerations SET ${setClauses.join(', ')} WHERE id = ?`,
            setParams
          );
        } else {
          const consCols = [
            'id',
            'request_id',
            'consideration_number',
            'consideration_date',
          ];
          const consVals: any[] = [
            `cons_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            proc.request_id,
            finalNumber,
            cleanConsDate,
          ];
          if (hasConsProcId) {
            consCols.push('procurement_id');
            consVals.push(procurementId);
          }
          if (hasColumn('considerations', 'created_by')) {
            consCols.push('created_by');
            consVals.push(req.user!.id);
          }
          if (hasColumn('considerations', 'created_at')) {
            consCols.push('created_at');
            consVals.push(formatDbTimestamp('considerations', 'created_at', now));
          }
          if (hasColumn('considerations', 'updated_at')) {
            consCols.push('updated_at');
            consVals.push(formatDbTimestamp('considerations', 'updated_at', now));
          }

          await tx.execute(
            `INSERT INTO considerations (${consCols.join(', ')}) VALUES (${consCols.map(() => '?').join(', ')})`,
            consVals
          );
        }

        return {
          status: 'SAVED' as const,
          considerationNumber: finalNumber,
          considerationDate: cleanConsDate,
          oldNumber: existing[0]?.consideration_number || null,
          oldDate,
          wasBackdatedOverride,
          chronoLatestDate,
          chronoLatestNumber,
        };
      }, { operation: 'save_consideration' });

      if (result.status === 'HARD_ERROR') {
        res.status(400).json({
          success: false,
          message: result.message,
        });
        return;
      }

      if (result.status === 'WARNING') {
        res.status(409).json({
          success: false,
          isWarning: true,
          message: result.message,
          warningDetails: result.warningDetails,
        });
        return;
      }

      const changes: AuditFieldChange[] = [
        {
          field: 'considerationNumber',
          label: 'เลขที่รายงานขอ/พิจารณา',
          oldValue: result.oldNumber || '-',
          newValue: result.considerationNumber,
        },
        {
          field: 'considerationDate',
          label: 'วันที่รายงานขอ/พิจารณา',
          oldValue: result.oldDate || '-',
          newValue: result.considerationDate,
        },
      ];
      if (result.wasBackdatedOverride) {
        changes.push({
          field: 'backdatedOverride',
          label: 'ยืนยันบันทึกย้อนหลัง',
          oldValue: result.chronoLatestDate
            ? `${result.chronoLatestNumber || '-'} (${result.chronoLatestDate})`
            : '-',
          newValue: `ยืนยันบันทึกวันที่ ${result.considerationDate}`,
        });
      }

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'UPDATE',
        recordId: procurementId,
        requestId: proc.request_id,
        details: `บันทึกผลพิจารณา/รายงานขอ เลขที่ ${result.considerationNumber} ลงวันที่ ${result.considerationDate}${
          result.wasBackdatedOverride ? ' · [ยืนยันบันทึกย้อนหลัง]' : ''
        }`,
        changes,
      });

      res.json({
        success: true,
        considerationNumber: result.considerationNumber,
        considerationDate: result.considerationDate,
        fiscalYear: procFiscalYear,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูลผลพิจารณา',
      });
    }
  }
);

router.put(
  '/procurements/:id/receiving',
  requireAuth,
  requireRole(['ADMIN', 'USER']),
  async (req: Request, res: Response) => {
    const procurementId = req.params.id;
    const { deliveryNoteNo, receiveDate, force } = req.body || {};
    const isForced = force === true;

    if (!receiveDate || !String(receiveDate).trim()) {
      res.status(400).json({
        success: false,
        message: 'กรุณาระบุวันที่ตรวจรับพัสดุ',
      });
      return;
    }

    const cleanRecvDate = normalizeDbDate(receiveDate);
    if (!isValidIsoDateString(cleanRecvDate)) {
      res.status(400).json({
        success: false,
        message: 'รูปแบบวันที่ตรวจรับพัสดุไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)',
      });
      return;
    }

    try {
      const procRows = await dbQuery(`SELECT * FROM procurements WHERE id = ?`, [
        procurementId,
      ]);
      if (procRows.length === 0) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการทะเบียนหลัก' });
        return;
      }
      const proc = procRows[0];

      if (Boolean(Number(proc.is_deleted ?? 0))) {
        res.status(404).json({
          success: false,
          message: 'ไม่พบรายการทะเบียนหลัก (รายการอยู่ในถังขยะ)',
        });
        return;
      }

      if (
        req.user!.role !== 'ADMIN' &&
        proc.created_by !== req.user!.id &&
        proc.department_id !== req.user!.departmentId
      ) {
        res.status(403).json({
          success: false,
          message: 'คุณไม่มีสิทธิ์บันทึกผลตรวจรับของหน่วยงานอื่น',
        });
        return;
      }

      const cleanProcReqDate = normalizeDbDate(proc.request_date);
      const procFiscalYear = Number(proc.fiscal_year || getFiscalYear(cleanProcReqDate));

      if (Boolean(Number(proc.is_locked ?? 0)) && req.user!.role !== 'ADMIN') {
        res.status(403).json({
          success: false,
          message: 'รายการนี้ถูกล็อกข้อมูล ไม่อนุญาตให้แก้ไขข้อมูลการตรวจรับ',
        });
        return;
      }

      if (cleanRecvDate < cleanProcReqDate) {
        res.status(400).json({
          success: false,
          message: `วันที่ตรวจรับ (${cleanRecvDate}) ต้องไม่ย้อนหลังกว่าวันที่คำขอ (${cleanProcReqDate})`,
        });
        return;
      }

      const result = await withTransaction(async (tx) => {
        const hasConsProcId = hasColumn('considerations', 'procurement_id');
        const linkedCons = hasConsProcId
          ? await tx.query<{ consideration_date: string }>(
              `SELECT consideration_date FROM considerations WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
              [procurementId, proc.request_id]
            )
          : await tx.query<{ consideration_date: string }>(
              `SELECT consideration_date FROM considerations WHERE request_id = ?`,
              [proc.request_id]
            );
        if (linkedCons.length > 0 && linkedCons[0].consideration_date) {
          const cleanConsDate = normalizeDbDate(linkedCons[0].consideration_date);
          if (cleanConsDate && cleanRecvDate < cleanConsDate) {
            return {
              status: 'HARD_ERROR' as const,
              message: `วันที่ตรวจรับ (${cleanRecvDate}) ต้องไม่ย้อนหลังกว่าวันที่รายงานขอ/พิจารณา (${cleanConsDate})`,
            };
          }
        }

        const hasRecvProcId = hasColumn('receivings', 'procurement_id');
        const existing = hasRecvProcId
          ? await tx.query(
              `SELECT * FROM receivings WHERE procurement_id = ? OR (procurement_id IS NULL AND request_id = ?)`,
              [procurementId, proc.request_id]
            )
          : await tx.query(`SELECT * FROM receivings WHERE request_id = ?`, [
              proc.request_id,
            ]);

        const oldDate = existing[0]?.receive_date
          ? normalizeDbDate(existing[0].receive_date)
          : null;
        const manualNumber = deliveryNoteNo ? String(deliveryNoteNo).trim() : '';
        const shouldCheckChronology = existing.length === 0 || cleanRecvDate !== oldDate;

        let wasBackdatedOverride = false;
        let chronoLatestDate: string | null = null;
        let chronoLatestNumber: string | null = null;

        if (shouldCheckChronology) {
          const chrono = await checkStepBackdatedChronologyTx(tx, {
            step: 'RECEIVING',
            targetDate: cleanRecvDate,
            departmentId: proc.department_id,
            fiscalYear: procFiscalYear,
            excludeProcurementId: procurementId,
          });
          if (!chrono.valid) {
            if (!isForced) {
              const willAutoIssue =
                !manualNumber && !(existing.length > 0 && existing[0].delivery_note_no);
              const prefix = extractMasterSequencePrefix(proc.request_id);
              const preview = willAutoIssue
                ? await previewNextNumbersTx(tx, {
                    type: proc.type,
                    amount: null,
                    requestDate: cleanProcReqDate,
                    departmentId: proc.department_id,
                    explicitPrefix: prefix,
                  })
                : null;
              const warningDetails: BackdateWarningDetails = {
                step: 'RECEIVING',
                requestedDate: cleanRecvDate,
                latestDate: chrono.latestDate || cleanRecvDate,
                latestNumber: chrono.latestNumber || null,
                expectedDocumentNumber: willAutoIssue
                  ? preview?.previewRequestId || null
                  : manualNumber || existing[0]?.delivery_note_no || null,
                fiscalYear: procFiscalYear,
                issuesNumber: willAutoIssue,
                recordType: proc.type,
              };
              return {
                status: 'WARNING' as const,
                message:
                  chrono.message ||
                  'วันที่ตรวจรับพัสดุย้อนหลังกว่ารายการล่าสุด ยืนยันการบันทึกย้อนหลังหรือไม่?',
                warningDetails,
              };
            }
            wasBackdatedOverride = true;
            chronoLatestDate = chrono.latestDate || null;
            chronoLatestNumber = chrono.latestNumber || null;
          }
        }

        let finalNumber = manualNumber;
        if (!finalNumber) {
          if (existing.length > 0 && existing[0].delivery_note_no) {
            finalNumber = existing[0].delivery_note_no;
          } else {
            const prefix = extractMasterSequencePrefix(proc.request_id);
            finalNumber = await generateMasterSequenceTx(tx, {
              deptId: proc.department_id,
              explicitPrefix: prefix,
              requestDate: cleanProcReqDate,
            });
          }
        }

        const now = Date.now();
        if (existing.length > 0) {
          const setClauses = ['delivery_note_no = ?', 'receive_date = ?'];
          const setParams: any[] = [finalNumber, cleanRecvDate];
          if (hasRecvProcId) {
            setClauses.push('procurement_id = ?');
            setParams.push(procurementId);
          }
          if (hasColumn('receivings', 'updated_at')) {
            setClauses.push('updated_at = ?');
            setParams.push(formatDbTimestamp('receivings', 'updated_at', now));
          }
          setParams.push(existing[0].id);

          await tx.execute(
            `UPDATE receivings SET ${setClauses.join(', ')} WHERE id = ?`,
            setParams
          );
        } else {
          const recvCols = [
            'id',
            'request_id',
            'delivery_note_no',
            'receive_date',
          ];
          const recvVals: any[] = [
            `recv_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            proc.request_id,
            finalNumber,
            cleanRecvDate,
          ];
          if (hasRecvProcId) {
            recvCols.push('procurement_id');
            recvVals.push(procurementId);
          }
          if (hasColumn('receivings', 'created_by')) {
            recvCols.push('created_by');
            recvVals.push(req.user!.id);
          }
          if (hasColumn('receivings', 'created_at')) {
            recvCols.push('created_at');
            recvVals.push(formatDbTimestamp('receivings', 'created_at', now));
          }
          if (hasColumn('receivings', 'updated_at')) {
            recvCols.push('updated_at');
            recvVals.push(formatDbTimestamp('receivings', 'updated_at', now));
          }

          await tx.execute(
            `INSERT INTO receivings (${recvCols.join(', ')}) VALUES (${recvCols.map(() => '?').join(', ')})`,
            recvVals
          );
        }

        return {
          status: 'SAVED' as const,
          deliveryNoteNo: finalNumber,
          receiveDate: cleanRecvDate,
          oldNumber: existing[0]?.delivery_note_no || null,
          oldDate,
          wasBackdatedOverride,
          chronoLatestDate,
          chronoLatestNumber,
        };
      }, { operation: 'save_receiving' });

      if (result.status === 'HARD_ERROR') {
        res.status(400).json({
          success: false,
          message: result.message,
        });
        return;
      }

      if (result.status === 'WARNING') {
        res.status(409).json({
          success: false,
          isWarning: true,
          message: result.message,
          warningDetails: result.warningDetails,
        });
        return;
      }

      const changes: AuditFieldChange[] = [
        {
          field: 'deliveryNoteNo',
          label: 'เลขที่ผลพิจารณา/ตรวจรับ',
          oldValue: result.oldNumber || '-',
          newValue: result.deliveryNoteNo,
        },
        {
          field: 'receiveDate',
          label: 'วันที่ตรวจรับพัสดุ',
          oldValue: result.oldDate || '-',
          newValue: result.receiveDate,
        },
      ];
      if (result.wasBackdatedOverride) {
        changes.push({
          field: 'backdatedOverride',
          label: 'ยืนยันบันทึกย้อนหลัง',
          oldValue: result.chronoLatestDate
            ? `${result.chronoLatestNumber || '-'} (${result.chronoLatestDate})`
            : '-',
          newValue: `ยืนยันบันทึกวันที่ ${result.receiveDate}`,
        });
      }

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'UPDATE',
        recordId: procurementId,
        requestId: proc.request_id,
        details: `บันทึกผลตรวจรับพัสดุ เลขที่ ${result.deliveryNoteNo} ลงวันที่ ${result.receiveDate}${
          result.wasBackdatedOverride ? ' · [ยืนยันบันทึกย้อนหลัง]' : ''
        }`,
        changes,
      });

      res.json({
        success: true,
        deliveryNoteNo: result.deliveryNoteNo,
        receiveDate: result.receiveDate,
        fiscalYear: procFiscalYear,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูลการตรวจรับ',
      });
    }
  }
);

// ============================================================================
// 6. ระบบจัดการข้อมูลหลัก (Master Data Endpoints: กลุ่มงาน, ฝ่าย/งาน, หมวดพัสดุ)
//    - ป้องกันการลบข้อมูลหลักที่มีรายการทะเบียนอ้างอิงอยู่แล้ว (Reference Integrity Guard)
// ============================================================================

router.get('/work-groups', requireAuth, async (_req: Request, res: Response) => {
  const [wgs, depts] = await Promise.all([
    dbQuery(`SELECT * FROM work_groups ORDER BY id`),
    dbQuery(`SELECT work_group_id, COUNT(*) AS cnt FROM departments GROUP BY work_group_id`),
  ]);
  const refMap = new Map<string, number>();
  for (const d of depts) refMap.set(d.work_group_id, Number(d.cnt));

  res.json(
    wgs.map((w) => ({
      id: w.id,
      name: w.name,
      prefix: w.prefix || '',
      isActive: w.is_active === null || w.is_active === undefined ? true : Boolean(Number(w.is_active)),
      referenceCount: refMap.get(w.id) || 0,
    }))
  );
});

router.post(
  '/work-groups',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { id, name, prefix, isActive } = req.body || {};
    if (!name || !String(name).trim()) {
      res.status(400).json({ success: false, message: 'กรุณาระบุชื่อกลุ่มงาน' });
      return;
    }
    const newId = id || `wg_${Date.now()}`;
    const now = Date.now();
    const cols = ['id', 'name', 'prefix'];
    const vals: any[] = [
      newId,
      String(name).trim(),
      prefix ? String(prefix).trim() : '',
    ];
    if (hasColumn('work_groups', 'is_active')) {
      cols.push('is_active');
      vals.push(isActive !== false ? 1 : 0);
    }
    if (hasColumn('work_groups', 'created_at')) {
      cols.push('created_at');
      vals.push(formatDbTimestamp('work_groups', 'created_at', now));
    }
    if (hasColumn('work_groups', 'updated_at')) {
      cols.push('updated_at');
      vals.push(formatDbTimestamp('work_groups', 'updated_at', now));
    }

    await dbExecute(
      `INSERT INTO work_groups (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      vals
    );
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'MASTER_DATA_UPDATE',
      recordId: newId,
      details: `เพิ่มกลุ่มงานใหม่: ${String(name).trim()} (Prefix: ${prefix || '-'})`,
    });
    res.status(201).json({ success: true, id: newId });
  }
);

router.patch(
  '/work-groups/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { name, prefix, isActive } = req.body || {};
    const updates: string[] = [];
    const params: any[] = [];
    if (name !== undefined) {
      updates.push('name = ?');
      params.push(String(name).trim());
    }
    if (prefix !== undefined) {
      updates.push('prefix = ?');
      params.push(String(prefix).trim());
    }
    if (isActive !== undefined && hasColumn('work_groups', 'is_active')) {
      updates.push('is_active = ?');
      params.push(isActive ? 1 : 0);
    }
    if (hasColumn('work_groups', 'updated_at')) {
      updates.push('updated_at = ?');
      params.push(formatDbTimestamp('work_groups', 'updated_at', Date.now()));
    }
    if (updates.length > 0) {
      params.push(req.params.id);
      await dbExecute(
        `UPDATE work_groups SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'MASTER_DATA_UPDATE',
      recordId: req.params.id,
      details: `แก้ไขข้อมูลกลุ่มงาน (${req.params.id})`,
    });
    res.json({ success: true });
  }
);

router.delete(
  '/work-groups/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const refs = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM departments WHERE work_group_id = ?`,
      [req.params.id]
    );
    if ((refs[0]?.cnt ?? 0) > 0) {
      res.status(409).json({
        success: false,
        message: `ห้ามลบกลุ่มงานที่มีฝ่าย/งานสังกัดอยู่ (${refs[0].cnt} ฝ่าย) กรุณาใช้การปิดใช้งาน (Inactive) แทน`,
      });
      return;
    }
    await dbExecute(`DELETE FROM work_groups WHERE id = ?`, [req.params.id]);
    res.json({ success: true });
  }
);

router.get('/departments', requireAuth, async (_req: Request, res: Response) => {
  const [depts, procRefs, userRefs] = await Promise.all([
    dbQuery(`SELECT * FROM departments ORDER BY id`),
    dbQuery(`SELECT department_id, COUNT(*) AS cnt FROM procurements GROUP BY department_id`),
    dbQuery(`SELECT department_id, COUNT(*) AS cnt FROM users GROUP BY department_id`),
  ]);

  const refMap = new Map<string, number>();
  for (const r of procRefs) {
    refMap.set(r.department_id, (refMap.get(r.department_id) || 0) + Number(r.cnt));
  }
  for (const u of userRefs) {
    refMap.set(u.department_id, (refMap.get(u.department_id) || 0) + Number(u.cnt));
  }

  res.json(
    depts.map((d) => ({
      id: d.id,
      name: d.name,
      prefix: d.prefix || '',
      requestPrefix: d.request_prefix || d.doc_prefix || '',
      workGroupId: d.work_group_id || '',
      isActive: d.is_active === null || d.is_active === undefined ? true : Boolean(Number(d.is_active)),
      referenceCount: refMap.get(d.id) || 0,
    }))
  );
});

router.post(
  '/departments',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { id, name, prefix, requestPrefix, workGroupId, isActive } = req.body || {};
    if (!name || !workGroupId) {
      res.status(400).json({
        success: false,
        message: 'กรุณาระบุชื่อฝ่าย/งาน และกลุ่มงานต้นสังกัด',
      });
      return;
    }
    const newId = id || `dept_${Date.now()}`;
    const now = Date.now();
    const cols = ['id', 'name', 'prefix', 'work_group_id'];
    const vals: any[] = [
      newId,
      String(name).trim(),
      prefix ? String(prefix).trim() : '',
      String(workGroupId),
    ];
    if (hasColumn('departments', 'request_prefix')) {
      cols.push('request_prefix');
      vals.push(requestPrefix ? String(requestPrefix).trim() : 'สพ.');
    }
    if (hasColumn('departments', 'doc_prefix')) {
      cols.push('doc_prefix');
      vals.push(requestPrefix ? String(requestPrefix).trim() : 'สพ.');
    }
    if (hasColumn('departments', 'is_active')) {
      cols.push('is_active');
      vals.push(isActive !== false ? 1 : 0);
    }
    if (hasColumn('departments', 'created_at')) {
      cols.push('created_at');
      vals.push(formatDbTimestamp('departments', 'created_at', now));
    }
    if (hasColumn('departments', 'updated_at')) {
      cols.push('updated_at');
      vals.push(formatDbTimestamp('departments', 'updated_at', now));
    }

    await dbExecute(
      `INSERT INTO departments (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      vals
    );
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'MASTER_DATA_UPDATE',
      recordId: newId,
      details: `เพิ่มฝ่าย/งานใหม่: ${String(name).trim()} (คำนำหน้าเลขคำขอ: ${requestPrefix || 'สพ.'})`,
    });
    res.status(201).json({ success: true, id: newId });
  }
);

router.patch(
  '/departments/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { name, prefix, requestPrefix, workGroupId, isActive } = req.body || {};
    const updates: string[] = [];
    const params: any[] = [];
    if (name !== undefined) {
      updates.push('name = ?');
      params.push(String(name).trim());
    }
    if (prefix !== undefined) {
      updates.push('prefix = ?');
      params.push(String(prefix).trim());
    }
    if (requestPrefix !== undefined) {
      if (hasColumn('departments', 'request_prefix')) {
        updates.push('request_prefix = ?');
        params.push(String(requestPrefix).trim());
      }
      if (hasColumn('departments', 'doc_prefix')) {
        updates.push('doc_prefix = ?');
        params.push(String(requestPrefix).trim());
      }
    }
    if (workGroupId !== undefined) {
      updates.push('work_group_id = ?');
      params.push(String(workGroupId));
    }
    if (isActive !== undefined && hasColumn('departments', 'is_active')) {
      updates.push('is_active = ?');
      params.push(isActive ? 1 : 0);
    }
    if (hasColumn('departments', 'updated_at')) {
      updates.push('updated_at = ?');
      params.push(formatDbTimestamp('departments', 'updated_at', Date.now()));
    }
    if (updates.length > 0) {
      params.push(req.params.id);
      await dbExecute(`UPDATE departments SET ${updates.join(', ')} WHERE id = ?`, params);
    }
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'MASTER_DATA_UPDATE',
      recordId: req.params.id,
      details: `แก้ไขข้อมูลฝ่าย/งาน (${req.params.id})`,
    });
    res.json({ success: true });
  }
);

router.delete(
  '/departments/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const hasCatDept = hasColumn('procurement_categories', 'department_id');
    const [procRefs, userRefs, catRefs] = await Promise.all([
      dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM procurements WHERE department_id = ?`,
        [req.params.id]
      ),
      dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM users WHERE department_id = ?`,
        [req.params.id]
      ),
      hasCatDept
        ? dbQuery<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM procurement_categories WHERE department_id = ?`,
            [req.params.id]
          )
        : Promise.resolve([{ cnt: 0 }]),
    ]);
    const totalRefs =
      Number(procRefs[0]?.cnt || 0) +
      Number(userRefs[0]?.cnt || 0) +
      Number(catRefs[0]?.cnt || 0);
    if (totalRefs > 0) {
      res.status(409).json({
        success: false,
        message: `ห้ามลบฝ่าย/งานที่ถูกอ้างอิงอยู่ (${totalRefs} รายการ) กรุณาใช้การปิดใช้งานแทน`,
      });
      return;
    }
    await dbExecute(`DELETE FROM departments WHERE id = ?`, [req.params.id]);
    res.json({ success: true });
  }
);

router.get('/categories', requireAuth, async (_req: Request, res: Response) => {
  const [cats, procRefs] = await Promise.all([
    dbQuery(`SELECT * FROM procurement_categories ORDER BY id`),
    dbQuery(`SELECT category, COUNT(*) AS cnt FROM procurements GROUP BY category`),
  ]);
  const refMap = new Map<string, number>();
  for (const r of procRefs) refMap.set(r.category, Number(r.cnt));

  res.json(
    cats.map((c) => ({
      id: c.id,
      name: c.name,
      departmentId: c.department_id || '',
      isActive: c.is_active === null || c.is_active === undefined ? true : Boolean(Number(c.is_active)),
      referenceCount: refMap.get(c.name) || 0,
    }))
  );
});

router.post(
  '/categories',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { id, name, departmentId, isActive } = req.body || {};
    if (!name || !String(name).trim()) {
      res.status(400).json({ success: false, message: 'กรุณาระบุชื่อหมวดพัสดุ' });
      return;
    }
    const newId = id || `cat_${Date.now()}`;
    const now = Date.now();
    const cols = ['id', 'name'];
    const vals: any[] = [newId, String(name).trim()];
    if (hasColumn('procurement_categories', 'department_id')) {
      cols.push('department_id');
      vals.push(departmentId || 'dept_1');
    }
    if (hasColumn('procurement_categories', 'is_active')) {
      cols.push('is_active');
      vals.push(isActive !== false ? 1 : 0);
    }
    if (hasColumn('procurement_categories', 'created_at')) {
      cols.push('created_at');
      vals.push(formatDbTimestamp('procurement_categories', 'created_at', now));
    }
    if (hasColumn('procurement_categories', 'updated_at')) {
      cols.push('updated_at');
      vals.push(formatDbTimestamp('procurement_categories', 'updated_at', now));
    }

    await dbExecute(
      `INSERT INTO procurement_categories (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      vals
    );
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'MASTER_DATA_UPDATE',
      recordId: newId,
      details: `เพิ่มหมวดพัสดุใหม่: ${String(name).trim()}`,
    });
    res.status(201).json({ success: true, id: newId });
  }
);

router.patch(
  '/categories/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { name, departmentId, isActive } = req.body || {};
    const updates: string[] = [];
    const params: any[] = [];
    if (name !== undefined) {
      updates.push('name = ?');
      params.push(String(name).trim());
    }
    if (departmentId !== undefined && hasColumn('procurement_categories', 'department_id')) {
      updates.push('department_id = ?');
      params.push(String(departmentId));
    }
    if (isActive !== undefined && hasColumn('procurement_categories', 'is_active')) {
      updates.push('is_active = ?');
      params.push(isActive ? 1 : 0);
    }
    if (hasColumn('procurement_categories', 'updated_at')) {
      updates.push('updated_at = ?');
      params.push(formatDbTimestamp('procurement_categories', 'updated_at', Date.now()));
    }
    if (updates.length > 0) {
      params.push(req.params.id);
      await dbExecute(
        `UPDATE procurement_categories SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }
    res.json({ success: true });
  }
);

router.delete(
  '/categories/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const catRows = await dbQuery<{ name: string }>(
      `SELECT name FROM procurement_categories WHERE id = ?`,
      [req.params.id]
    );
    if (catRows.length === 0) {
      res.status(404).json({ success: false, message: 'ไม่พบหมวดพัสดุ' });
      return;
    }
    const refs = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM procurements WHERE category = ?`,
      [catRows[0].name]
    );
    if ((refs[0]?.cnt ?? 0) > 0) {
      // Soft-deactivate instead of hard delete when referenced
      if (hasColumn('procurement_categories', 'is_active')) {
        if (hasColumn('procurement_categories', 'updated_at')) {
          await dbExecute(
            `UPDATE procurement_categories SET is_active = 0, updated_at = ? WHERE id = ?`,
            [formatDbTimestamp('procurement_categories', 'updated_at', Date.now()), req.params.id]
          );
        } else {
          await dbExecute(
            `UPDATE procurement_categories SET is_active = 0 WHERE id = ?`,
            [req.params.id]
          );
        }
      }
      res.json({
        success: true,
        deactivatedOnly: true,
        message: `หมวดพัสดุถูกอ้างอิงในทะเบียน ${refs[0].cnt} รายการ ระบบจึงปรับสถานะเป็นปิดใช้งาน (Inactive) แทนการลบ`,
      });
      return;
    }
    await dbExecute(`DELETE FROM procurement_categories WHERE id = ?`, [req.params.id]);
    res.json({ success: true });
  }
);

// ============================================================================
// 7. ระบบจัดการบัญชีผู้ใช้งานและการอนุมัติสมาชิกใหม่ (ADMIN Only)
//    - มีระบบป้องกันการถอดสิทธิ์หรือระงับบัญชี ADMIN คนสุดท้ายของโรงพยาบาล (Last Admin Guard)
// ============================================================================

router.get(
  '/users',
  requireAuth,
  requireRole(['ADMIN']),
  async (_req: Request, res: Response) => {
    const users = await dbQuery(`SELECT * FROM users ORDER BY created_at DESC`);
    res.json(
      users.map((u) => {
        const createdAtMs = parseDbTimestamp(u.created_at);
        return {
          id: u.id,
          username: u.username,
          name: u.name,
          email: u.email || '',
          role: u.role || 'USER',
          departmentId: u.department_id || '',
          status: u.status ? String(u.status).toUpperCase() : 'ACTIVE',
          providerId: u.provider_id ?? null,
          position: u.position ?? null,
          licenseNo: u.license_no ?? null,
          approvedBy: u.approved_by ?? null,
          approvedAt: u.approved_at ? parseDbTimestamp(u.approved_at) : null,
          createdAt: createdAtMs,
          updatedAt: parseDbTimestamp(u.updated_at) || createdAtMs,
        };
      })
    );
  }
);

router.post(
  '/users',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { username, password, name, email, role, departmentId, status, position, providerId, licenseNo } =
      req.body || {};

    if (!username || !password || !name) {
      res.status(400).json({
        success: false,
        message: 'กรุณาระบุ Username, รหัสผ่าน และชื่อ-นามสกุล',
      });
      return;
    }

    const existing = await dbQuery(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`, [
      String(username).trim(),
    ]);
    if (existing.length > 0) {
      res.status(409).json({
        success: false,
        message: 'Username นี้มีอยู่ในระบบแล้ว',
      });
      return;
    }

    const newId = `usr_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const now = Date.now();
    const hashed = bcrypt.hashSync(String(password).trim(), 10);

    const cols = ['id', 'username', 'password', 'name', 'role', 'department_id', 'status'];
    const vals: any[] = [
      newId,
      String(username).trim(),
      hashed,
      String(name).trim(),
      role || 'USER',
      departmentId || 'dept_1',
      status || 'ACTIVE',
    ];

    if (hasColumn('users', 'email')) {
      cols.push('email');
      vals.push(email ? String(email).trim() : '');
    }

    if (hasColumn('users', 'provider_id')) {
      cols.push('provider_id');
      vals.push(providerId || null);
    }
    if (hasColumn('users', 'position')) {
      cols.push('position');
      vals.push(position || null);
    }
    if (hasColumn('users', 'license_no')) {
      cols.push('license_no');
      vals.push(licenseNo || null);
    }
    if (hasColumn('users', 'approved_by')) {
      cols.push('approved_by');
      vals.push(req.user!.id);
    }
    if (hasColumn('users', 'approved_at')) {
      cols.push('approved_at');
      vals.push(formatDbTimestamp('users', 'approved_at', now));
    }
    if (hasColumn('users', 'created_at')) {
      cols.push('created_at');
      vals.push(formatDbTimestamp('users', 'created_at', now));
    }
    if (hasColumn('users', 'updated_at')) {
      cols.push('updated_at');
      vals.push(formatDbTimestamp('users', 'updated_at', now));
    }

    await dbExecute(
      `INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      vals
    );

    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'USER_UPDATE',
      recordId: newId,
      details: `สร้างบัญชีผู้ใช้งานใหม่: ${name} (@${username}, สิทธิ์ ${role || 'USER'})`,
    });

    res.status(201).json({ success: true, id: newId });
  }
);

router.patch(
  '/users/:id',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const targetId = req.params.id;
    const { name, email, role, departmentId, status, newPassword, position, providerId, licenseNo } =
      req.body || {};

    const targetRows = await dbQuery(`SELECT * FROM users WHERE id = ?`, [targetId]);
    if (targetRows.length === 0) {
      res.status(404).json({ success: false, message: 'ไม่พบบัญชีผู้ใช้งาน' });
      return;
    }
    const targetUser = targetRows[0];
    const targetUserStatus = targetUser.status ? String(targetUser.status).toUpperCase() : 'ACTIVE';

    // Guard against removing or suspending the last active ADMIN
    if (
      targetUser.role === 'ADMIN' &&
      targetUserStatus === 'ACTIVE' &&
      ((role && role !== 'ADMIN') || (status && status !== 'ACTIVE'))
    ) {
      const activeAdmins = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND (status = 'ACTIVE' OR status IS NULL)`
      );
      if ((activeAdmins[0]?.cnt ?? 0) <= 1) {
        res.status(409).json({
          success: false,
          message:
            'ไม่อนุญาตให้ถอดสิทธิ์หรือระงับผู้ดูแลระบบ (ADMIN) คนสุดท้ายของระบบ',
        });
        return;
      }
    }

    const updates: string[] = [];
    const params: any[] = [];
    const changes: AuditFieldChange[] = [];

    if (name !== undefined && name !== targetUser.name) {
      updates.push('name = ?');
      params.push(String(name).trim());
      changes.push({ field: 'name', label: 'ชื่อ-สกุล', oldValue: targetUser.name, newValue: name });
    }
    if (email !== undefined && email !== targetUser.email && hasColumn('users', 'email')) {
      updates.push('email = ?');
      params.push(String(email).trim());
    }
    if (role !== undefined && role !== targetUser.role) {
      updates.push('role = ?');
      params.push(role);
      changes.push({ field: 'role', label: 'บทบาท', oldValue: targetUser.role, newValue: role });
    }
    if (departmentId !== undefined && departmentId !== targetUser.department_id) {
      updates.push('department_id = ?');
      params.push(departmentId);
      changes.push({
        field: 'departmentId',
        label: 'หน่วยงาน',
        oldValue: targetUser.department_id,
        newValue: departmentId,
      });
    }
    if (status !== undefined && status !== targetUserStatus) {
      updates.push('status = ?');
      params.push(status);
      changes.push({ field: 'status', label: 'สถานะ', oldValue: targetUserStatus, newValue: status });
      if (status === 'SUSPENDED') {
        const now = Date.now();
        if (hasTable('sessions')) {
          await dbExecute(`UPDATE sessions SET revoked_at = ? WHERE user_id = ?`, [
            formatDbTimestamp('sessions', 'revoked_at', now),
            targetId,
          ]);
        } else {
          for (const mem of legacyMemorySessions.values()) {
            if (mem.user_id === targetId) mem.revoked_at = now;
          }
        }
      }
    }
    if (position !== undefined && hasColumn('users', 'position')) {
      updates.push('position = ?');
      params.push(position);
    }
    if (providerId !== undefined && hasColumn('users', 'provider_id')) {
      updates.push('provider_id = ?');
      params.push(providerId);
    }
    if (licenseNo !== undefined && hasColumn('users', 'license_no')) {
      updates.push('license_no = ?');
      params.push(licenseNo);
    }
    if (newPassword && String(newPassword).trim()) {
      if (String(newPassword).trim().length < 6) {
        res.status(400).json({
          success: false,
          message: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร',
        });
        return;
      }
      updates.push('password = ?');
      params.push(bcrypt.hashSync(String(newPassword).trim(), 10));
      changes.push({
        field: 'password',
        label: 'รหัสผ่าน',
        oldValue: '********',
        newValue: 'รีเซ็ตรหัสผ่านใหม่โดย ADMIN',
      });
    }

    if (hasColumn('users', 'updated_at')) {
      updates.push('updated_at = ?');
      params.push(formatDbTimestamp('users', 'updated_at', Date.now()));
    }

    if (updates.length > 0) {
      params.push(targetId);
      await dbExecute(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
    }

    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'USER_UPDATE',
      recordId: targetId,
      details: `ปรับปรุงบัญชีผู้ใช้ @${targetUser.username} (${changes.map((c) => c.label).join(', ') || 'ข้อมูลทั่วไป'})`,
      changes,
    });

    res.json({ success: true });
  }
);

router.get(
  '/registrations/pending',
  requireAuth,
  requireRole(['ADMIN']),
  async (_req: Request, res: Response) => {
    const pending = await dbQuery(
      `SELECT * FROM users WHERE status = 'PENDING' ORDER BY created_at DESC`
    );
    res.json(
      pending.map((u) => ({
        id: u.id,
        username: u.username,
        name: u.name,
        email: u.email || '',
        role: u.role || 'USER',
        departmentId: u.department_id || '',
        status: u.status,
        providerId: u.provider_id ?? null,
        position: u.position ?? null,
        licenseNo: u.license_no ?? null,
        createdAt: parseDbTimestamp(u.created_at),
      }))
    );
  }
);

router.post(
  '/registrations/:id/approve',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const targetId = req.params.id;
    const { role } = req.body || {};
    const rows = await dbQuery(`SELECT * FROM users WHERE id = ?`, [targetId]);
    if (rows.length === 0) {
      res.status(404).json({ success: false, message: 'ไม่พบคำขอสมัครสมาชิก' });
      return;
    }
    const now = Date.now();
    const assignedRole = role || rows[0].role || 'USER';
    const setClauses = [`status = 'ACTIVE'`, 'role = ?'];
    const setParams: any[] = [assignedRole];

    if (hasColumn('users', 'approved_by')) {
      setClauses.push('approved_by = ?');
      setParams.push(req.user!.id);
    }
    if (hasColumn('users', 'approved_at')) {
      setClauses.push('approved_at = ?');
      setParams.push(formatDbTimestamp('users', 'approved_at', now));
    }
    if (hasColumn('users', 'updated_at')) {
      setClauses.push('updated_at = ?');
      setParams.push(formatDbTimestamp('users', 'updated_at', now));
    }
    setParams.push(targetId);

    await dbExecute(
      `UPDATE users SET ${setClauses.join(', ')} WHERE id = ?`,
      setParams
    );
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'USER_APPROVE',
      recordId: targetId,
      details: `อนุมัติสิทธิ์ผู้ใช้งาน @${rows[0].username} (${rows[0].name}) เป็นสิทธิ์ ${assignedRole}`,
    });
    res.json({ success: true });
  }
);

router.post(
  '/registrations/:id/reject',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const targetId = req.params.id;
    const { reason } = req.body || {};
    const rows = await dbQuery(`SELECT * FROM users WHERE id = ?`, [targetId]);
    if (rows.length === 0) {
      res.status(404).json({ success: false, message: 'ไม่พบคำขอสมัครสมาชิก' });
      return;
    }
    if (hasColumn('users', 'updated_at')) {
      await dbExecute(
        `UPDATE users SET status = 'SUSPENDED', updated_at = ? WHERE id = ?`,
        [formatDbTimestamp('users', 'updated_at', Date.now()), targetId]
      );
    } else {
      await dbExecute(
        `UPDATE users SET status = 'SUSPENDED' WHERE id = ?`,
        [targetId]
      );
    }
    await writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.name,
      action: 'USER_REJECT',
      recordId: targetId,
      details: `ปฏิเสธคำขอสมัครสมาชิก @${rows[0].username} (${rows[0].name}) เหตุผล: ${
        reason || 'ไม่ผ่านการตรวจสอบสังกัด'
      }`,
    });
    res.json({ success: true });
  }
);

// ============================================================================
// 8. ระบบบันทึกประวัติการใช้งาน (Audit Logs) และการตั้งค่าระบบ (App Settings)
// ============================================================================

router.get(
  '/audit-logs',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    try {
      const { action, search, limit } = req.query;
      const maxRows = Math.min(Number(limit || 500), 2000);
      let logs = await dbQuery(
        `SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ${maxRows}`
      );

      if (action && action !== 'ALL') {
        logs = logs.filter((l) => l.action === String(action));
      }
      if (search && String(search).trim()) {
        const q = String(search).trim().toLowerCase();
        logs = logs.filter(
          (l) =>
            (l.user_name && l.user_name.toLowerCase().includes(q)) ||
            (l.details && l.details.toLowerCase().includes(q)) ||
            (l.request_id && l.request_id.toLowerCase().includes(q)) ||
            (l.record_id && l.record_id.toLowerCase().includes(q))
        );
      }

      res.json(
        logs.map((l) => ({
          id: l.id,
          timestamp: parseDbTimestamp(l.timestamp),
          userId: l.user_id,
          userName: l.user_name,
          action: l.action,
          recordId: l.record_id,
          requestId: l.request_id,
          details: l.details,
          changes: safeParseJsonColumn<AuditFieldChange[]>(l.changes, []),
        }))
      );
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'AUDIT_LOGS_FETCH_FAILED',
        message: 'ไม่สามารถดึงข้อมูลประวัติการใช้งานระบบได้',
      });
    }
  }
);

router.get('/settings', requireAuth, async (_req: Request, res: Response) => {
  try {
    const settings: Record<string, string> = {};
    for (const [k, v] of legacyMemorySettings.entries()) {
      settings[k] = v;
    }
    if (hasTable('app_settings')) {
      const rows = await dbQuery<{ setting_key: string; setting_value: string }>(
        `SELECT setting_key, setting_value FROM app_settings`
      );
      for (const r of rows) settings[r.setting_key] = r.setting_value;
    }
    res.json({ success: true, settings });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      code: 'SETTINGS_FETCH_FAILED',
      message: 'ไม่สามารถดึงข้อมูลการตั้งค่าระบบได้',
    });
  }
});

router.put(
  '/settings',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    try {
      const { settings } = req.body || {};
      if (!settings || typeof settings !== 'object') {
        res.status(400).json({ success: false, message: 'รูปแบบข้อมูลตั้งค่าไม่ถูกต้อง' });
        return;
      }
      const now = Date.now();
      for (const [k, v] of Object.entries(settings)) {
        legacyMemorySettings.set(k, String(v));
        if (hasTable('app_settings')) {
          const existing = await dbQuery(
            `SELECT setting_key FROM app_settings WHERE setting_key = ?`,
            [k]
          );
          if (existing.length > 0) {
            await dbExecute(
              `UPDATE app_settings SET setting_value = ?, updated_at = ?, updated_by = ? WHERE setting_key = ?`,
              [String(v), formatDbTimestamp('app_settings', 'updated_at', now), req.user!.id, k]
            );
          } else {
            await dbExecute(
              `INSERT INTO app_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?, ?, ?, ?)`,
              [k, String(v), formatDbTimestamp('app_settings', 'updated_at', now), req.user!.id]
            );
          }
        }
      }
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'MASTER_DATA_UPDATE',
        details: `ปรับปรุงการตั้งค่าระบบและงบประมาณจัดสรร (${Object.keys(settings).join(', ')})`,
      });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'SETTINGS_UPDATE_FAILED',
        message: 'ไม่สามารถบันทึกการตั้งค่าระบบได้',
      });
    }
  }
);

// ============================================================================
// 9. ระบบสำรองและกู้คืนข้อมูลฝั่งเซิร์ฟเวอร์พร้อมตรวจสอบ SHA-256 Checksum (/backups)
//    - สร้างไฟล์สำรองข้อมูล .json เก็บไว้ที่โฟลเดอร์สำรองข้อมูล
//    - คำนวณค่า Hash SHA-256 เพื่อรับรองความถูกต้องของข้อมูลก่อนกู้คืนทุกครั้ง
// ============================================================================

function getBackupDir(): string {
  // ในโหมด Automated Test หรือเมื่อไม่ได้รันบน Windows Server ให้แยกโฟลเดอร์ Backup ไปที่ Temp Directory
  // เพื่อป้องกันไม่ให้สร้างไฟล์สำรองข้อมูลหรือโฟลเดอร์ data/ ค้างใน Git Repository (P0-09)
  if (process.env.NODE_ENV === 'test' && !process.env.BACKUP_DIR) {
    return path.join(os.tmpdir(), 'samchuk_procurement_test_backups');
  }
  const configured = process.env.BACKUP_DIR?.trim();
  if (configured) {
    if (process.platform !== 'win32' && /^[A-Za-z]:[/\\]/.test(configured)) {
      return path.join(os.tmpdir(), 'samchuk_procurement_backups');
    }
    return path.resolve(configured);
  }
  if (process.platform === 'win32') {
    return 'D:\\Backups\\Procurement';
  }
  return path.join(os.tmpdir(), 'samchuk_procurement_backups');
}

function ensureBackupDir(): string {
  const dir = getBackupDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * ตรวจสอบและจำกัดขอบเขต Path ของไฟล์สำรองข้อมูลเพื่อป้องกัน Path Traversal (เช่น ../../.env)
 */
function resolveSafeBackupFilePath(filename: string): string {
  const baseDir = ensureBackupDir();
  const safeBaseName = path.basename(String(filename || ''));
  const resolved = path.resolve(baseDir, safeBaseName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid backup filename path traversal attempt blocked');
  }
  return resolved;
}

const legacyMemoryBackups = new Map<string, any>();

router.get(
  '/backups',
  requireAuth,
  requireRole(['ADMIN']),
  async (_req: Request, res: Response) => {
    try {
      if (!hasTable('backup_history')) {
        res.json(Array.from(legacyMemoryBackups.values()).sort((a, b) => b.createdAt - a.createdAt));
        return;
      }
      const rows = await dbQuery(`SELECT * FROM backup_history ORDER BY created_at DESC`);
      res.json(
        rows.map((b) => ({
          id: b.id,
          filename: b.filename,
          createdAt: parseDbTimestamp(b.created_at),
          createdBy: b.created_by,
          checksumSha256: b.checksum_sha256,
          sizeBytes: Number(b.size_bytes),
          recordCounts: safeParseJsonColumn<Record<string, number>>(b.record_counts, {}),
          notes: b.notes,
        }))
      );
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'BACKUPS_FETCH_FAILED',
        message: 'ไม่สามารถดึงรายการประวัติไฟล์สำรองข้อมูลได้',
      });
    }
  }
);

router.post(
  '/backups',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    try {
      ensureBackupDir();
      const { notes } = req.body || {};

      const [
        workGroups,
        departments,
        categories,
        rawUsers,
        procurements,
        considerations,
        receivings,
        auditLogs,
        sequences,
        appSettings,
      ] = await Promise.all([
        dbQuery(`SELECT * FROM work_groups`),
        dbQuery(`SELECT * FROM departments`),
        dbQuery(`SELECT * FROM procurement_categories`),
        dbQuery(`SELECT * FROM users`),
        dbQuery(`SELECT * FROM procurements`),
        dbQuery(`SELECT * FROM considerations`),
        dbQuery(`SELECT * FROM receivings`),
        dbQuery(`SELECT * FROM audit_logs`),
        hasTable('document_sequences') ? dbQuery(`SELECT * FROM document_sequences`) : Promise.resolve([]),
        hasTable('app_settings') ? dbQuery(`SELECT * FROM app_settings`) : Promise.resolve([]),
      ]);

      const users = rawUsers.map(({ password: _pw, ...rest }) => rest);

      const counts = {
        workGroups: workGroups.length,
        departments: departments.length,
        categories: categories.length,
        users: users.length,
        procurements: procurements.length,
        considerations: considerations.length,
        receivings: receivings.length,
        auditLogs: auditLogs.length,
        sequences: sequences.length,
      };

      const dataPayload = {
        workGroups,
        departments,
        categories,
        users,
        procurements,
        considerations,
        receivings,
        auditLogs,
        sequences,
        appSettings,
      };

      const canonicalDataJson = JSON.stringify(dataPayload);
      const checksumSha256 = crypto
        .createHash('sha256')
        .update(canonicalDataJson)
        .digest('hex');

      const now = Date.now();
      const backupId = `bkp_${now}_${crypto.randomBytes(2).toString('hex')}`;
      const filename = `samchuk_procurement_backup_${new Date(now)
        .toISOString()
        .replace(/[:.]/g, '-')}.json`;

      const fullEnvelope = {
        schemaVersion: '2.0.0-standalone',
        backupId,
        exportedAt: new Date(now).toISOString(),
        exportedBy: req.user!.name,
        hospital: 'โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี',
        checksumSha256,
        counts,
        data: dataPayload,
      };

      const serialized = JSON.stringify(fullEnvelope, null, 2);
      const filePath = resolveSafeBackupFilePath(filename);
      fs.writeFileSync(filePath, serialized, 'utf8');
      const sizeBytes = Buffer.byteLength(serialized, 'utf8');

      const backupSummary = {
        id: backupId,
        filename,
        createdAt: now,
        createdBy: req.user!.name,
        checksumSha256,
        sizeBytes,
        recordCounts: counts,
        notes: notes || 'สำรองข้อมูลมาตรฐานฝั่งเซิร์ฟเวอร์ (Verified Checksum)',
      };

      if (hasTable('backup_history')) {
        await dbExecute(
          `INSERT INTO backup_history (
            id, filename, created_at, created_by, checksum_sha256, size_bytes, record_counts, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            backupId,
            filename,
            formatDbTimestamp('backup_history', 'created_at', now),
            req.user!.name,
            checksumSha256,
            sizeBytes,
            JSON.stringify(counts),
            notes || 'สำรองข้อมูลมาตรฐานฝั่งเซิร์ฟเวอร์ (Verified Checksum)',
          ]
        );
      } else {
        legacyMemoryBackups.set(backupId, backupSummary);
      }

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'BACKUP_CREATE',
        recordId: backupId,
        details: `สร้างไฟล์สำรองข้อมูลฝั่งเซิร์ฟเวอร์ ${filename} (SHA-256: ${checksumSha256.slice(0, 12)}...)`,
      });

      res.status(201).json({
        success: true,
        backup: backupSummary,
        payload: fullEnvelope,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการสร้างชุดสำรองข้อมูลฝั่งเซิร์ฟเวอร์',
      });
    }
  }
);

router.get(
  '/backups/:id/download',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    try {
      let filename = '';
      if (hasTable('backup_history')) {
        const rows = await dbQuery(`SELECT * FROM backup_history WHERE id = ?`, [req.params.id]);
        if (rows.length > 0) filename = rows[0].filename;
      } else {
        const mem = legacyMemoryBackups.get(req.params.id);
        if (mem) filename = mem.filename;
      }
      if (!filename) {
        res.status(404).json({ success: false, message: 'ไม่พบประวัติไฟล์สำรองข้อมูล' });
        return;
      }
      const filePath = resolveSafeBackupFilePath(filename);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ success: false, message: 'ไม่พบไฟล์สำรองข้อมูลบนดิสก์เซิร์ฟเวอร์' });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${path.basename(filename)}"`
      );
      res.send(fs.readFileSync(filePath, 'utf8'));
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'BACKUP_DOWNLOAD_FAILED',
        message: 'เกิดข้อผิดพลาดในการดาวน์โหลดไฟล์สำรองข้อมูล',
      });
    }
  }
);

router.post(
  '/backups/restore-preview',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    try {
      const { payload, backupId } = req.body || {};
      let targetEnvelope = payload;

      if (typeof targetEnvelope === 'string') {
        try {
          targetEnvelope = JSON.parse(targetEnvelope);
        } catch {
          res.status(400).json({
            success: false,
            code: 'INVALID_BACKUP_JSON',
            message: 'รูปแบบ JSON ของข้อมูลสำรองไม่ถูกต้อง (Malformed Backup JSON)',
          });
          return;
        }
      }

      if (!targetEnvelope && backupId) {
        let filename = '';
        if (hasTable('backup_history')) {
          const rows = await dbQuery(`SELECT * FROM backup_history WHERE id = ?`, [backupId]);
          if (rows.length > 0) filename = rows[0].filename;
        } else {
          const mem = legacyMemoryBackups.get(backupId);
          if (mem) filename = mem.filename;
        }
        if (filename) {
          const filePath = resolveSafeBackupFilePath(filename);
          if (fs.existsSync(filePath)) {
            const rawFile = fs.readFileSync(filePath, 'utf8');
            if (!rawFile || !rawFile.trim()) {
              res.status(400).json({
                success: false,
                code: 'EMPTY_BACKUP_FILE',
                message: 'ไฟล์สำรองข้อมูลว่างเปล่า (Empty Backup File)',
              });
              return;
            }
            try {
              targetEnvelope = JSON.parse(rawFile);
            } catch {
              res.status(400).json({
                success: false,
                code: 'INVALID_BACKUP_JSON',
                message: 'ไฟล์สำรองข้อมูลบนดิสก์มีรูปแบบ JSON ไม่สมบูรณ์ (Malformed Backup JSON)',
              });
              return;
            }
          }
        }
      }

      if (!targetEnvelope || typeof targetEnvelope !== 'object' || !targetEnvelope.data) {
        res.status(400).json({
          success: false,
          code: 'MISSING_BACKUP_ENVELOPE',
          message: 'ไม่พบโครงสร้างข้อมูลสำรองที่ถูกต้อง (Missing data envelope)',
        });
        return;
      }

      const computedHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(targetEnvelope.data))
        .digest('hex');

      const checksumValid =
        !targetEnvelope.checksumSha256 ||
        targetEnvelope.checksumSha256 === computedHash;

      res.json({
        success: true,
        schemaVersion: targetEnvelope.schemaVersion || 'legacy-1.x',
        exportedAt: targetEnvelope.exportedAt,
        exportedBy: targetEnvelope.exportedBy,
        checksumValid,
        expectedChecksum: targetEnvelope.checksumSha256 || null,
        computedChecksum: computedHash,
        counts: {
          workGroups: (targetEnvelope.data.workGroups || []).length,
          departments: (targetEnvelope.data.departments || []).length,
          categories: (targetEnvelope.data.categories || []).length,
          procurements: (targetEnvelope.data.procurements || []).length,
          considerations: (targetEnvelope.data.considerations || []).length,
          receivings: (targetEnvelope.data.receivings || []).length,
          sequences: (targetEnvelope.data.sequences || []).length,
        },
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'BACKUP_PREVIEW_FAILED',
        message: 'เกิดข้อผิดพลาดในการตรวจสอบข้อมูลสำรองก่อนกู้คืน',
      });
    }
  }
);

router.post(
  '/backups/restore',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const { payload, backupId } = req.body || {};
    let targetEnvelope = payload;

    if (typeof targetEnvelope === 'string') {
      try {
        targetEnvelope = JSON.parse(targetEnvelope);
      } catch {
        res.status(400).json({
          success: false,
          code: 'INVALID_BACKUP_JSON',
          message: 'รูปแบบ JSON ของข้อมูลสำรองไม่ถูกต้อง (Malformed Backup JSON)',
        });
        return;
      }
    }

    if (!targetEnvelope && backupId) {
      try {
        let filename = '';
        if (hasTable('backup_history')) {
          const rows = await dbQuery(`SELECT * FROM backup_history WHERE id = ?`, [backupId]);
          if (rows.length > 0) filename = rows[0].filename;
        } else {
          const mem = legacyMemoryBackups.get(backupId);
          if (mem) filename = mem.filename;
        }
        if (filename) {
          const filePath = resolveSafeBackupFilePath(filename);
          if (fs.existsSync(filePath)) {
            const rawFile = fs.readFileSync(filePath, 'utf8');
            if (!rawFile || !rawFile.trim()) {
              res.status(400).json({
                success: false,
                code: 'EMPTY_BACKUP_FILE',
                message: 'ไฟล์สำรองข้อมูลว่างเปล่า (Empty Backup File)',
              });
              return;
            }
            targetEnvelope = JSON.parse(rawFile);
          }
        }
      } catch {
        res.status(400).json({
          success: false,
          code: 'INVALID_BACKUP_JSON',
          message: 'ไฟล์สำรองข้อมูลบนดิสก์มีรูปแบบ JSON ไม่สมบูรณ์ (Malformed Backup JSON)',
        });
        return;
      }
    }

    if (!targetEnvelope || typeof targetEnvelope !== 'object' || !targetEnvelope.data) {
      res.status(400).json({
        success: false,
        code: 'MISSING_BACKUP_ENVELOPE',
        message: 'ไม่พบข้อมูลสำรองที่ต้องการกู้คืน',
      });
      return;
    }

    const computedHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(targetEnvelope.data))
      .digest('hex');

    if (
      targetEnvelope.checksumSha256 &&
      targetEnvelope.checksumSha256 !== computedHash
    ) {
      res.status(400).json({
        success: false,
        message:
          'Checksum SHA-256 ของไฟล์สำรองไม่ตรงกับข้อมูลจริง ปฏิเสธการกู้คืนเพื่อป้องกันข้อมูลเสียหาย',
      });
      return;
    }

    try {
      const d = targetEnvelope.data;
      const now = Date.now();

      await withTransaction(async (tx) => {
        for (const wg of d.workGroups || []) {
          const exists = await tx.query(`SELECT id FROM work_groups WHERE id = ?`, [wg.id]);
          if (exists.length === 0) {
            const cols = ['id', 'name', 'prefix', 'is_active'];
            const vals: any[] = [
              wg.id,
              wg.name,
              wg.prefix || '',
              wg.is_active ?? (wg.isActive ? 1 : 0),
            ];
            if (hasColumn('work_groups', 'created_at')) {
              cols.push('created_at');
              vals.push(formatDbTimestamp('work_groups', 'created_at', wg.created_at || now));
            }
            if (hasColumn('work_groups', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('work_groups', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO work_groups (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        for (const dept of d.departments || []) {
          const exists = await tx.query(`SELECT id FROM departments WHERE id = ?`, [dept.id]);
          if (exists.length === 0) {
            const cols = ['id', 'name', 'prefix', 'request_prefix', 'work_group_id', 'is_active'];
            const vals: any[] = [
              dept.id,
              dept.name,
              dept.prefix || '',
              dept.request_prefix ?? dept.requestPrefix ?? 'สพ.',
              dept.work_group_id ?? dept.workGroupId ?? 'wg_1',
              dept.is_active ?? (dept.isActive ? 1 : 0),
            ];
            if (hasColumn('departments', 'created_at')) {
              cols.push('created_at');
              vals.push(formatDbTimestamp('departments', 'created_at', dept.created_at || now));
            }
            if (hasColumn('departments', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('departments', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO departments (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        for (const cat of d.categories || []) {
          const exists = await tx.query(
            `SELECT id FROM procurement_categories WHERE id = ?`,
            [cat.id]
          );
          if (exists.length === 0) {
            const cols = ['id', 'name', 'department_id', 'is_active'];
            const vals: any[] = [
              cat.id,
              cat.name,
              cat.department_id ?? cat.departmentId ?? 'dept_1',
              cat.is_active ?? (cat.isActive ? 1 : 0),
            ];
            if (hasColumn('procurement_categories', 'created_at')) {
              cols.push('created_at');
              vals.push(formatDbTimestamp('procurement_categories', 'created_at', cat.created_at || now));
            }
            if (hasColumn('procurement_categories', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('procurement_categories', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO procurement_categories (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        for (const p of d.procurements || []) {
          const reqId = p.request_id ?? p.requestId;
          const reqDate = normalizeDbDate(p.request_date ?? p.requestDate);
          const fy = p.fiscal_year ?? p.fiscalYear ?? getFiscalYear(reqDate);
          const amt =
            p.amount === null || p.amount === undefined || p.amount === ''
              ? null
              : Number(p.amount).toFixed(2);

          const exists = await tx.query(`SELECT id FROM procurements WHERE id = ?`, [p.id]);
          if (exists.length > 0) {
            const setClauses = [
              'request_id = ?',
              'request_date = ?',
              'category = ?',
              'item_count = ?',
              'amount = ?',
              'company = ?',
              'remarks = ?',
              'official_number = ?',
              'type = ?',
              'department_id = ?',
              'is_deleted = ?',
              'is_locked = ?',
            ];
            const setParams: any[] = [
              reqId,
              reqDate,
              p.category || '',
              Number(p.item_count ?? p.itemCount ?? 1),
              amt,
              p.company || '',
              p.remarks || '',
              p.official_number ?? p.officialNumber ?? null,
              p.type || 'PURCHASE',
              p.department_id ?? p.departmentId ?? 'dept_1',
              p.is_deleted ?? (p.isDeleted ? 1 : 0),
              p.is_locked ?? (p.isLocked ? 1 : 0),
            ];
            if (hasColumn('procurements', 'fiscal_year')) {
              setClauses.push('fiscal_year = ?');
              setParams.push(fy);
            }
            if (hasColumn('procurements', 'updated_at')) {
              setClauses.push('updated_at = ?');
              setParams.push(formatDbTimestamp('procurements', 'updated_at', now));
            }
            setParams.push(p.id);
            await tx.execute(
              `UPDATE procurements SET ${setClauses.join(', ')} WHERE id = ?`,
              setParams
            );
          } else {
            const cols = [
              'id',
              'request_id',
              'request_date',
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
              'is_deleted',
              'is_locked',
            ];
            const vals: any[] = [
              p.id,
              reqId,
              reqDate,
              p.category || '',
              Number(p.item_count ?? p.itemCount ?? 1),
              amt,
              p.company || '',
              p.remarks || '',
              p.official_number ?? p.officialNumber ?? null,
              p.type || 'PURCHASE',
              p.department_id ?? p.departmentId ?? 'dept_1',
              p.created_by ?? p.createdBy ?? req.user!.id,
              formatDbTimestamp('procurements', 'created_at', p.created_at ?? p.createdAt ?? now),
              p.is_deleted ?? (p.isDeleted ? 1 : 0),
              p.is_locked ?? (p.isLocked ? 1 : 0),
            ];
            if (hasColumn('procurements', 'fiscal_year')) {
              cols.push('fiscal_year');
              vals.push(fy);
            }
            if (hasColumn('procurements', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('procurements', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO procurements (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        for (const c of d.considerations || []) {
          const procId = c.procurement_id ?? c.procurementId;
          if (!procId) continue;
          const exists = await tx.query(
            `SELECT id FROM considerations WHERE procurement_id = ?`,
            [procId]
          );
          if (exists.length === 0) {
            const cols = ['id', 'procurement_id', 'request_id', 'consideration_number', 'consideration_date'];
            const vals: any[] = [
              c.id || `cons_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
              procId,
              c.request_id ?? c.requestId,
              c.consideration_number ?? c.considerationNumber,
              normalizeDbDate(c.consideration_date ?? c.considerationDate),
            ];
            if (hasColumn('considerations', 'created_by')) {
              cols.push('created_by');
              vals.push(c.created_by || req.user!.id);
            }
            if (hasColumn('considerations', 'created_at')) {
              cols.push('created_at');
              vals.push(formatDbTimestamp('considerations', 'created_at', c.created_at || now));
            }
            if (hasColumn('considerations', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('considerations', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO considerations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        for (const r of d.receivings || []) {
          const procId = r.procurement_id ?? r.procurementId;
          if (!procId) continue;
          const exists = await tx.query(
            `SELECT id FROM receivings WHERE procurement_id = ?`,
            [procId]
          );
          if (exists.length === 0) {
            const cols = ['id', 'procurement_id', 'request_id', 'delivery_note_no', 'receive_date'];
            const vals: any[] = [
              r.id || `recv_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
              procId,
              r.request_id ?? r.requestId,
              r.delivery_note_no ?? r.deliveryNoteNo,
              normalizeDbDate(r.receive_date ?? r.receiveDate),
            ];
            if (hasColumn('receivings', 'created_by')) {
              cols.push('created_by');
              vals.push(r.created_by || req.user!.id);
            }
            if (hasColumn('receivings', 'created_at')) {
              cols.push('created_at');
              vals.push(formatDbTimestamp('receivings', 'created_at', r.created_at || now));
            }
            if (hasColumn('receivings', 'updated_at')) {
              cols.push('updated_at');
              vals.push(formatDbTimestamp('receivings', 'updated_at', now));
            }
            await tx.execute(
              `INSERT INTO receivings (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
              vals
            );
          }
        }

        if (hasTable('document_sequences')) {
          for (const seq of d.sequences || []) {
            const existingSeq = await tx.query<{ current_seq: number }>(
              `SELECT current_seq FROM document_sequences
               WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ?`,
              [seq.scope_type, seq.fiscal_year, seq.scope_key]
            );
            if (existingSeq.length > 0) {
              const maxSeq = Math.max(
                Number(existingSeq[0].current_seq),
                Number(seq.current_seq)
              );
              await tx.execute(
                `UPDATE document_sequences SET current_seq = ?, updated_at = ?
                 WHERE scope_type = ? AND fiscal_year = ? AND scope_key = ?`,
                [
                  maxSeq,
                  formatDbTimestamp('document_sequences', 'updated_at', now),
                  seq.scope_type,
                  seq.fiscal_year,
                  seq.scope_key,
                ]
              );
            } else {
              await tx.execute(
                `INSERT INTO document_sequences (scope_type, fiscal_year, scope_key, current_seq, updated_at)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                  seq.scope_type,
                  seq.fiscal_year,
                  seq.scope_key,
                  seq.current_seq,
                  formatDbTimestamp('document_sequences', 'updated_at', now),
                ]
              );
            }
          }
        }
      });

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'BACKUP_RESTORE',
        details: `กู้คืนข้อมูลจากชุดสำรองข้อมูลสำเร็จ (Checksum SHA-256: ${computedHash.slice(0, 12)}...)`,
      });

      res.json({
        success: true,
        message: 'กู้คืนข้อมูลและปรับปรุงลำดับเลขทะเบียนอย่างปลอดภัยเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: 'เกิดข้อผิดพลาดในการกู้คืนข้อมูล',
      });
    }
  }
);

// ============================================================================
// 10. System Management & Built-in System Update APIs (SAM-DEV V1.2)
//     เฉพาะ System Administrator (ADMIN) เท่านั้น ผู้ใช้ทั่วไปและผู้บริหารห้ามเรียกใช้งาน
// ============================================================================

/**
 * ตรวจสอบ CSRF ตาม Authentication Model (Bearer Token + Origin Host Match)
 */
function verifyAdminCsrfProtection(req: Request, res: Response): boolean {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(403).json({
      success: false,
      code: 'CSRF_TOKEN_MISSING',
      message: 'ปฏิเสธคำขอ: ไม่พบ Bearer Token สำหรับยืนยันตัวตน',
    });
    return false;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const targetHost = String(
        req.headers['x-forwarded-host'] || req.headers.host || ''
      )
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (targetHost && originHost !== targetHost) {
        res.status(403).json({
          success: false,
          code: 'CSRF_ORIGIN_MISMATCH',
          message: 'ปฏิเสธคำขอ: Origin ของคำขอไม่ตรงกับเซิร์ฟเวอร์ปลายทาง (CSRF Protection)',
        });
        return false;
      }
    } catch {
      res.status(403).json({
        success: false,
        code: 'CSRF_INVALID_ORIGIN',
        message: 'ปฏิเสธคำขอ: รูปแบบ Origin Header ไม่ถูกต้อง',
      });
      return false;
    }
  }
  return true;
}

/**
 * ตรวจสอบรหัสผ่านของ Admin อีกครั้ง (Re-authentication) ก่อนอนุญาตให้สั่ง Update หรือ Rollback
 */
async function verifyAdminReAuthentication(
  userId: string,
  plainPassword: string
): Promise<boolean> {
  const rows = await dbQuery<{ password: string }>(
    `SELECT password FROM users WHERE id = ? AND role = 'ADMIN'`,
    [userId]
  );
  if (rows.length === 0 || !rows[0].password) {
    return false;
  }
  return verifyPasswordHash(plainPassword, rows[0].password);
}

router.get(
  '/system/status',
  requireAuth,
  requireRole(['ADMIN']),
  async (_req: Request, res: Response) => {
    try {
      const status = await getSystemManagementStatus();
      res.json({
        success: true,
        ...status,
      });
    } catch (err: any) {
      logger.error('Failed to get system management status', {
        error: err?.message,
      });
      res.status(500).json({
        success: false,
        message: 'ไม่สามารถอ่านสถานะระบบได้',
      });
    }
  }
);

router.post(
  '/system/check-update',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    if (!verifyAdminCsrfProtection(req, res)) return;
    try {
      const current = getCurrentReleaseIdentity();
      const approvedList = readApprovedReleases();
      const latestGh = await fetchLatestGitHubRelease();

      // Match latest GitHub release against OS-Admin Approved Release Allowlist
      const matchedApproved = approvedList.find(
        (a) =>
          a.releaseId === latestGh.releaseId ||
          a.commitSha.toLowerCase() === latestGh.commitSha.toLowerCase() ||
          a.version === latestGh.version
      );

      let approvalState: 'APPROVED' | 'UNAPPROVED' | 'TAMPERED' | 'UP_TO_DATE' =
        'UNAPPROVED';
      let integrityMessage =
        'เวอร์ชันนี้ยังไม่ได้รับการอนุมัติในรายการ Approved Release Allowlist โดยผู้ดูแลระบบเซิร์ฟเวอร์ (OS Administrator)';
      let canUpdate = false;

      if (matchedApproved) {
        const integrity = verifyReleaseIntegrity(matchedApproved, {
          commitSha: latestGh.commitSha,
          checksumSha256: latestGh.checksumSha256,
        });
        if (!integrity.valid) {
          approvalState = 'TAMPERED';
          integrityMessage =
            integrity.reason || 'ตรวจพบการแก้ไขข้อมูล Release ไม่ตรงกับที่ได้รับอนุมัติ';
          canUpdate = false;
        } else if (
          current.commitSha !== 'unknown' &&
          current.commitSha.toLowerCase().startsWith(
            matchedApproved.commitSha.toLowerCase().slice(0, 7)
          ) &&
          current.version === matchedApproved.version
        ) {
          approvalState = 'UP_TO_DATE';
          integrityMessage = 'ระบบเป็นเวอร์ชันที่ได้รับอนุมัติล่าสุดแล้ว';
          canUpdate = false;
        } else {
          approvalState = 'APPROVED';
          integrityMessage = `ได้รับการอนุมัติให้อัปเดตโดย ${matchedApproved.approvedBy} (ตรวจสอบ Immutable Commit SHA และ Checksum ผ่านแล้ว)`;
          canUpdate = true;
        }
      }

      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'MASTER_DATA_UPDATE',
        details: `ตรวจสอบอัปเดตระบบจาก GitHub: พบเวอร์ชัน ${latestGh.version} (${latestGh.commitSha.slice(
          0,
          7
        )}) สถานะ=${approvalState}`,
      });

      res.json({
        success: true,
        checkedAt: new Date().toISOString(),
        currentVersion: current.version,
        currentCommit: current.commitSha,
        latestGitHubRelease: latestGh,
        approvedRelease: matchedApproved || null,
        allApprovedReleases: approvedList,
        approvalState,
        integrityMessage,
        canUpdate,
        builtinUpdateEnabled:
          process.env.BUILTIN_SYSTEM_UPDATE_ENABLED === 'true',
      });
    } catch (err: any) {
      logger.error('GitHub update check failed', { error: err?.message });
      res.status(502).json({
        success: false,
        code: 'GITHUB_CHECK_FAILED',
        message:
          err?.message || 'ไม่สามารถเชื่อมต่อกับ GitHub เพื่อตรวจสอบเวอร์ชันล่าสุดได้',
      });
    }
  }
);

router.post(
  '/system/update',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    if (!verifyAdminCsrfProtection(req, res)) return;

    // 1. Validate bounded input payload (reject arbitrary commands, paths, URLs, args)
    const validation = validateBoundedUpdatePayload({
      ...req.body,
      operation: req.body?.operation ?? 'UPDATE',
    });
    if (!validation.valid || !validation.sanitized) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ปฏิเสธคำขออัปเดตระบบเนื่องจากข้อมูลนำเข้าไม่ผ่านการตรวจสอบ: ${validation.error}`,
      });
      res.status(400).json({
        success: false,
        code: 'INVALID_UPDATE_PAYLOAD',
        message: validation.error,
      });
      return;
    }

    const { releaseId, operation, requestId, adminPassword } =
      validation.sanitized;
    if (operation !== 'UPDATE') {
      res.status(400).json({
        success: false,
        code: 'INVALID_OPERATION',
        message: 'Endpoint นี้อนุญาตเฉพาะคำสั่ง UPDATE เท่านั้น',
      });
      return;
    }

    // 2. Verify Built-in Update is explicitly enabled by OS Administrator
    if (process.env.BUILTIN_SYSTEM_UPDATE_ENABLED !== 'true') {
      res.status(403).json({
        success: false,
        code: 'BUILTIN_UPDATE_DISABLED',
        message:
          'ระบบอัปเดตผ่านหน้าเว็บถูกปิดไว้ตามค่าเริ่มต้นด้านความปลอดภัย (BUILTIN_SYSTEM_UPDATE_ENABLED=false) กรุณาเปิดใช้งานหลังจากติดตั้ง Independent Updater หรือรัน Update.ps1 บนเซิร์ฟเวอร์',
      });
      return;
    }

    // 3. Re-authenticate Admin password against database hash
    const reAuthOk = await verifyAdminReAuthentication(
      req.user!.id,
      adminPassword
    );
    if (!reAuthOk) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ยืนยันรหัสผ่านผู้ดูแลระบบ (Re-authentication) ไม่สำเร็จก่อนสั่งอัปเดตเวอร์ชัน ${releaseId}`,
      });
      res.status(401).json({
        success: false,
        code: 'REAUTH_FAILED',
        message: 'รหัสผ่านผู้ดูแลระบบไม่ถูกต้อง ไม่สามารถดำเนินการอัปเดตระบบได้',
      });
      return;
    }

    // 4. Prevent Concurrent Update Jobs
    if (isUpdateJobCurrentlyRunning()) {
      res.status(409).json({
        success: false,
        code: 'UPDATE_ALREADY_IN_PROGRESS',
        message:
          'มีงานอัปเดตระบบกำลังทำงานอยู่แล้ว กรุณารอให้งานปัจจุบันเสร็จสิ้นก่อนสั่งอัปเดตซ้ำ',
      });
      return;
    }

    // 5. Prevent Request Replay
    const history = readUpdateHistory();
    const currentJob = readUpdateJobStatus();
    if (
      currentJob.requestId === requestId ||
      history.some((h) => h.requestId === requestId)
    ) {
      res.status(409).json({
        success: false,
        code: 'DUPLICATE_REQUEST_ID',
        message: 'รหัสคำขอ (requestId) นี้ถูกใช้งานไปแล้ว (ป้องกันการส่งคำสั่งซ้ำ)',
      });
      return;
    }

    // 6. Verify releaseId is in OS-Admin Approved Release Allowlist
    const approvedList = readApprovedReleases();
    const approvedEntry = approvedList.find((a) => a.releaseId === releaseId);
    if (!approvedEntry) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ปฏิเสธการอัปเดตไปยังเวอร์ชัน ${releaseId} เนื่องจากไม่อยู่ในรายการ Approved Release Allowlist`,
      });
      res.status(403).json({
        success: false,
        code: 'RELEASE_NOT_APPROVED',
        message: `เวอร์ชัน "${releaseId}" ไม่ได้รับอนุมัติในรายการ Approved Release Allowlist`,
      });
      return;
    }

    // 7. Verify Immutable Commit SHA & Checksum Integrity (including against GitHub if reachable)
    let ghCandidate: { commitSha?: string; checksumSha256?: string } | undefined;
    try {
      const gh = await fetchLatestGitHubRelease();
      if (gh.releaseId === releaseId || gh.version === approvedEntry.version) {
        ghCandidate = {
          commitSha: gh.commitSha,
          checksumSha256: gh.checksumSha256,
        };
      }
    } catch {
      // If offline/local test, still verify entry format strictly
    }

    const integrity = verifyReleaseIntegrity(approvedEntry, ghCandidate);
    if (!integrity.valid) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ปฏิเสธการอัปเดตเวอร์ชัน ${releaseId} เนื่องจากตรวจพบการแก้ไข Commit/Checksum: ${integrity.reason}`,
      });
      res.status(400).json({
        success: false,
        code: 'RELEASE_INTEGRITY_FAILED',
        message: integrity.reason || 'ความถูกต้องของ Release ไม่ผ่านการตรวจสอบ',
      });
      return;
    }

    try {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'MASTER_DATA_UPDATE',
        details: `ผู้ดูแลระบบสั่งอัปเดตระบบเป็นเวอร์ชัน ${approvedEntry.version} (Release: ${releaseId}, Commit: ${approvedEntry.commitSha.slice(
          0,
          7
        )}, RequestID: ${requestId})`,
      });

      const jobStatus = await enqueueAndTriggerIndependentUpdate(
        {
          requestId,
          operation: 'UPDATE',
          releaseId,
          requestedBy: req.user!.username,
          requestedAt: new Date().toISOString(),
        },
        approvedEntry
      );

      res.json({
        success: true,
        message: 'ส่งคำขออัปเดตไปยัง Independent Background Updater เรียบร้อยแล้ว',
        jobStatus,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'UPDATER_TRIGGER_FAILED',
        message: err?.message || 'เกิดข้อผิดพลาดในการเรียกทำงานตัวอัปเดตพื้นหลัง',
      });
    }
  }
);

router.post(
  '/system/rollback',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    if (!verifyAdminCsrfProtection(req, res)) return;

    const validation = validateBoundedUpdatePayload({
      ...req.body,
      operation: req.body?.operation ?? 'ROLLBACK',
    });
    if (!validation.valid || !validation.sanitized) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ปฏิเสธคำขอย้อนกลับเวอร์ชันเนื่องจากข้อมูลนำเข้าไม่ถูกต้อง: ${validation.error}`,
      });
      res.status(400).json({
        success: false,
        code: 'INVALID_ROLLBACK_PAYLOAD',
        message: validation.error,
      });
      return;
    }

    const { releaseId, operation, requestId, adminPassword } =
      validation.sanitized;
    if (operation !== 'ROLLBACK') {
      res.status(400).json({
        success: false,
        code: 'INVALID_OPERATION',
        message: 'Endpoint นี้อนุญาตเฉพาะคำสั่ง ROLLBACK เท่านั้น',
      });
      return;
    }

    if (process.env.BUILTIN_SYSTEM_UPDATE_ENABLED !== 'true') {
      res.status(403).json({
        success: false,
        code: 'BUILTIN_UPDATE_DISABLED',
        message:
          'ระบบย้อนกลับเวอร์ชันผ่านหน้าเว็บถูกปิดไว้ตามค่าเริ่มต้นด้านความปลอดภัย (BUILTIN_SYSTEM_UPDATE_ENABLED=false)',
      });
      return;
    }

    const reAuthOk = await verifyAdminReAuthentication(
      req.user!.id,
      adminPassword
    );
    if (!reAuthOk) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ยืนยันรหัสผ่านผู้ดูแลระบบไม่สำเร็จก่อนสั่ง Rollback ไปยัง ${releaseId}`,
      });
      res.status(401).json({
        success: false,
        code: 'REAUTH_FAILED',
        message: 'รหัสผ่านผู้ดูแลระบบไม่ถูกต้อง ไม่สามารถย้อนกลับเวอร์ชันได้',
      });
      return;
    }

    if (isUpdateJobCurrentlyRunning()) {
      res.status(409).json({
        success: false,
        code: 'UPDATE_ALREADY_IN_PROGRESS',
        message: 'มีงานอัปเดตหรือย้อนกลับเวอร์ชันกำลังทำงานอยู่แล้ว',
      });
      return;
    }

    const history = readUpdateHistory();
    const currentJob = readUpdateJobStatus();
    if (
      currentJob.requestId === requestId ||
      history.some((h) => h.requestId === requestId)
    ) {
      res.status(409).json({
        success: false,
        code: 'DUPLICATE_REQUEST_ID',
        message: 'รหัสคำขอ (requestId) นี้ถูกใช้งานไปแล้ว',
      });
      return;
    }

    const approvedList = readApprovedReleases();
    const approvedEntry = approvedList.find((a) => a.releaseId === releaseId);
    if (!approvedEntry) {
      res.status(403).json({
        success: false,
        code: 'RELEASE_NOT_APPROVED',
        message: `เวอร์ชัน "${releaseId}" ไม่ได้อยู่ในรายการ Approved Release ที่อนุญาตให้ย้อนกลับ`,
      });
      return;
    }

    if (approvedEntry.isRollbackTarget !== true) {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SECURITY_ALERT',
        details: `ปฏิเสธคำขอย้อนกลับเวอร์ชันไปยัง ${releaseId} เนื่องจากไม่ได้กำหนดสิทธิ์ isRollbackTarget=true ใน approved-releases.json`,
      });
      res.status(403).json({
        success: false,
        code: 'ROLLBACK_TARGET_NOT_ALLOWED',
        message: `เวอร์ชัน "${releaseId}" ไม่ได้ถูกกำหนดให้เป็นเป้าหมายการย้อนกลับที่ได้รับอนุมัติ (isRollbackTarget=true)`,
      });
      return;
    }

    const integrity = verifyReleaseIntegrity(approvedEntry);
    if (!integrity.valid) {
      res.status(400).json({
        success: false,
        code: 'RELEASE_INTEGRITY_FAILED',
        message: integrity.reason || 'ความถูกต้องของ Release ไม่ผ่านการตรวจสอบ',
      });
      return;
    }

    try {
      await writeAuditLog({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'MASTER_DATA_UPDATE',
        details: `ผู้ดูแลระบบสั่งย้อนกลับเวอร์ชัน (Application Rollback) ไปยัง ${approvedEntry.version} (Release: ${releaseId}, Commit: ${approvedEntry.commitSha.slice(
          0,
          7
        )}, RequestID: ${requestId}) โดยไม่ย้อนกลับฐานข้อมูล`,
      });

      const jobStatus = await enqueueAndTriggerIndependentUpdate(
        {
          requestId,
          operation: 'ROLLBACK',
          releaseId,
          requestedBy: req.user!.username,
          requestedAt: new Date().toISOString(),
        },
        approvedEntry
      );

      res.json({
        success: true,
        message:
          'ส่งคำขอย้อนกลับเวอร์ชัน (Application Rollback) ไปยัง Independent Background Updater เรียบร้อยแล้ว',
        jobStatus,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        code: 'ROLLBACK_TRIGGER_FAILED',
        message: err?.message || 'เกิดข้อผิดพลาดในการเรียกทำงานตัวอัปเดตพื้นหลัง',
      });
    }
  }
);

router.get(
  '/system/update-status',
  requireAuth,
  requireRole(['ADMIN']),
  (_req: Request, res: Response) => {
    const jobStatus = readUpdateJobStatus();
    const identity = getCurrentReleaseIdentity();
    res.json({
      success: true,
      currentVersion: identity.version,
      currentCommit: identity.commitSha,
      jobStatus,
    });
  }
);

router.get(
  '/system/history',
  requireAuth,
  requireRole(['ADMIN']),
  (_req: Request, res: Response) => {
    const history = readUpdateHistory();
    res.json({
      success: true,
      history,
    });
  }
);

router.get(
  '/system/logs',
  requireAuth,
  requireRole(['ADMIN']),
  (_req: Request, res: Response) => {
    const logs = readSystemLogsTail(120);
    res.json({
      success: true,
      ...logs,
    });
  }
);

// ============================================================================
// 11. Unknown API Endpoint Handler (JSON 404 — Phase 4 Requirement)
//     API ที่ไม่มีอยู่ต้องตอบกลับเป็น JSON 404 เสมอ ห้ามส่ง index.html กลับไป
// ============================================================================
router.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    code: 'API_ENDPOINT_NOT_FOUND',
    message: `ไม่พบ API Endpoint ที่ร้องขอ (${req.method} ${req.originalUrl})`,
  });
});

export default router;

