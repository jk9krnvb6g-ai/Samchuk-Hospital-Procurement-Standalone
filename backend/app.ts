/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] เซิร์ฟเวอร์ HTTPS Single-Port และการกำหนดเส้นทาง (HTTPS Server & Routing Factory)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Production Hardening V1.0)
 * ============================================================================
 *
 * คุณสมบัติสำคัญ (Phase 2, 3, 4, 7):
 * 1. Single-Port HTTPS Architecture (พอร์ต 4102):
 *    - โปรเซส Node.js + Express เดียวรับผิดชอบทั้ง HTTPS Server, Frontend (`/Procurement/`)
 *      และ Backend REST API (`/api/Procurement/`)
 *    - ในโหมด Production บังคับใช้ HTTPS เท่านั้น (ห้าม Fallback ไป HTTP)
 *    - ตรวจสอบไฟล์ Certificate และ Private Key ด้วย `tls.createSecureContext` ก่อนเปิดพอร์ต
 * 2. การป้องกันการเข้าถึงไฟล์ความลับผ่าน HTTP (Sensitive File Confinement):
 *    - บล็อกการดาวน์โหลด `.env`, `*.sqlite`, `*.db`, `*.key`, `*.pem`, `*.pfx`, `/data/*`, `/backups/*`
 * 3. การจัดการเส้นทาง API และ SPA Fallback:
 *    - เส้นทาง `/api/*` ที่ไม่มีอยู่จะตอบกลับเป็น JSON 404 เสมอ (ไม่ส่ง `index.html`)
 *    - เส้นทางภายใต้ `/Procurement/*` รองรับการ Refresh หน้าเว็บ (SPA Fallback)
 */

import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import tls from 'tls';
import { createServer as createViteServer } from 'vite';
import { closeDatabase, getActiveDbEngine, initDatabase } from './db';
import { logger } from './logger';
import procurementRouter, { verifyFrontendBuildArtifacts } from './routes';

const customEnvPath = process.env.PROCUREMENT_ENV_FILE?.trim();
if (customEnvPath && fs.existsSync(customEnvPath)) {
  dotenv.config({ path: customEnvPath });
} else {
  dotenv.config();
}

export { verifyFrontendBuildArtifacts };

export interface HttpsCredentials {
  cert: string;
  key: string;
  certPath: string;
  keyPath: string;
}

/**
 * ตรวจสอบความพร้อมและความถูกต้องของใบรับรอง HTTPS (Certificate & Private Key)
 * - ในโหมด Production (`NODE_ENV=production`) บังคับต้องเปิด `HTTPS_ENABLED=true` เสมอ
 * - ตรวจสอบว่าไฟล์มีอยู่จริง อ่านได้ และมีโครงสร้าง PEM ที่เข้าคู่กันได้จริง
 */
export function validateHttpsCredentials(
  env: NodeJS.ProcessEnv = process.env
): HttpsCredentials | null {
  const isProd = env.NODE_ENV === 'production';
  const httpsEnabled = String(env.HTTPS_ENABLED || '').toLowerCase() === 'true';

  if (isProd && !httpsEnabled) {
    throw new Error(
      '[FAIL-CLOSED] Production requires HTTPS_ENABLED=true. HTTP fallback is strictly forbidden in production.'
    );
  }

  if (!httpsEnabled) {
    return null;
  }

  const certPath = (env.HTTPS_CERT_PATH || env.SSL_CERT_PATH || '').trim();
  const keyPath = (env.HTTPS_KEY_PATH || env.SSL_KEY_PATH || '').trim();

  if (!certPath || !keyPath) {
    throw new Error(
      '[FAIL-CLOSED] HTTPS_ENABLED=true requires both HTTPS_CERT_PATH and HTTPS_KEY_PATH to be configured.'
    );
  }

  const resolvedCertPath = path.resolve(certPath);
  const resolvedKeyPath = path.resolve(keyPath);

  if (!fs.existsSync(resolvedCertPath)) {
    throw new Error(
      `[FAIL-CLOSED] HTTPS Certificate file not found at: ${resolvedCertPath}`
    );
  }

  if (!fs.existsSync(resolvedKeyPath)) {
    throw new Error(
      `[FAIL-CLOSED] HTTPS Private Key file not found at: ${resolvedKeyPath}`
    );
  }

  let cert = '';
  let key = '';
  try {
    cert = fs.readFileSync(resolvedCertPath, 'utf8');
    key = fs.readFileSync(resolvedKeyPath, 'utf8');
  } catch (err: any) {
    throw new Error(
      `[FAIL-CLOSED] Unable to read HTTPS Certificate or Private Key (${
        err?.message || 'read error'
      }).`
    );
  }

  if (
    !cert.includes('-----BEGIN CERTIFICATE-----') ||
    !key.includes('PRIVATE KEY-----')
  ) {
    throw new Error(
      '[FAIL-CLOSED] Invalid PEM format in HTTPS_CERT_PATH or HTTPS_KEY_PATH.'
    );
  }

  try {
    tls.createSecureContext({
      cert,
      key,
      minVersion: 'TLSv1.2',
    });
  } catch (err: any) {
    throw new Error(
      `[FAIL-CLOSED] Invalid TLS Certificate or Private Key pair (${
        err?.message || 'TLS context error'
      }).`
    );
  }

  return {
    cert,
    key,
    certPath: resolvedCertPath,
    keyPath: resolvedKeyPath,
  };
}

/**
 * ปรับรูปแบบ Base Path ให้ขึ้นต้นด้วย `/` และลงท้ายด้วย `/` เสมอ (เช่น `/Procurement/`)
 */
export function normalizeFrontendBasePath(raw?: string): string {
  const cleaned = (raw || '/Procurement/').trim();
  const withLeading = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

/**
 * ปรับรูปแบบ API Base Path ให้ขึ้นต้นด้วย `/` และไม่ลงท้ายด้วย `/` (เช่น `/api/Procurement`)
 */
export function normalizeApiBasePath(raw?: string): string {
  const cleaned = (raw || '/api/Procurement').trim();
  const withLeading = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return withLeading.length > 1 && withLeading.endsWith('/')
    ? withLeading.slice(0, -1)
    : withLeading;
}

const BLOCKED_PATH_REGEX =
  /(^|\/)(\.env(\..+)?|\.git(\/.*)?|.*\.(sqlite|sqlite-wal|sqlite-shm|db|key|pem|pfx|p12|crt|csr|sql|bak)|data(\/.*)?|backups(\/.*)?|backend(\/.*)?|migrations(\/.*)?|scripts(\/.*)?|deployment(\/.*)?|service(\/.*)?)$/i;

/**
 * สร้างและตั้งค่า Express Application
 */
export async function createApp(options?: {
  attachFrontend?: boolean;
  skipVite?: boolean;
  distPath?: string;
}) {
  await initDatabase();

  const app = express();
  app.disable('x-powered-by');

  const frontendBasePath = normalizeFrontendBasePath(process.env.FRONTEND_BASE_PATH);
  const frontendMountPath =
    frontendBasePath.length > 1 && frontendBasePath.endsWith('/')
      ? frontendBasePath.slice(0, -1)
      : frontendBasePath;
  const apiBasePath = normalizeApiBasePath(process.env.API_BASE_PATH);

  // 1. ตั้งค่า HTTP Security Headers มาตรฐานระดับองค์กร (Phase 7 Security Hardening)
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=()'
    );
    if (
      process.env.NODE_ENV === 'production' ||
      String(process.env.HTTPS_ENABLED).toLowerCase() === 'true'
    ) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
    }

    // บันทึก Access Log สำหรับการเรียก API
    if (req.path.startsWith('/api/')) {
      logger.access(`${req.method} ${req.originalUrl}`, {
        ip: req.ip || req.socket.remoteAddress,
      });
    }
    next();
  });

  // 2. ป้องกันการดาวน์โหลดไฟล์ความลับ ฐานข้อมูล ไฟล์สำรองข้อมูล และ Certificate ผ่าน HTTP
  app.use((req: Request, res: Response, next: NextFunction) => {
    let decodedPath = req.path;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).json({
        success: false,
        code: 'MALFORMED_URI',
        message: 'รูปแบบ URL ไม่ถูกต้อง',
      });
      return;
    }

    if (
      !decodedPath.startsWith('/api/') &&
      (decodedPath.includes('..') || BLOCKED_PATH_REGEX.test(decodedPath))
    ) {
      logger.security('Blocked unauthorized access attempt to protected file path', {
        path: decodedPath,
        ip: req.ip || req.socket.remoteAddress,
      });
      res.status(403).json({
        success: false,
        code: 'FORBIDDEN_RESOURCE',
        message: 'ไม่อนุญาตให้เข้าถึงไฟล์ระบบหรือไฟล์ความลับผ่านเว็บเซิร์ฟเวอร์',
      });
      return;
    }
    next();
  });

  // 3. จำกัดขนาด Request Body สูงสุด 25MB (รองรับการกู้คืนไฟล์สำรองข้อมูล JSON)
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // 4. ผูกเส้นทาง Backend REST API (`/api/Procurement`)
  app.use(apiBasePath, procurementRouter);
  if (apiBasePath !== '/api/Procurement') {
    app.use('/api/Procurement', procurementRouter);
  }

  // 5. เส้นทาง `/api/*` อื่นๆ ที่ไม่ตรงกับ API ใดเลย ต้องตอบ JSON 404 เสมอ (ห้ามส่ง index.html)
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      code: 'API_NOT_FOUND',
      message: `ไม่พบเส้นทาง API ที่ระบุ (${req.method} ${req.originalUrl})`,
    });
  });

  // 6. เชื่อมต่อส่วนแสดงผล Frontend ภายใต้ `/Procurement/` (และรองรับ `/` สำหรับการ Redirect/Preview)
  const shouldServeFrontend =
    options?.attachFrontend !== false && options?.skipVite !== true;

  if (shouldServeFrontend) {
    const distPath = options?.distPath || path.join(process.cwd(), 'dist');
    const distIndexHtml = path.join(distPath, 'index.html');
    const isProd = process.env.NODE_ENV === 'production';

    // P0-07: ในโหมด Production หาก dist/index.html หรือไฟล์ JS/CSS ที่อ้างอิงไม่มีอยู่จริง ต้อง Fail-Closed ทันที
    if (isProd) {
      const feCheck = verifyFrontendBuildArtifacts(distPath, true);
      if (!feCheck.valid) {
        throw new Error(
          `[FAIL-CLOSED] Production frontend build verification failed: ${feCheck.error}`
        );
      }
    }

    const useStaticDist =
      isProd ||
      Boolean(options?.distPath) ||
      (process.env.NODE_ENV === 'test' && fs.existsSync(distIndexHtml));

    if (!useStaticDist) {
      // โหมดพัฒนา (Development): ใช้ Vite Dev Middleware
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      // โหมดใช้งานจริง (Production): เสิร์ฟ Static Files จาก dist/ ภายใต้ /Procurement/
      app.use(frontendMountPath, express.static(distPath, { index: false, redirect: false }));
      app.use('/', express.static(distPath, { index: false, redirect: false }));

      // SPA Fallback สำหรับทุกหน้าภายใต้ `/Procurement/` และ `/Procurement/*`
      // P0-05 & P0-07: ห้ามส่ง Empty HTML พร้อม HTTP 200 หาก dist/index.html หรือ Assets หายไป ต้องตอบ HTTP 503 เสมอ
      const sendSpaIndex = (_req: Request, res: Response) => {
        const check = verifyFrontendBuildArtifacts(distPath, isProd);
        if (!check.valid) {
          res.status(503).json({
            success: false,
            code: 'FRONTEND_BUILD_UNAVAILABLE',
            message: 'ไม่พบไฟล์ Frontend Build (dist/index.html หรือ JS/CSS Assets) บนเซิร์ฟเวอร์',
            details: check.error,
            missingAssets: check.missingAssets,
          });
          return;
        }
        res.status(200).type('html').sendFile(distIndexHtml);
      };

      // P0-05: แยกพฤติกรรม `/Procurement` (ไม่มี /) และ `/Procurement/` (มี /) อย่างชัดเจน
      // เนื่องจาก Express 4 มีค่าเริ่มต้น strict routing = false ทำให้ app.get('/Procurement') จับทั้งสองรูปแบบ
      // - GET /Procurement  (ไม่มี /) -> HTTP 302 Redirect ไปยัง /Procurement/
      // - GET /Procurement/ (มี /)    -> HTTP 200 เสิร์ฟ dist/index.html (Content-Type: text/html)
      if (frontendMountPath !== '/') {
        app.get(frontendMountPath, (req: Request, res: Response) => {
          const rawPath = (req.originalUrl || req.url || '').split('?')[0];
          if (rawPath === frontendMountPath) {
            res.redirect(302, frontendBasePath);
            return;
          }
          sendSpaIndex(req, res);
        });
      }

      app.get(`${frontendMountPath}/*`, sendSpaIndex);
      app.get('*', sendSpaIndex);
    }
  }

  // 7. Global Express Error Handler — ป้องกัน Unhandled Rejection / Malformed JSON Body ไม่ให้ Request ค้าง
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }
    if (err instanceof SyntaxError && 'status' in err && (err as any).status === 400) {
      res.status(400).json({
        success: false,
        code: 'INVALID_JSON_PAYLOAD',
        message: 'รูปแบบข้อมูล JSON ในคำขอไม่ถูกต้อง (Malformed JSON Request Body)',
      });
      return;
    }
    console.error(
      JSON.stringify({
        event: 'EXPRESS_UNHANDLED_ERROR',
        code: err?.code || null,
        message: err?.message || 'Internal Server Error',
      })
    );
    res.status(err?.statusCode || err?.status || 500).json({
      success: false,
      code: err?.code || 'INTERNAL_SERVER_ERROR',
      message: 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์',
    });
  });

  return app;
}

/**
 * สร้าง HTTP หรือ HTTPS Server Instance ตามการตั้งค่าสภาพแวดล้อม
 * - ในโหมด Production: บังคับสร้าง HTTPS Server เท่านั้น (Fail-Closed หาก Certificate ไม่ถูกต้อง)
 */
export async function createProtocolServer(
  env: NodeJS.ProcessEnv = process.env,
  options?: { attachFrontend?: boolean; skipVite?: boolean; distPath?: string }
): Promise<{
  server: http.Server | https.Server;
  protocol: 'http' | 'https';
  host: string;
  port: number;
}> {
  const creds = validateHttpsCredentials(env);
  if (env.NODE_ENV === 'production' && options?.attachFrontend !== false && options?.skipVite !== true) {
    const feCheck = verifyFrontendBuildArtifacts(options?.distPath, true);
    if (!feCheck.valid) {
      throw new Error(
        `[FAIL-CLOSED] Production startup blocked: ${feCheck.error}`
      );
    }
  }
  const app = await createApp(options);
  const host = env.HOST || '0.0.0.0';
  const defaultPort = env.NODE_ENV === 'production' ? 4102 : 3000;
  const port = Number(env.PORT || defaultPort);

  if (creds) {
    const httpsServer = https.createServer(
      {
        cert: creds.cert,
        key: creds.key,
        minVersion: 'TLSv1.2',
      },
      app
    );
    return { server: httpsServer, protocol: 'https', host, port };
  }

  const httpServer = http.createServer(app);
  return { server: httpServer, protocol: 'http', host, port };
}

/**
 * เริ่มต้นรันเซิร์ฟเวอร์หลัก พร้อมระบบ Graceful Shutdown สำหรับ Windows Service (WinSW)
 */
export async function startServer() {
  const { server, protocol, host, port } = await createProtocolServer(process.env, {
    attachFrontend: true,
  });

  const frontendBasePath = normalizeFrontendBasePath(process.env.FRONTEND_BASE_PATH);
  const apiBasePath = normalizeApiBasePath(process.env.API_BASE_PATH);

  server.listen(port, host, () => {
    const msg = `[ProcurementStandalone] ${protocol.toUpperCase()} Server listening on ${protocol}://${host}:${port}${frontendBasePath} (API: ${apiBasePath}, DB: ${getActiveDbEngine()}, PID: ${process.pid})`;
    console.log(msg);
    logger.info(msg, {
      protocol,
      host,
      port,
      frontendBasePath,
      apiBasePath,
      engine: getActiveDbEngine(),
      pid: process.pid,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}. Starting graceful shutdown of ProcurementStandalone...`);
    server.close(async () => {
      await closeDatabase();
      logger.info('ProcurementStandalone shutdown complete.');
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}
