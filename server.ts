/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [ROOT ENTRY POINT] จุดเริ่มต้นหลักสำหรับรันเซิร์ฟเวอร์ (Application Bootstrap)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * สถาปัตยกรรมของระบบถูกแยกออกเป็น 2 ส่วนหลักอย่างชัดเจนเพื่อความเป็นระเบียบ:
 *   1. โฟลเดอร์ `/backend` : เก็บโค้ดฝั่งเซิร์ฟเวอร์ทั้งหมด (`app.ts`, `db.ts`, `routes.ts`)
 *   2. โฟลเดอร์ `/src`     : เก็บโค้ดฝั่งหน้าจอผู้ใช้งาน Frontend React + TypeScript ทั้งหมด
 *
 * ไฟล์ `server.ts` ที่ระดับ Root นี้ทำหน้าที่เป็นจุดเริ่มต้น (Entry Point) ตามมาตรฐาน
 * ของคำสั่ง `npm run dev` และ `npm start` โดยเรียกใช้งานเซิร์ฟเวอร์จาก `./backend/app`
 */

import { createApp, startServer } from './backend/app';

export { createApp, startServer };

// ถ้ารันไฟล์นี้โดยตรง (เช่นผ่านคำสั่ง `tsx server.ts` หรือ `node --import tsx server.ts`)
// และไม่ได้อยู่ในโหมดรันชุดทดสอบอัตโนมัติ (Automated Test) ให้เปิดพอร์ต 3000 ทันที
if (
  process.env.PROCUREMENT_TEST_MODE !== 'true' &&
  process.env.NODE_ENV !== 'test' &&
  !process.env.VITEST
) {
  startServer().catch((err) => {
    console.error('[FATAL] Failed to start Procurement OS Server:', err);
    process.exit(1);
  });
}
