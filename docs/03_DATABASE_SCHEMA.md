# 3. โครงสร้างฐานข้อมูลและการจัดการข้อมูล (Database Architecture & Schema)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Samchuk Hospital Procurement Registry System — Standalone Edition)**

เอกสารฉบับนี้อธิบายสถาปัตยกรรมฐานข้อมูลของระบบ ซึ่งอยู่ในไฟล์ **`/backend/db.ts`** รวมถึงรายละเอียดตารางข้อมูลทั้ง 12 ตาราง กลไกป้องกันเลขซ้ำด้วย Transaction Mutex และมาตรฐานการสำรองข้อมูลพร้อมรหัสตรวจสอบความถูกต้อง (`SHA-256 Checksum`)

---

## 3.1 สถาปัตยกรรมฐานข้อมูลแบบ Dual-Engine (SQLite & MySQL)

ระบบได้รับการออกแบบให้รองรับฐานข้อมูลเชิงสัมพันธ์ (Relational Database) 2 รูปแบบโดยใช้คำสั่ง SQL มาตรฐานเดียวกัน:

1. **SQLite 3 (Transactional WAL Mode — ค่าเริ่มต้น)**
   - เก็บข้อมูลลงไฟล์จริงที่ `/data/procurement_standalone_test.sqlite`
   - เปิดโหมด `PRAGMA journal_mode = WAL` (Write-Ahead Logging) และ `PRAGMA foreign_keys = ON` เพื่อความเร็วในการอ่านเขียนพร้อมกันและความปลอดภัยของข้อมูลสูงสุด
2. **MySQL 8.0+ / MariaDB 10.6+ (Enterprise Server Mode)**
   - เชื่อมต่อผ่าน Connection Pool (`mysql2/promise`) รองรับชุดอักขระภาษาไทย `utf8mb4`
   - ใช้ `SELECT ... FOR UPDATE` ร่วมกับ `AsyncMutex` เพื่อล็อกแถวลำดับเลขทะเบียนขณะออกเลขใหม่

---

## 3.2 รายละเอียดตารางฐานข้อมูลทั้ง 12 ตาราง (12 Database Tables)

### ตารางที่ 1: `schema_migrations` (ประวัติการอัปเดตโครงสร้างตาราง)
เก็บรายการเวอร์ชันของ Schema ที่รันไปแล้ว เพื่อป้องกันการรันซ้ำเมื่อรีสตาร์ทเซิร์ฟเวอร์
- `version` (VARCHAR, Primary Key) — รหัสเวอร์ชัน เช่น `001_initial_standalone_schema`
- `applied_at` (BIGINT) — เวลาที่อัปเดต (Unix Timestamp ms)

### ตารางที่ 2: `work_groups` (ข้อมูลหลัก: กลุ่มงานของโรงพยาบาล)
- `id` (VARCHAR, PK) — รหัสกลุ่มงาน เช่น `wg_1`
- `name` (VARCHAR) — ชื่อกลุ่มงาน เช่น `กลุ่มงานบริหารทั่วไป`
- `prefix` (VARCHAR) — ตัวย่อสำหรับออกเลข PO/HO/OTHER เช่น `บท`
- `is_active` (TINYINT) — สถานะเปิดใช้งาน (`1` = เปิด, `0` = ปิด)
- `created_at`, `updated_at` (BIGINT)

### ตารางที่ 3: `departments` (ข้อมูลหลัก: ฝ่าย/งานภายใต้กลุ่มงาน)
- `id` (VARCHAR, PK) — รหัสฝ่าย/งาน เช่น `dept_1`
- `name` (VARCHAR) — ชื่อฝ่าย/งาน เช่น `พัสดุ`, `การเงิน`, `ซ่อมบำรุง`
- `prefix` (VARCHAR) — ตัวย่อของฝ่าย/งาน เช่น `พด`, `กง`, `ซบ`
- `request_prefix` (VARCHAR) — คำนำหน้าเลขที่หนังสือคำขอ เช่น `สพ ๐๐๓๓.๐๖/๑/๒/`
- `work_group_id` (VARCHAR, FK -> `work_groups.id`) — รหัสกลุ่มงานต้นสังกัด
- `is_active` (TINYINT) — สถานะเปิดใช้งาน
- `created_at`, `updated_at` (BIGINT)

### ตารางที่ 4: `procurement_categories` (ข้อมูลหลัก: หมวดพัสดุ)
- `id` (VARCHAR, PK) — รหัสหมวดพัสดุ เช่น `cat_1`
- `name` (VARCHAR) — ชื่อหมวดพัสดุ เช่น `วัสดุ`, `ครุภัณฑ์`, `ที่ดินและสิ่งก่อสร้าง`, `จ้างเหมาบริการ`, `ซ่อมบำรุง`
- `department_id` (VARCHAR) — รหัสฝ่าย/งานที่รับผิดชอบหลัก
- `is_active` (TINYINT) — สถานะเปิดใช้งาน
- `created_at`, `updated_at` (BIGINT)

### ตารางที่ 5: `users` (บัญชีผู้ใช้งานและบุคลากร)
- `id` (VARCHAR, PK) — รหัสผู้ใช้
- `username` (VARCHAR, UNIQUE) — ชื่อผู้ใช้สำหรับเข้าสู่ระบบ
- `password` (VARCHAR) — รหัสผ่านที่เข้ารหัสด้วย `bcrypt` (Salt Rounds = 10)
- `name` (VARCHAR) — ชื่อ-นามสกุลจริง
- `email` (VARCHAR) — อีเมลติดต่อ
- `role` (VARCHAR) — สิทธิ์การใช้งาน (`ADMIN`, `USER`, `EXECUTIVE`)
- `department_id` (VARCHAR) — รหัสฝ่าย/งานสังกัด
- `status` (VARCHAR) — สถานะบัญชี (`ACTIVE`, `PENDING`, `SUSPENDED`)
- `provider_id`, `position`, `license_no` (VARCHAR, Nullable) — ข้อมูลตำแหน่งและรหัสบุคลากร
- `approved_by`, `approved_at` — ผู้ดูแลระบบที่อนุมัติและเวลาที่อนุมัติ
- `created_at`, `updated_at` (BIGINT)

### ตารางที่ 6: `sessions` (เซสชันการเข้าสู่ระบบแบบ Server-Side)
- `token` (VARCHAR, PK) — รหัส Bearer Token แบบสุ่มด้วย `crypto.randomBytes(32)`
- `user_id` (VARCHAR, FK -> `users.id`) — รหัสเจ้าของเซสชัน
- `created_at`, `expires_at` (BIGINT) — เวลาสร้างและเวลาหมดอายุ (12 ชั่วโมง)
- `revoked_at` (BIGINT, Nullable) — เวลาที่ออกจากระบบหรือถูกระงับสิทธิ์

### ตารางที่ 7: `procurements` (ตารางหลัก: ทะเบียนคุมพัสดุ PO / HO / OTHER)
- `id` (VARCHAR, PK) — รหัสอ้างอิงภายในของรายการ
- `request_id` (VARCHAR) — เลขที่คำขอ / กำหนดขอบเขตงาน (เช่น `สพ ๐๐๓๓.๐๖/๑/๒/๑๕๙`)
- `request_date` (VARCHAR) — วันที่ขอซื้อ/ขอจ้าง (`YYYY-MM-DD`)
- `fiscal_year` (INT) — ปีงบประมาณ พ.ศ. (เช่น `2570`)
- `category` (VARCHAR) — หมวดพัสดุ
- `item_count` (INT) — จำนวนรายการพัสดุในเรื่องนั้น
- `amount` (DECIMAL(15,2), **Nullable**) — จำนวนเงิน (`NULL` = ไม่ระบุจำนวนเงิน, `0.00` = ศูนย์บาทถ้วน)
- `company` (TEXT) — ชื่อบริษัท / ร้านค้า / ผู้รับจ้าง
- `remarks` (TEXT) — รายละเอียด / หมายเหตุโครงการ
- `official_number` (VARCHAR, Nullable) — เลขที่สั่งซื้อ/สั่งจ้าง/อ้างอิง (เช่น `บท 45/2570`)
- `type` (VARCHAR) — ประเภททะเบียน (`PURCHASE`, `HIRING`, `OTHER`)
- `department_id` (VARCHAR) — รหัสฝ่าย/งานเจ้าของเรื่อง
- `created_by` (VARCHAR) — รหัสผู้บันทึกข้อมูล
- `is_deleted` (TINYINT) — สถานะถังขยะ (`0` = ปกติ, `1` = อยู่ในถังขยะ)
- `deleted_at`, `deleted_by`, `delete_reason` — ข้อมูลการย้ายเข้าถังขยะ
- `is_locked` (TINYINT) — สถานะล็อกเอกสาร (`0` = ปกติ, `1` = ล็อกแล้ว)
- `locked_at`, `locked_by`, `lock_reason` — ข้อมูลการล็อกเอกสาร
- `created_at`, `updated_at` (BIGINT)

### ตารางที่ 8: `considerations` (ข้อมูลขั้นตอนที่ 2: รายงานขอซื้อ/ขอจ้าง / ผลพิจารณา)
- `id` (VARCHAR, PK)
- `procurement_id` (VARCHAR, UNIQUE, FK -> `procurements.id`) — เชื่อมโยงแบบ 1 ต่อ 1 กับรายการหลัก
- `request_id` (VARCHAR) — เลขคำขออ้างอิง
- `consideration_number` (VARCHAR) — เลขที่รายงานขอซื้อ/ขอจ้าง (รันต่อเนื่องใน Master Sequence)
- `consideration_date` (VARCHAR) — วันที่รายงานขอซื้อ/ขอจ้าง (`YYYY-MM-DD`)
- `created_by`, `created_at`, `updated_at`

### ตารางที่ 9: `receivings` (ข้อมูลขั้นตอนที่ 3: การตรวจรับพัสดุ / ใบส่งของ)
- `id` (VARCHAR, PK)
- `procurement_id` (VARCHAR, UNIQUE, FK -> `procurements.id`) — เชื่อมโยงแบบ 1 ต่อ 1 กับรายการหลัก
- `request_id` (VARCHAR) — เลขคำขออ้างอิง
- `delivery_note_no` (VARCHAR) — เลขที่ผลพิจารณาขอซื้อ/ตรวจรับ (รันต่อเนื่องใน Master Sequence)
- `receive_date` (VARCHAR) — วันที่ตรวจรับพัสดุ (`YYYY-MM-DD`)
- `created_by`, `created_at`, `updated_at`

### ตารางที่ 10: `document_sequences` (ตัวนับลำดับเลขทะเบียนแบบ Atomic)
เก็บค่าลำดับเลขสูงสุดปัจจุบันแยกตามประเภท ปีงบประมาณ และคีย์ของหน่วยงาน เพื่อป้องกันการนำเลขที่ถูกลบไปแล้วกลับมาใช้ซ้ำ (No Sequence Reuse)
- `scope_type` (VARCHAR, Composite PK) — `MASTER_SEQ`, `OFFICIAL_PURCHASE`, `OFFICIAL_HIRING`, หรือ `OFFICIAL_OTHER`
- `fiscal_year` (INT, Composite PK) — ปีงบประมาณ พ.ศ.
- `scope_key` (VARCHAR, Composite PK) — รหัสคำนำหน้าหนังสือ หรือรหัสกลุ่มงาน
- `current_seq` (INT) — ลำดับเลขล่าสุดที่ออกไปแล้ว
- `updated_at` (BIGINT)

### ตารางที่ 11: `audit_logs` (บันทึกประวัติการใช้งานและการแก้ไขข้อมูล)
- `id` (VARCHAR, PK)
- `timestamp` (BIGINT) — เวลาที่เกิดเหตุการณ์
- `user_id`, `user_name` (VARCHAR) — ผู้กระทำรายการ
- `action` (VARCHAR) — ประเภทเหตุการณ์ (`CREATE`, `UPDATE`, `SOFT_DELETE`, `RESTORE`, `PERMANENT_DELETE`, `LOCK`, `UNLOCK`, `LOGIN`, `USER_APPROVE`, `BACKUP_CREATE`, `BACKUP_RESTORE` ฯลฯ)
- `record_id`, `request_id` (VARCHAR, Nullable) — รหัสเอกสารที่เกี่ยวข้อง
- `details` (TEXT) — คำอธิบายเหตุการณ์ภาษาไทย
- `changes` (TEXT / JSON) — รายละเอียดการเปลี่ยนแปลงรายฟิลด์ (`oldValue` -> `newValue`)

### ตารางที่ 12: `app_settings` และ `backup_history` (การตั้งค่าระบบและประวัติการสำรองข้อมูล)
- `app_settings`: เก็บค่าตั้งค่าระบบและวงเงินงบประมาณจัดสรรประจำปี (`setting_key`, `setting_value`)
- `backup_history`: เก็บประวัติไฟล์สำรองข้อมูลบนเซิร์ฟเวอร์ พร้อมค่า `checksum_sha256`, ขนาดไฟล์ (`size_bytes`), และจำนวนแถวของแต่ละตาราง (`record_counts`)

---

## 3.3 แผนภาพความสัมพันธ์ของข้อมูลหลัก (Entity Relationship Summary)

```text
[work_groups (กลุ่มงาน)] 1 ──────< * [departments (ฝ่าย/งาน)]
                                           │
                                           │ 1
                                           ▼ *
[users (ผู้ใช้งาน)] 1 ───────────< * [procurements (ทะเบียนคุมหลัก PO/HO/OTHER)]
                                           │
                     ┌─────────────────────┴─────────────────────┐
                     │ 1:1                                       │ 1:1
                     ▼                                           ▼
     [considerations (รายงานขอซื้อ/จ้าง)]            [receivings (ผลตรวจรับพัสดุ)]
```
