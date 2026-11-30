/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [SYSTEM UPDATER & SERVICE MANAGEMENT] ระบบจัดการอัปเดตและตรวจสอบสถานะบริการพื้นหลัง
 * มาตรฐาน SAM-DEV V1.2 — Built-in System Update & Background Service
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * โมดูลนี้ทำหน้าที่เป็นตัวกลางฝั่ง Backend สำหรับเมนู "จัดการระบบ" (เฉพาะ ADMIN เท่านั้น):
 *   1. อ่านสถานะระบบจริง (เวอร์ชันปัจจุบัน, Git Commit, สถานะ Windows Service, Database, Node.js)
 *   2. ตรวจสอบเวอร์ชันล่าสุดจาก GitHub Repository และเปรียบเทียบกับ Approved Release Allowlist
 *      ที่ผู้ดูแลระบบระดับ OS (OS Administrator) เป็นผู้กำหนดใน `Config/approved-releases.json`
 *   3. ตรวจสอบความถูกต้องของ Commit SHA (40 ตัวอักษร) และ Checksum (SHA-256) เพื่อป้องกันการแก้ไขโค้ด
 *   4. ส่งคำขออัปเดตหรือย้อนกลับเวอร์ชันแบบจำกัดขอบเขต (Bounded Request: releaseId, operation, requestId)
 *      ไปยัง Independent Background Updater ที่ทำงานแยกจาก Web Application
 *   5. เก็บสถานะความคืบหน้า (`update-status.json`) และประวัติการอัปเดต (`update-history.json`)
 *      ไว้นอกโฟลเดอร์ Application Release เพื่อให้ข้อมูลไม่สูญหายหลัง Restart Service
 */

import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { dbQuery, getActiveDbEngine, validateDatabaseCompatibility } from './db';
import { getLogDir, logger } from './logger';

/**
 * สถานะความคืบหน้าของการอัปเดตระบบตามมาตรฐาน SAM-DEV V1.2
 */
export type UpdateStage =
  | 'IDLE'
  | 'CHECKING_VERSION'
  | 'DOWNLOADING'
  | 'INSTALLING_DEPS'
  | 'BUILDING'
  | 'BACKING_UP'
  | 'RESTARTING_SERVICE'
  | 'VERIFYING_HEALTH'
  | 'COMPLETED'
  | 'FAILED'
  | 'ROLLED_BACK';

/**
 * ข้อความภาษาไทยสำหรับแต่ละขั้นตอนการอัปเดต
 */
export const UPDATE_STAGE_THAI_LABELS: Record<UpdateStage, string> = {
  IDLE: 'พร้อมทำงาน (ไม่มีงานอัปเดตที่กำลังดำเนินการ)',
  CHECKING_VERSION: 'กำลังตรวจสอบเวอร์ชัน',
  DOWNLOADING: 'กำลังดาวน์โหลด',
  INSTALLING_DEPS: 'กำลังติดตั้ง Dependencies',
  BUILDING: 'กำลัง Build',
  BACKING_UP: 'กำลังสำรองระบบ',
  RESTARTING_SERVICE: 'กำลัง Restart Service',
  VERIFYING_HEALTH: 'กำลังตรวจสอบระบบ',
  COMPLETED: 'อัปเดตสำเร็จ',
  FAILED: 'อัปเดตไม่สำเร็จ',
  ROLLED_BACK: 'Rollback สำเร็จ',
};

/**
 * โครงสร้างข้อมูลเวอร์ชันที่ได้รับการอนุมัติจาก OS Administrator (`approved-releases.json`)
 */
export interface ApprovedReleaseEntry {
  releaseId: string;
  version: string;
  commitSha: string; // Immutable 40-char Git SHA (or 7-40 hex in verified metadata)
  checksumSha256: string; // SHA-256 integrity hash of release manifest/package
  approvedAt: string;
  approvedBy: string;
  releaseNotes: string;
  isRollbackTarget?: boolean;
}

/**
 * โครงสร้างข้อมูลคำขออัปเดตที่จำกัดเฉพาะ 3 ฟิลด์หลักตามมาตรฐาน SAM-DEV V1.2 Section 6
 */
export interface BoundedUpdateRequest {
  requestId: string;
  operation: 'UPDATE' | 'ROLLBACK';
  releaseId: string;
  requestedBy: string;
  requestedAt: string;
}

/**
 * โครงสร้างสถานะงานอัปเดตปัจจุบัน (`update-status.json`)
 */
export interface SystemUpdateJobStatus {
  requestId: string | null;
  operation: 'UPDATE' | 'ROLLBACK' | null;
  releaseId: string | null;
  targetVersion: string | null;
  targetCommit: string | null;
  previousVersion: string | null;
  previousCommit: string | null;
  stage: UpdateStage;
  stageLabel: string;
  startedAt: string | null;
  updatedAt: string;
  completedAt: string | null;
  healthVerified: boolean;
  rollbackPerformed: boolean;
  errorMessage: string | null;
  requestedBy: string | null;
}

/**
 * โครงสร้างประวัติการอัปเดตระบบ (`update-history.json`)
 */
export interface SystemUpdateHistoryItem {
  requestId: string;
  operation: 'UPDATE' | 'ROLLBACK';
  releaseId: string;
  fromVersion: string;
  fromCommit: string;
  toVersion: string;
  toCommit: string;
  status: 'COMPLETED' | 'FAILED' | 'ROLLED_BACK';
  stageLabel: string;
  healthVerified: boolean;
  rollbackPerformed: boolean;
  requestedBy: string;
  startedAt: string;
  completedAt: string;
  details: string;
}

/**
 * โครงสร้างข้อมูล Release ล่าสุดจาก GitHub
 */
export interface GitHubReleaseInfo {
  releaseId: string;
  version: string;
  commitSha: string;
  checksumSha256?: string;
  publishedAt: string;
  releaseNotes: string;
  sourceUrl: string;
}

export type GitHubReleaseFetcher = () => Promise<GitHubReleaseInfo>;

let customGitHubFetcher: GitHubReleaseFetcher | null = null;

/**
 * สำหรับชุดทดสอบอัตโนมัติ (Test Environment) เพื่อจำลองการตอบกลับจาก GitHub API
 */
export function setCustomGitHubReleaseFetcher(fetcher: GitHubReleaseFetcher | null): void {
  customGitHubFetcher = fetcher;
}

export type IndependentUpdaterExecutor = (
  req: BoundedUpdateRequest,
  approvedRelease: ApprovedReleaseEntry
) => Promise<void>;

let customUpdaterExecutor: IndependentUpdaterExecutor | null = null;

/**
 * สำหรับชุดทดสอบอัตโนมัติ (Test Environment) เพื่อจำลองการทำงานของ Independent Background Updater
 */
export function setCustomIndependentUpdaterExecutor(
  executor: IndependentUpdaterExecutor | null
): void {
  customUpdaterExecutor = executor;
}

/**
 * คืนค่าโฟลเดอร์เก็บสถานะภายนอก Application Release (เช่น `D:\WebApps\Procurement\Config`)
 * เพื่อให้สถานะและประวัติการอัปเดตยังคงอยู่หลังการสลับโฟลเดอร์ `App` และ Restart Service
 */
export function getSystemStateDir(): string {
  if (process.env.PROCUREMENT_SYSTEM_STATE_DIR?.trim()) {
    return path.resolve(process.env.PROCUREMENT_SYSTEM_STATE_DIR.trim());
  }
  if (process.env.PROCUREMENT_ENV_FILE?.trim()) {
    return path.dirname(path.resolve(process.env.PROCUREMENT_ENV_FILE.trim()));
  }
  const winDefault = 'D:\\WebApps\\Procurement\\Config';
  if (process.platform === 'win32' && fs.existsSync(winDefault)) {
    return winDefault;
  }
  return path.resolve(process.cwd(), '.system-state');
}

function ensureSystemStateDir(): string {
  const dir = getSystemStateDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const queueDir = path.join(dir, 'update-queue');
  if (!fs.existsSync(queueDir)) {
    fs.mkdirSync(queueDir, { recursive: true });
  }
  return dir;
}

export function getApprovedReleasesFilePath(): string {
  return path.join(ensureSystemStateDir(), 'approved-releases.json');
}

export function getUpdateStatusFilePath(): string {
  return path.join(ensureSystemStateDir(), 'update-status.json');
}

export function getUpdateHistoryFilePath(): string {
  return path.join(ensureSystemStateDir(), 'update-history.json');
}

export function getUpdateLockFilePath(): string {
  return path.join(ensureSystemStateDir(), 'update-queue', 'update-lock.json');
}

export function getUpdaterProcessLockFilePath(): string {
  return path.join(ensureSystemStateDir(), 'updater.lock');
}

export function getUpdateQueueRequestFilePath(): string {
  return path.join(ensureSystemStateDir(), 'update-queue', 'request.json');
}

/**
 * อ่านข้อมูลเวอร์ชันและ Git Commit ปัจจุบันจากระบบจริง
 */
export function getCurrentReleaseIdentity(): {
  version: string;
  commitSha: string;
  shortCommit: string;
  deployedAt: string | null;
  runtimeExecPath: string;
  nodeVersion: string;
} {
  let pkgVersion = '2.0.0';
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.version) pkgVersion = String(pkg.version);
    }
  } catch {
    // ignore
  }

  let commitSha = process.env.GIT_COMMIT?.trim() || '';
  let deployedAt: string | null = null;

  try {
    const metaPath = path.resolve(process.cwd(), 'release_metadata.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta.gitCommit) commitSha = String(meta.gitCommit).trim();
      if (meta.deployedAt) deployedAt = String(meta.deployedAt).trim();
      if (meta.buildVersion) pkgVersion = String(meta.buildVersion).trim();
    }
  } catch {
    // ignore
  }

  if (!commitSha) {
    try {
      commitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      commitSha = 'unknown';
    }
  }

  const shortCommit =
    commitSha && commitSha !== 'unknown' ? commitSha.slice(0, 7) : 'unknown';

  return {
    version: pkgVersion,
    commitSha,
    shortCommit,
    deployedAt,
    runtimeExecPath: process.execPath,
    nodeVersion: process.version,
  };
}

/**
 * ตรวจสอบสถานะจริงของ Windows Service (`ProcurementStandalone`) ผ่าน `sc.exe query`
 */
export function queryWindowsServiceStatus(
  serviceName = process.env.SERVICE_NAME || 'ProcurementStandalone'
): {
  serviceName: string;
  installed: boolean;
  state: 'RUNNING' | 'STOPPED' | 'STARTING' | 'STOPPING' | 'STANDALONE_PROCESS' | 'NOT_INSTALLED';
  serviceManager: string;
  runtimeConfigured: string;
} {
  const safeName = serviceName.replace(/[^A-Za-z0-9_-]/g, '');
  let runtimeConfigured =
    'D:\\WebApps\\Procurement\\Runtime\\node-v22.23.5-win-x64\\node.exe';

  try {
    const xmlPath = path.resolve(process.cwd(), 'service', 'ProcurementStandalone.xml');
    if (fs.existsSync(xmlPath)) {
      const xml = fs.readFileSync(xmlPath, 'utf8');
      const m = xml.match(/<executable>([^<]+)<\/executable>/i);
      if (m?.[1]) runtimeConfigured = m[1].trim();
    }
  } catch {
    // ignore
  }

  if (process.platform !== 'win32') {
    return {
      serviceName: safeName,
      installed: false,
      state: 'STANDALONE_PROCESS',
      serviceManager: 'WinSW (Windows Service Wrapper)',
      runtimeConfigured,
    };
  }

  try {
    const out = execFileSync('sc.exe', ['query', safeName], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (/RUNNING/i.test(out)) {
      return {
        serviceName: safeName,
        installed: true,
        state: 'RUNNING',
        serviceManager: 'WinSW (Windows Service Wrapper)',
        runtimeConfigured,
      };
    }
    if (/START_PENDING/i.test(out)) {
      return {
        serviceName: safeName,
        installed: true,
        state: 'STARTING',
        serviceManager: 'WinSW (Windows Service Wrapper)',
        runtimeConfigured,
      };
    }
    if (/STOP_PENDING/i.test(out)) {
      return {
        serviceName: safeName,
        installed: true,
        state: 'STOPPING',
        serviceManager: 'WinSW (Windows Service Wrapper)',
        runtimeConfigured,
      };
    }
    return {
      serviceName: safeName,
      installed: true,
      state: 'STOPPED',
      serviceManager: 'WinSW (Windows Service Wrapper)',
      runtimeConfigured,
    };
  } catch {
    return {
      serviceName: safeName,
      installed: false,
      state: 'NOT_INSTALLED',
      serviceManager: 'WinSW (Windows Service Wrapper)',
      runtimeConfigured,
    };
  }
}

/**
 * อ่านรายการ Approved Releases จากไฟล์ `approved-releases.json` ที่ควบคุมโดย OS Administrator
 */
export function readApprovedReleases(): ApprovedReleaseEntry[] {
  const filePath = getApprovedReleasesFilePath();
  if (!fs.existsSync(filePath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.approvedReleases)
      ? parsed.approvedReleases
      : [];
    return list
      .filter(
        (item: any) =>
          item &&
          typeof item.releaseId === 'string' &&
          typeof item.version === 'string' &&
          typeof item.commitSha === 'string' &&
          typeof item.checksumSha256 === 'string'
      )
      .map((item: any) => ({
        releaseId: String(item.releaseId).trim(),
        version: String(item.version).trim(),
        commitSha: String(item.commitSha).trim(),
        checksumSha256: String(item.checksumSha256).trim().toLowerCase(),
        approvedAt: String(item.approvedAt || ''),
        approvedBy: String(item.approvedBy || 'OS Administrator'),
        releaseNotes: String(item.releaseNotes || ''),
        isRollbackTarget: Boolean(item.isRollbackTarget),
      }));
  } catch (err: any) {
    logger.warn('Failed to parse approved-releases.json', {
      error: err?.message,
    });
    return [];
  }
}

/**
 * ตรวจสอบความถูกต้องของ Commit SHA (ต้องเป็น Hex 40 ตัวอักษร แบบ Immutable) และ SHA-256 Checksum
 */
export function verifyReleaseIntegrity(
  entry: ApprovedReleaseEntry,
  candidate?: { commitSha?: string; checksumSha256?: string }
): { valid: boolean; reason?: string } {
  if (!/^[a-f0-9]{40}$/i.test(entry.commitSha)) {
    return {
      valid: false,
      reason: 'รหัส Commit SHA ในรายการอนุมัติไม่ถูกต้อง (ต้องเป็น Immutable 40-char Git SHA)',
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(entry.checksumSha256)) {
    return {
      valid: false,
      reason: 'รหัสตรวจสอบความถูกต้อง (SHA-256 Checksum) ในรายการอนุมัติไม่ถูกต้อง',
    };
  }
  if (candidate?.commitSha) {
    if (candidate.commitSha.trim().toLowerCase() !== entry.commitSha.toLowerCase()) {
      return {
        valid: false,
        reason: `ตรวจพบการแก้ไข Commit SHA ไม่ตรงกับเวอร์ชันที่ได้รับอนุมัติ (Expected ${entry.commitSha.slice(
          0,
          7
        )}, Got ${candidate.commitSha.slice(0, 7)})`,
      };
    }
  }
  if (candidate?.checksumSha256) {
    if (
      candidate.checksumSha256.trim().toLowerCase() !==
      entry.checksumSha256.toLowerCase()
    ) {
      return {
        valid: false,
        reason: 'ตรวจพบการแก้ไขไฟล์ Release (SHA-256 Checksum ไม่ตรงกับค่าที่ได้รับอนุมัติ)',
      };
    }
  }
  return { valid: true };
}

/**
 * อ่านสถานะงานอัปเดตปัจจุบันจากไฟล์ภายนอก (`update-status.json`)
 */
export function readUpdateJobStatus(): SystemUpdateJobStatus {
  const filePath = getUpdateStatusFilePath();
  const pendingPath = path.join(
    getSystemStateDir(),
    'update-queue',
    'pending-status.json'
  );

  const parseStatusFile = (fp: string): SystemUpdateJobStatus | null => {
    if (!fs.existsSync(fp)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const stage: UpdateStage =
        parsed?.stage && UPDATE_STAGE_THAI_LABELS[parsed.stage as UpdateStage]
          ? (parsed.stage as UpdateStage)
          : 'IDLE';
      return {
        requestId: parsed.requestId ?? null,
        operation: parsed.operation ?? null,
        releaseId: parsed.releaseId ?? null,
        targetVersion: parsed.targetVersion ?? null,
        targetCommit: parsed.targetCommit ?? null,
        previousVersion: parsed.previousVersion ?? null,
        previousCommit: parsed.previousCommit ?? null,
        stage,
        stageLabel: parsed.stageLabel || UPDATE_STAGE_THAI_LABELS[stage],
        startedAt: parsed.startedAt ?? null,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        completedAt: parsed.completedAt ?? null,
        healthVerified: Boolean(parsed.healthVerified),
        rollbackPerformed: Boolean(parsed.rollbackPerformed),
        errorMessage: parsed.errorMessage ?? null,
        requestedBy: parsed.requestedBy ?? null,
      };
    } catch {
      return null;
    }
  };

  const mainStatus = parseStatusFile(filePath);
  const pendingStatus = parseStatusFile(pendingPath);

  if (mainStatus && pendingStatus) {
    const mainTs = Date.parse(mainStatus.updatedAt || '') || 0;
    const pendingTs = Date.parse(pendingStatus.updatedAt || '') || 0;
    return pendingTs > mainTs ? pendingStatus : mainStatus;
  }
  if (mainStatus) return mainStatus;
  if (pendingStatus) return pendingStatus;

  return {
    requestId: null,
    operation: null,
    releaseId: null,
    targetVersion: null,
    targetCommit: null,
    previousVersion: null,
    previousCommit: null,
    stage: 'IDLE',
    stageLabel: UPDATE_STAGE_THAI_LABELS.IDLE,
    startedAt: null,
    updatedAt: new Date().toISOString(),
    completedAt: null,
    healthVerified: false,
    rollbackPerformed: false,
    errorMessage: null,
    requestedBy: null,
  };
}

/**
 * บันทึกสถานะความคืบหน้าของงานอัปเดตลงไฟล์ภายนอก (`update-status.json`)
 */
export function writeUpdateJobStatus(status: SystemUpdateJobStatus): void {
  const filePath = getUpdateStatusFilePath();
  const payload: SystemUpdateJobStatus = {
    ...status,
    stageLabel: UPDATE_STAGE_THAI_LABELS[status.stage] || status.stageLabel,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

/**
 * อ่านประวัติการอัปเดตทั้งหมดจากไฟล์ภายนอก (`update-history.json`)
 */
export function readUpdateHistory(): SystemUpdateHistoryItem[] {
  const filePath = getUpdateHistoryFilePath();
  if (!fs.existsSync(filePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * เพิ่มรายการประวัติการอัปเดตลงใน `update-history.json`
 */
export function appendUpdateHistory(item: SystemUpdateHistoryItem): void {
  const current = readUpdateHistory();
  const next = [item, ...current.filter((h) => h.requestId !== item.requestId)].slice(
    0,
    100
  );
  fs.writeFileSync(getUpdateHistoryFilePath(), JSON.stringify(next, null, 2), 'utf8');
}

/**
 * ตรวจสอบว่ามีงานอัปเดตอื่นกำลังทำงานอยู่หรือไม่ (Concurrent Update Protection)
 */
export function isUpdateJobCurrentlyRunning(): boolean {
  const activeStages: UpdateStage[] = [
    'CHECKING_VERSION',
    'DOWNLOADING',
    'INSTALLING_DEPS',
    'BUILDING',
    'BACKING_UP',
    'RESTARTING_SERVICE',
    'VERIFYING_HEALTH',
  ];
  const status = readUpdateJobStatus();
  if (activeStages.includes(status.stage)) {
    return true;
  }
  for (const lp of [getUpdateLockFilePath(), getUpdaterProcessLockFilePath()]) {
    if (fs.existsSync(lp)) {
      try {
        const lock = JSON.parse(fs.readFileSync(lp, 'utf8'));
        const lockedAt = Number(lock?.lockedAt || 0);
        // Lock expires automatically if older than 30 minutes (stale crash guard)
        if (Date.now() - lockedAt < 30 * 60 * 1000) {
          return true;
        }
      } catch {
        // Active non-JSON or partially-written atomic lock -> treat as locked
        return true;
      }
    }
  }
  return false;
}

/**
 * ดึงข้อมูลเวอร์ชันและ Commit ล่าสุดจาก GitHub Repository เดิมที่เป็น Source of Truth
 */
export async function fetchLatestGitHubRelease(): Promise<GitHubReleaseInfo> {
  if (customGitHubFetcher) {
    return customGitHubFetcher();
  }

  const repoSlug =
    process.env.GITHUB_REPO_SLUG?.trim() ||
    'jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSlug)) {
    throw new Error('รูปแบบชื่อ GitHub Repository ไม่ถูกต้อง');
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Samchuk-Hospital-Procurement-Standalone/2.0',
  };

  // 1. Try fetching latest formal GitHub Release first
  const releaseUrl = `https://api.github.com/repos/${repoSlug}/releases/latest`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const relRes = await fetch(releaseUrl, {
      headers,
      signal: controller.signal,
    });

    if (relRes.ok) {
      const relData: any = await relRes.json();
      const tagName = String(relData.tag_name || relData.name || 'v2.0.0');
      let commitSha = String(relData.target_commitish || '');
      if (!/^[a-f0-9]{40}$/i.test(commitSha)) {
        const commitRes = await fetch(
          `https://api.github.com/repos/${repoSlug}/commits/${encodeURIComponent(
            tagName
          )}`,
          { headers, signal: controller.signal }
        );
        if (commitRes.ok) {
          const commitData: any = await commitRes.json();
          commitSha = String(commitData.sha || commitSha);
        }
      }
      const bodyText = String(relData.body || 'ไม่มีรายละเอียด Release Notes');
      const shaMatch = bodyText.match(/sha256[:=\s]+([a-f0-9]{64})/i);

      return {
        releaseId: tagName,
        version: tagName.replace(/^v/i, ''),
        commitSha,
        checksumSha256: shaMatch ? shaMatch[1].toLowerCase() : undefined,
        publishedAt: String(relData.published_at || new Date().toISOString()),
        releaseNotes: bodyText,
        sourceUrl: String(
          relData.html_url || `https://github.com/${repoSlug}/releases`
        ),
      };
    }

    // 2. Fallback to latest commit on main branch if repository uses commit-based releases
    const commitRes = await fetch(
      `https://api.github.com/repos/${repoSlug}/commits/main`,
      { headers, signal: controller.signal }
    );
    if (!commitRes.ok) {
      throw new Error(
        `ไม่สามารถดึงข้อมูลเวอร์ชันจาก GitHub ได้ (HTTP ${commitRes.status})`
      );
    }
    const commitData: any = await commitRes.json();
    const sha = String(commitData.sha || '').trim();
    const shortSha = sha.slice(0, 7);
    const message = String(commitData.commit?.message || 'อัปเดตจากสาขา main');
    const date = String(
      commitData.commit?.committer?.date || new Date().toISOString()
    );

    return {
      releaseId: `release-${shortSha}`,
      version: `2.0.0-${shortSha}`,
      commitSha: sha,
      publishedAt: date,
      releaseNotes: message,
      sourceUrl: String(
        commitData.html_url || `https://github.com/${repoSlug}/commit/${sha}`
      ),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * ตรวจสอบความถูกต้องของ Payload คำขออัปเดต/ย้อนกลับเวอร์ชัน
 * ห้ามรับ arbitrary PowerShell commands, executable paths, repository URLs หรือ script arguments จาก Browser
 */
export function validateBoundedUpdatePayload(body: any): {
  valid: boolean;
  error?: string;
  sanitized?: {
    releaseId: string;
    operation: 'UPDATE' | 'ROLLBACK';
    requestId: string;
    adminPassword: string;
    confirmDowntime: boolean;
  };
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'รูปแบบข้อมูลคำขอไม่ถูกต้อง' };
  }

  const allowedKeys = new Set([
    'releaseId',
    'operation',
    'requestId',
    'adminPassword',
    'confirmDowntime',
  ]);

  const forbiddenInputKeys = Object.keys(body).filter((k) => !allowedKeys.has(k));
  if (forbiddenInputKeys.length > 0) {
    return {
      valid: false,
      error: `ไม่อนุญาตให้ส่งพารามิเตอร์นอกเหนือจากที่กำหนด (${forbiddenInputKeys.join(
        ', '
      )}) เพื่อป้องกันการสั่งรันคำสั่งภายนอก`,
    };
  }

  const releaseId = String(body.releaseId || '').trim();
  const operation = String(body.operation || '').trim();
  const requestId = String(body.requestId || '').trim();
  const adminPassword =
    typeof body.adminPassword === 'string' ? body.adminPassword : '';
  const confirmDowntime = body.confirmDowntime === true;

  if (operation !== 'UPDATE' && operation !== 'ROLLBACK') {
    return {
      valid: false,
      error: 'ประเภทคำสั่ง (operation) ต้องเป็น UPDATE หรือ ROLLBACK เท่านั้น',
    };
  }

  // Strict allowlist pattern for releaseId & requestId (no path traversal, no shell metacharacters, no URLs)
  if (!/^[A-Za-z0-9._-]{2,64}$/.test(releaseId) || releaseId.includes('..')) {
    return {
      valid: false,
      error:
        'รหัสเวอร์ชัน (releaseId) มีรูปแบบไม่ถูกต้อง ห้ามมีอักขระพิเศษหรือ Path Traversal',
    };
  }

  if (!/^[A-Za-z0-9._-]{6,64}$/.test(requestId) || requestId.includes('..')) {
    return {
      valid: false,
      error: 'รหัสคำขอ (requestId) มีรูปแบบไม่ถูกต้อง',
    };
  }

  if (!adminPassword) {
    return {
      valid: false,
      error: 'กรุณายืนยันรหัสผ่านผู้ดูแลระบบ (Re-authentication) ก่อนดำเนินการ',
    };
  }

  if (!confirmDowntime) {
    return {
      valid: false,
      error: 'กรุณายืนยันการรับทราบช่วงเวลาหยุดให้บริการชั่วคราว (Downtime) ก่อนอัปเดต',
    };
  }

  return {
    valid: true,
    sanitized: {
      releaseId,
      operation,
      requestId,
      adminPassword,
      confirmDowntime,
    },
  };
}

/**
 * อ่านข้อมูลสถานะระบบแบบครบวงจรสำหรับหน้า "จัดการระบบ" (Admin System Management UI)
 */
export async function getSystemManagementStatus() {
  const identity = getCurrentReleaseIdentity();
  const winService = queryWindowsServiceStatus();
  const activeEngine = getActiveDbEngine();
  let dbConnected = false;
  let schemaCompatible = false;
  let schemaMode = 'UNKNOWN';

  try {
    const ping = await dbQuery('SELECT 1 AS ok');
    dbConnected = Array.isArray(ping) && ping.length > 0;
    const report = await validateDatabaseCompatibility();
    schemaCompatible = report.compatible;
    schemaMode =
      report.warnings.length > 0 ? 'LEGACY_8_TABLE_COMPATIBLE' : 'FULL_SCHEMA';
  } catch {
    dbConnected = false;
  }

  const approvedReleases = readApprovedReleases();
  const history = readUpdateHistory();
  const activeJob = readUpdateJobStatus();

  const lastCompleted = history.find((h) => h.status === 'COMPLETED');
  const lastUpdatedAt =
    identity.deployedAt || lastCompleted?.completedAt || null;

  const builtinUpdateEnabled =
    process.env.BUILTIN_SYSTEM_UPDATE_ENABLED === 'true';

  return {
    currentVersion: identity.version,
    currentCommit: identity.commitSha,
    currentShortCommit: identity.shortCommit,
    nodeVersion: identity.nodeVersion,
    runtimeExecPath: identity.runtimeExecPath,
    lastUpdatedAt,
    appStatus: 'ONLINE',
    uptimeSeconds: Math.floor(process.uptime()),
    windowsService: winService,
    database: {
      connected: dbConnected,
      engine: activeEngine,
      schemaCompatible,
      schemaMode,
      autoMigrate: process.env.AUTO_MIGRATE === 'true',
      skipInitialSeed: process.env.SKIP_INITIAL_SEED !== 'false',
    },
    builtinUpdateEnabled,
    approvedReleases,
    activeJob,
    recentHistory: history.slice(0, 10),
  };
}

/**
 * ส่งคำขอไปยัง Independent Background Updater (Windows Scheduled Task หรือ Test Executor)
 */
export async function enqueueAndTriggerIndependentUpdate(
  req: BoundedUpdateRequest,
  approvedRelease: ApprovedReleaseEntry
): Promise<SystemUpdateJobStatus> {
  const identity = getCurrentReleaseIdentity();

  // 1. Acquire atomic exclusive lock outside Application Release directory ('wx' = O_CREAT | O_EXCL)
  const lockPath = getUpdateLockFilePath();
  if (fs.existsSync(lockPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (Date.now() - Number(existing?.lockedAt || 0) >= 30 * 60 * 1000) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // keep existing lock if unreadable
    }
  }

  try {
    fs.writeFileSync(
      lockPath,
      JSON.stringify(
        {
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          lockedAt: Date.now(),
        },
        null,
        2
      ),
      { encoding: 'utf8', flag: 'wx' }
    );
  } catch (err: any) {
    if (err?.code === 'EEXIST') {
      throw new Error(
        'มีงานอัปเดตระบบกำลังทำงานอยู่แล้ว (Atomic Lock Active)'
      );
    }
    throw err;
  }

  // 2. Write bounded request file atomically to external update-queue
  const queueFile = getUpdateQueueRequestFilePath();
  try {
    fs.writeFileSync(queueFile, JSON.stringify(req, null, 2), 'utf8');
  } catch (err) {
    if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    throw err;
  }

  // 3. Initialize active status file (fallback to update-queue if Config\ is read-only to LocalService)
  const initialStatus: SystemUpdateJobStatus = {
    requestId: req.requestId,
    operation: req.operation,
    releaseId: req.releaseId,
    targetVersion: approvedRelease.version,
    targetCommit: approvedRelease.commitSha,
    previousVersion: identity.version,
    previousCommit: identity.commitSha,
    stage: 'CHECKING_VERSION',
    stageLabel: UPDATE_STAGE_THAI_LABELS.CHECKING_VERSION,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    healthVerified: false,
    rollbackPerformed: false,
    errorMessage: null,
    requestedBy: req.requestedBy,
  };
  try {
    writeUpdateJobStatus(initialStatus);
  } catch {
    const queueStatusPath = path.join(
      ensureSystemStateDir(),
      'update-queue',
      'pending-status.json'
    );
    fs.writeFileSync(
      queueStatusPath,
      JSON.stringify(initialStatus, null, 2),
      'utf8'
    );
  }

  // 4. Trigger Independent Background Updater
  if (customUpdaterExecutor) {
    await customUpdaterExecutor(req, approvedRelease);
    return readUpdateJobStatus();
  }

  if (process.platform === 'win32') {
    const taskName =
      process.env.UPDATER_SCHEDULED_TASK_NAME?.trim() ||
      'ProcurementStandaloneUpdater';
    const safeTaskName = taskName.replace(/[^A-Za-z0-9_\\-]/g, '');
    try {
      execFileSync('schtasks.exe', ['/Run', '/TN', safeTaskName], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      if (fs.existsSync(lockPath)) {
        fs.unlinkSync(lockPath);
      }
      const failedStatus: SystemUpdateJobStatus = {
        ...initialStatus,
        stage: 'FAILED',
        stageLabel: UPDATE_STAGE_THAI_LABELS.FAILED,
        completedAt: new Date().toISOString(),
        errorMessage:
          'ไม่สามารถเรียกทำงาน Independent Updater Scheduled Task ได้ กรุณาตรวจสอบว่าติดตั้ง Task "ProcurementStandaloneUpdater" แล้ว หรือรัน Update.ps1 ด้วยสิทธิ์ผู้ดูแลระบบ',
      };
      try {
        writeUpdateJobStatus(failedStatus);
        appendUpdateHistory({
          requestId: req.requestId,
          operation: req.operation,
          releaseId: req.releaseId,
          fromVersion: identity.version,
          fromCommit: identity.commitSha,
          toVersion: approvedRelease.version,
          toCommit: approvedRelease.commitSha,
          status: 'FAILED',
          stageLabel: UPDATE_STAGE_THAI_LABELS.FAILED,
          healthVerified: false,
          rollbackPerformed: false,
          requestedBy: req.requestedBy,
          startedAt: initialStatus.startedAt!,
          completedAt: failedStatus.completedAt!,
          details: failedStatus.errorMessage!,
        });
      } catch {
        // Config dir may be read-only to LocalService
      }
      throw new Error(failedStatus.errorMessage!);
    }
  }

  return readUpdateJobStatus();
}

/**
 * ลบข้อมูลความลับ (Password, Token, Secret) ออกจากข้อความ Log ก่อนส่งไปแสดงผลที่หน้าจอ Admin
 */
function redactLogLine(line: string): string {
  return line
    .replace(
      /(password|passwd|pwd|secret|token|authorization|cookie)\s*([:=])\s*([^\s,;"]+)/gi,
      '$1$2[REDACTED]'
    )
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
}

/**
 * อ่าน System Logs จริงจากไฟล์ `application.log`, `security.log` และ `deployment_*.log`
 */
export function readSystemLogsTail(maxLines = 120): {
  logDir: string;
  applicationLogs: string[];
  securityLogs: string[];
  deploymentLogs: string[];
} {
  const logDir = getLogDir();
  const appLogPath = path.join(logDir, 'application.log');
  const secLogPath = path.join(logDir, 'security.log');
  const readTail = (filePath: string): string[] => {
    if (!fs.existsSync(filePath)) return [];
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return content
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .slice(-maxLines)
        .map(redactLogLine);
    } catch {
      return [];
    }
  };

  let deploymentLogs: string[] = [];
  try {
    if (fs.existsSync(logDir)) {
      const files = fs
        .readdirSync(logDir)
        .filter((f) => /^deployment_.*\.log$/i.test(f) || /^update_.*\.log$/i.test(f))
        .sort()
        .reverse();
      if (files.length > 0) {
        deploymentLogs = readTail(path.join(logDir, files[0]));
      }
    }
  } catch {
    // ignore
  }

  return {
    logDir,
    applicationLogs: readTail(appLogPath),
    securityLogs: readTail(secLogPath),
    deploymentLogs,
  };
}
