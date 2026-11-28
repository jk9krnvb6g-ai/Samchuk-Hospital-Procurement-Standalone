# 04. ความเข้ากันได้และการตรวจสอบโครงสร้างฐานข้อมูล (Database Compatibility & Schema Audit)

## 1. รายการตารางฐานข้อมูลหลักทั้ง 12 ตาราง

ระบบใช้ฐานข้อมูล `samchuk_procurement` บนเครื่อง `10.1.0.201:3306` (ชุดอักขระ `utf8mb4` / `utf8mb4_unicode_ci`) ประกอบด้วย 12 ตารางมาตรฐาน:

1. `system_settings`: เก็บค่าตั้งค่าระบบ (ปีงบประมาณปัจจุบัน, คำนำหน้าหนังสือราชการ, ชื่อโรงพยาบาล)
2. `departments`: ข้อมูลกลุ่มงานหลักของโรงพยาบาล
3. `sub_departments`: ข้อมูลฝ่าย/งานย่อย และรหัสย่อสำหรับออกเลขใบสั่งซื้อ/สั่งจ้าง (`code`)
4. `categories`: หมวดพัสดุและการผูกประเภททะเบียน (`allowed_types`)
5. `users`: ข้อมูลผู้ใช้งาน รหัสผ่านที่เข้ารหัสด้วย `bcryptjs` บทบาท (`ADMIN`, `USER`, `EXECUTIVE`) และสถานะการอนุมัติ
6. `document_sequences`: ตารางควบคุมลำดับเลขรันนิ่ง (`MASTER_SEQ`, `OFFICIAL_PO`, `OFFICIAL_HO`, `OFFICIAL_OTHER`) พร้อม Row-Level Lock
7. `procurement_records`: ตารางทะเบียนคุมพัสดุหลัก (จัดซื้อ `PO`, จัดจ้าง `HO`, ทะเบียนอื่นๆ `OTHER`, รองรับ Soft Delete)
8. `record_attachments`: ลิงก์เอกสารแนบของแต่ละรายการทะเบียนคุม
9. `sla_configs`: เกณฑ์ระยะเวลาดำเนินการมาตรฐาน (SLA) แยกตามขั้นตอน
10. `vendors`: ทะเบียนบริษัทคู่สัญญา/ร้านค้า เลขประจำตัวผู้เสียภาษี และข้อมูลติดต่อ
11. `audit_logs`: บันทึกประวัติการสร้าง แก้ไข ลบ กู้คืน และเปลี่ยนสถานะเอกสารทุกขั้นตอน
12. `schema_migrations`: บันทึกประวัติเวอร์ชันของโครงสร้างฐานข้อมูล

---

## 2. ระบบตรวจสอบโครงสร้างแบบไม่อัตโนมัติแก้ไข (Read-Only Schema Compatibility Verification)

ทุกครั้งที่ระบบเริ่มต้นทำงาน (`initDb()` ใน `backend/db.ts`) หรือมีการเรียก `/api/Procurement/health/ready` ในโหมด Production ระบบจะตรวจสอบโครงสร้างตารางผ่าน `INFORMATION_SCHEMA.TABLES` และ `INFORMATION_SCHEMA.COLUMNS` **แบบอ่านอย่างเดียว (Read-Only 100%)**:

- หากตารางและคอลัมน์ครบถ้วน: ระบบเริ่มทำงานตามปกติ
- หากตารางหรือคอลัมน์ขาดหาย: ระบบจะหยุดการทำงานทันที (Fail-Closed) พร้อมแจ้งชื่อตารางและคอลัมน์ที่ขาดหายใน `error.log` โดยไม่ทำการ `ALTER` หรือ `DROP` ข้อมูลเดิมโดยพลการ

---

## 3. การใช้เครื่องมือตรวจสอบโครงสร้างฐานข้อมูล (`npm run db:audit`)

ผู้ดูแลระบบสามารถตรวจสอบความพร้อมของฐานข้อมูลบน `10.1.0.201` ได้ตลอดเวลาโดยไม่กระทบข้อมูลจริง:

```powershell
cd D:\WebApps\Procurement\App
npm run db:audit
```

ผลลัพธ์ที่ได้จะแสดง:
- สถานะการเชื่อมต่อ MySQL (`10.1.0.201:3306`)
- ตารางที่พบครบถ้วน / ตารางที่ขาดหาย / คอลัมน์ที่ขาดหาย
- ตารางเพิ่มเติมในฐานข้อมูล (Extra Tables) ซึ่งระบบจะเก็บรักษาไว้ไม่แตะต้อง

---

## 4. การรัน Migration อย่างปลอดภัย (`npm run db:migrate`)

ระบบไม่อนุญาตให้รัน Migration อัตโนมัติขณะบูต Windows Service หากต้องการสร้างตารางเริ่มต้นจาก `migrations/001_schema_init.sql` ต้องรันด้วยคำสั่ง Manual CLI เท่านั้น:

1. **โหมดตรวจสอบล่วงหน้า (Dry-Run — ค่าเริ่มต้น)**:
   ```powershell
   npm run db:migrate
   ```
   แสดงรายการคำสั่ง SQL ที่จะรันโดยไม่แก้ไขฐานข้อมูลจริง

2. **โหมดอนุมัติรันจริง (Explicit Approval)**:
   ```powershell
   npm run db:migrate -- --approve-migrations
   ```
   หมายเหตุ: สคริปต์มีระบบป้องกันคำสั่งอันตราย (`DROP TABLE`, `DROP DATABASE`, `TRUNCATE TABLE`) โดยอัตโนมัติ

---

## 5. กลไกป้องกันเลขซ้ำภายใต้การใช้งานพร้อมกัน (Concurrency & Deadlock Protection)

ในการออกเลขคำขอ (`MASTER_SEQ` เลขไทย) และเลขใบสั่งซื้อ/สั่งจ้าง/ทะเบียนอื่น (`OFFICIAL_PO`, `OFFICIAL_HO`, `OFFICIAL_OTHER`):
1. ใช้ Transaction (`BEGIN` ... `COMMIT` / `ROLLBACK`)
2. รัน `INSERT IGNORE INTO document_sequences ... VALUES (?, ?, ?, 0, ?)` เพื่อเตรียมแถวเป้าหมายโดยไม่เกิด Gap-Lock Conflict
3. รัน `SELECT current_seq FROM document_sequences WHERE ... FOR UPDATE` เพื่อล็อกแถวลำดับปัจจุบัน
4. อัปเดตลำดับถัดไปพร้อมเงื่อนไข `AND current_seq < ?`
5. มีระบบลองใหม่อัตโนมัติ (Automatic Retry สูงสุด 5 ครั้ง) กรณี MySQL แจ้ง `ER_LOCK_DEADLOCK (1213)` หรือ `ER_LOCK_WAIT_TIMEOUT (1205)`
