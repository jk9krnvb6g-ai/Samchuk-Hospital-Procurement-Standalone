/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] ระบบบันทึกเหตุการณ์และหมุนเวียนไฟล์ล็อก (Structured Logger & Log Rotation)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * แยกไฟล์บันทึกออกเป็นหมวดหมู่ตามมาตรฐานความปลอดภัย:
 *   - application.log : เหตุการณ์การทำงานทั่วไปของแอปพลิเคชัน
 *   - error.log       : ข้อผิดพลาดของระบบและฐานข้อมูล
 *   - access.log      : ประวัติการเรียกใช้งาน HTTP/HTTPS API
 *   - security.log    : เหตุการณ์ด้านความปลอดภัย (Login ล้มเหลว, สิทธิ์ถูกปฏิเสธ, การเข้าถึงไฟล์ต้องห้าม)
 *
 * รองรับ:
 *   - การปกปิดข้อมูลความลับอัตโนมัติ (Secret Redaction: รหัสผ่าน, Token, SESSION_SECRET)
 *   - การหมุนเวียนไฟล์อัตโนมัติเมื่อขนาดเกินกำหนด (`LOG_MAX_SIZE_MB`)
 *   - การจำกัดจำนวนไฟล์ย้อนหลัง (`LOG_RETENTION_FILES`) เพื่อป้องกันดิสก์เต็ม
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

export type LogCategory = 'application' | 'error' | 'access' | 'security';

const SENSITIVE_KEY_PATTERN =
  /(password|pass|token|secret|authorization|cookie|private_key|license_no)/i;

/**
 * ปกปิดข้อมูลความลับใน Object ก่อนบันทึกลงไฟล์ Log
 * ห้ามบันทึก Database Password, Session Token, Private Key ลงใน Log เด็ดขาด
 */
export function redactSecrets(input: any): any {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') {
    return input
      .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/(password|secret|token)\s*[:=]\s*[^\s,&]+/gi, '$1=[REDACTED]');
  }
  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item));
  }
  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return input;
}

export function getLogDir(): string {
  const configured = process.env.LOG_DIR?.trim();
  if (configured) {
    if (process.platform !== 'win32' && /^[A-Za-z]:[/\\]/.test(configured)) {
      return path.join(os.tmpdir(), 'samchuk_procurement_logs');
    }
    return path.resolve(configured);
  }
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return path.join(os.tmpdir(), 'samchuk_procurement_test_logs');
  }
  return path.join(os.tmpdir(), 'samchuk_procurement_logs');
}

function rotateLogIfNeeded(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const maxMb = Math.max(Number(process.env.LOG_MAX_SIZE_MB || 10), 1);
    const maxBytes = maxMb * 1024 * 1024;
    const stats = fs.statSync(filePath);
    if (stats.size < maxBytes) return;

    const retention = Math.max(Number(process.env.LOG_RETENTION_FILES || 30), 2);
    const dir = path.dirname(filePath);
    const ext = path.extname(filePath);
    const base = path.basename(filePath, ext);

    // ลบไฟล์เก่าสุดที่เกินจำนวน Retention
    const oldest = path.join(dir, `${base}.${retention}${ext}`);
    if (fs.existsSync(oldest)) {
      fs.unlinkSync(oldest);
    }

    for (let i = retention - 1; i >= 1; i--) {
      const src = path.join(dir, `${base}.${i}${ext}`);
      const dst = path.join(dir, `${base}.${i + 1}${ext}`);
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }

    fs.renameSync(filePath, path.join(dir, `${base}.1${ext}`));
  } catch {
    // ไม่ให้ปัญหาการหมุนเวียน Log ทำให้ระบบหลักหยุดทำงาน
  }
}

export function writeStructuredLog(
  category: LogCategory,
  level: 'INFO' | 'WARN' | 'ERROR' | 'SECURITY',
  message: string,
  meta?: Record<string, any>
): void {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_FILE_LOGS !== 'true') {
    return;
  }
  try {
    const logDir = getLogDir();
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    const filePath = path.join(logDir, `${category}.log`);
    rotateLogIfNeeded(filePath);

    const entry = {
      timestamp: new Date().toISOString(),
      pid: process.pid,
      category,
      level,
      message: redactSecrets(message),
      ...(meta ? { meta: redactSecrets(meta) } : {}),
    };

    fs.appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Fail-safe logging
  }
}

export const logger = {
  info(message: string, meta?: Record<string, any>) {
    writeStructuredLog('application', 'INFO', message, meta);
  },
  warn(message: string, meta?: Record<string, any>) {
    writeStructuredLog('application', 'WARN', message, meta);
  },
  error(message: string, meta?: Record<string, any>) {
    writeStructuredLog('error', 'ERROR', message, meta);
  },
  access(message: string, meta?: Record<string, any>) {
    writeStructuredLog('access', 'INFO', message, meta);
  },
  security(message: string, meta?: Record<string, any>) {
    writeStructuredLog('security', 'SECURITY', message, meta);
  },
};
