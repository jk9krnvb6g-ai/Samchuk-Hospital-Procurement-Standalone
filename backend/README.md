# โครงสร้างฝั่ง Backend (`/backend`)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Registry System — Standalone Edition)**

โฟลเดอร์ `/backend` นี้เก็บซอร์สโค้ดฝั่งเซิร์ฟเวอร์ (Server-side) ทั้งหมดของระบบ โดยแยกออกจากโฟลเดอร์ `/src` (ซึ่งเป็นส่วนแสดงผลหน้าจอ React Frontend) อย่างชัดเจน เพื่อให้ศึกษาและดูแลรักษาได้ง่าย

---

## รายชื่อไฟล์ในโฟลเดอร์ `/backend`

1. **`/backend/app.ts` (Express Application Factory & Server Bootstrapper)**
   - สร้างและตั้งค่า Express Server
   - กำหนด HTTP Security Headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`)
   - เชื่อมต่อ REST API เข้ากับเส้นทาง `/api/Procurement`
   - เชื่อมต่อกับ Vite Dev Server (ในโหมดพัฒนา) หรือเสิร์ฟไฟล์ Static จาก `/dist` (ในโหมด Production)

2. **`/backend/db.ts` (Database Engine, Safe Migrations & Atomic Numbering Engine)**
   - รองรับการเชื่อมต่อฐานข้อมูล 2 รูปแบบ (Dual-Engine): **SQLite 3 (WAL Mode)** และ **MySQL / MariaDB**
   - จัดการสร้างและอัปเดตตารางฐานข้อมูลทั้ง 12 ตารางอัตโนมัติ (`runSafeMigrations`) โดยไม่กระทบข้อมูลเดิม
   - มีระบบ `AsyncMutex` (`withTransaction`) เพื่อจัดคิวธุรกรรมฐานข้อมูลแบบเรียงลำดับ ป้องกันปัญหาเลขซ้ำเมื่อมีเจ้าหน้าที่กดบันทึกพร้อมกันหลายเครื่อง
   - มีฟังก์ชัน `generateMasterSequenceTx` สำหรับออกเลขคำขอ/เลขรายงานขอ/เลขตรวจรับ (เลขไทย)
   - มีฟังก์ชัน `generateOfficialNumberTx` สำหรับออกเลขสั่งซื้อ (PO) / เลขสั่งจ้าง (HO) / เลขอ้างอิง (OTHER) ตามกลุ่มงานและปีงบประมาณ

3. **`/backend/routes.ts` (REST API Controller & Role-Based Access Control)**
   - จัดการ API ทั้งหมดภายใต้ `/api/Procurement/*`
   - ตรวจสอบสิทธิ์ผู้ใช้งาน (`requireAuth`) และบทบาท (`requireRole(['ADMIN', 'USER', 'EXECUTIVE'])`)
   - คำนวณข้อมูลสรุปสำหรับ Dashboard ภาพรวม และ Executive Dashboard (แยก 4 ไตรมาส และเกณฑ์ พ.ร.บ. จัดซื้อจัดจ้างฯ พ.ศ. 2560)
   - จัดการระบบสำรองข้อมูลและกู้คืนข้อมูลพร้อมตรวจสอบค่า `SHA-256 Checksum`
