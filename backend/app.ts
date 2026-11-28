/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [BACKEND] ตัวจัดการสร้างเซิร์ฟเวอร์ Express และการเชื่อมต่อ Frontend (Server Application Factory)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้ทำหน้าที่:
 * 1. เริ่มต้นระบบฐานข้อมูล (`initDatabase()`)
 * 2. สร้าง Express Application พร้อมตั้งค่า Security Headers มาตรฐาน
 * 3. ผูก REST API ทั้งหมดไว้ที่เส้นทาง `/api/Procurement`
 * 4. เชื่อมต่อกับฝั่ง Frontend (`/src`):
 *    - ในโหมดพัฒนา (Development): ใช้ Vite Middleware เพื่อคอมไพล์ React UI แบบทันที
 *    - ในโหมดใช้งานจริง (Production): เสิร์ฟไฟล์ Static ความเร็วสูงจากโฟลเดอร์ `/dist`
 */

import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { getActiveDbEngine, initDatabase } from './db';
import procurementRouter from './routes';

dotenv.config();

/**
 * สร้างและตั้งค่า Express Application
 * @param options.attachFrontend กำหนดว่าจะให้เสิร์ฟหน้าเว็บ Frontend ด้วยหรือไม่
 * @param options.skipVite กำหนดให้ข้ามการโหลด Vite Middleware (เช่น เมื่อรันชุดทดสอบใน `/tests`)
 */
export async function createApp(options?: {
  attachFrontend?: boolean;
  skipVite?: boolean;
}) {
  // 1. เริ่มต้นฐานข้อมูลและรัน Safe Schema Migration อัตโนมัติ
  await initDatabase();

  const app = express();

  // 2. ตั้งค่าให้รับส่งข้อมูล JSON ขนาดใหญ่ได้สูงสุด 25MB (รองรับการอัปโหลดไฟล์ JSON สำรองข้อมูลขนาดใหญ่)
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // 3. ตั้งค่า HTTP Security Headers เพื่อความปลอดภัยของระบบสารสนเทศโรงพยาบาล
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // 4. ผูกเส้นทาง API หลักของระบบทะเบียนคุมพัสดุ
  app.use('/api/Procurement', procurementRouter);

  // 5. เชื่อมต่อส่วนแสดงผล Frontend (React SPA)
  const shouldServeFrontend =
    options?.attachFrontend !== false && options?.skipVite !== true;

  if (shouldServeFrontend) {
    if (process.env.NODE_ENV !== 'production') {
      // โหมดพัฒนา: ใช้ Vite Server Middleware
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      // โหมดใช้งานจริง (Production): เสิร์ฟไฟล์ที่ Build แล้วจากโฟลเดอร์ dist/
      const distPath = path.join(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  return app;
}

/**
 * เริ่มต้นเปิดพอร์ต HTTP Server (ค่าเริ่มต้น: พอร์ต 3000)
 */
export async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  const app = await createApp({ attachFrontend: true });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Procurement OS Standalone] Server listening on http://0.0.0.0:${PORT} (DB: ${getActiveDbEngine()})`
    );
  });
}
