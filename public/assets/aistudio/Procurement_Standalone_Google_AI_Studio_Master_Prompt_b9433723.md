# MASTER DEVELOPMENT SPECIFICATION & PROMPT
## Samchuk Hospital Procurement Registry System — Standalone Rebuild

**วันที่จัดทำ:** 13 พฤศจิกายน 2026  
**Repository อ้างอิงเท่านั้น:** https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Registry-System  
**Branch อ้างอิง:** `main`  
**Commit ที่ตรวจสอบ:** `2cfb77eff2a6461b614e7524db6715c9a92f019a` (30 ตุลาคม 2026)

> **คำเตือนสำคัญ:** Procurement เป็นระบบที่ใช้งานจริงแล้ว เอกสารนี้เป็นข้อกำหนดสำหรับสร้างระบบใหม่ในสภาพแวดล้อมแยกเท่านั้น **ห้ามแก้ไข/Restart/Deploy ระบบ Production, Central API Gateway, FILESERVER, MySQL Production หรือ Repository เดิมโดยไม่ได้รับอนุมัติ** ห้ามนำข้อมูลจริงหรือรหัสผ่านจริงไปวางใน Google AI Studio

---

# ส่วนที่ A — ภาพรวมและขอบเขต

ระบบทะเบียนจัดซื้อจัดจ้างของโรงพยาบาลสามชุกใช้สำหรับบันทึก ควบคุมเลขที่เอกสาร จัดการทะเบียนจัดซื้อ/จัดจ้าง/อื่น ๆ ติดตามขั้นตอนพิจารณาและตรวจรับ แสดง Dashboard และรายงาน จัดการกลุ่มงาน/หน่วยงาน/หมวดพัสดุ บัญชีผู้ใช้ ประวัติการแก้ไข และสำรอง/กู้คืนข้อมูล

**เป้าหมายการสร้างใหม่:** ไม่ใช่การแก้ Source เดิม แต่สร้าง Repository ใหม่ใน Google AI Studio โดยใช้ความสามารถเดิมเป็นข้อกำหนด เพิ่มการทดสอบและความปลอดภัย พร้อมรองรับการย้ายข้อมูลอย่างระมัดระวังในอนาคต

## A.1 สถาปัตยกรรมใหม่

```mermaid
flowchart TB
  U[ผู้ใช้งานโรงพยาบาล] -->|HTTPS : 4201 ตัวอย่าง| S[Procurement Standalone Service]
  S --> F[React + TypeScript Frontend /Procurement/]
  S --> A[Express Backend /api/Procurement/]
  A --> D[(MySQL — procurement_standalone_test)]
  A --> L[Audit Logs]
  A --> B[Backup / Restore Services]
```

- Node.js **v26.13.1** เป็นเวอร์ชันเป้าหมาย ต้องตรวจสอบการติดตั้งและความเข้ากันได้จริงใน CI ก่อนกล่าวว่ารองรับ
- Frontend: React + TypeScript + Vite + Tailwind CSS
- Backend: Node.js + Express + TypeScript (สามารถเปลี่ยนเป็น JavaScript ตามความเหมาะสม แต่ต้องทดสอบจริง)
- ฐานข้อมูล: MySQL 8 / MariaDB เวอร์ชันที่ผ่าน compatibility tests; UTF8MB4; ใช้ `DECIMAL` เก็บจำนวนเงิน
- Production: **HTTPS listener เพียงหนึ่ง Port ต่อระบบ** เช่น `4201` กำหนดผ่าน `PORT` ใน `.env`; ไม่ต้องใช้ Gateway
- Frontend: `https://SERVER:4201/Procurement/`
- Backend: `https://SERVER:4201/api/Procurement/`
- Browser เรียก Backend ด้วย relative path (`/api/Procurement/...`) เพื่อไม่ต้อง hard-code IP/Port
- ไม่ใช้ Vite development server ใน Production
- MySQL อาจใช้ TCP 3306 ภายใน/ข้ามเซิร์ฟเวอร์ที่อนุญาตอย่างจำกัด; **ไม่ใช่ Port ที่เปิดให้ Browser**
- Windows Service สำหรับ Procurement ตัวใหม่แยกจาก Gateway และแยกจาก Sam_Att
- แยก `.env`, filesystem, logs, DB user, backup, Windows Service และ GitHub repo ตามระบบ
- ตัวเลข 4201 เป็นเพียงตัวอย่างและต้องตรวจสอบ Port ว่างก่อนใช้

## A.2 หลักการสำคัญ

1. เริ่ม Repository ใหม่ ไม่ Push ไป Repository เดิม ไม่ทับ `main` หรือโค้ด Production
2. ทำงานกับฐานข้อมูล **ทดสอบเท่านั้น** จนกว่าจะได้รับอนุมัติเรื่อง Migration/Go-live
3. ห้ามรัน `DROP DATABASE`, `TRUNCATE`, `DELETE` ไม่มีเงื่อนไข หรือ Auto Migration ที่มีความเสี่ยงกับ Production
4. UI ทุกปุ่มต้องมี Backend จริงและข้อมูลถาวรใน DB; ไม่ใช้ mock data แบบเงียบ ๆ ใน Production
5. ต้องมี Role-Based Authorization ที่ Backend ไม่ใช่เพียงซ่อนปุ่มใน Frontend
6. ต้องมี Backup และ **ทดสอบกู้คืน** ไม่ใช่แค่สร้างไฟล์
7. ต้องรักษากฎการออกเลขทะเบียน/เลขเอกสารและป้องกันการซ้ำเมื่อมีคนใช้งานพร้อมกัน
8. ขั้นตอนย้าย Production ต้องมี approved maintenance window, read-only cutover validation และ rollback ที่ทดสอบแล้ว

---

# ส่วนที่ B — ความสามารถของระบบเดิมจาก Repository ที่ตรวจสอบ

**หมายเหตุ:** รายการต่อไปนี้เป็นความสามารถที่พบใน Frontend/Backend หรือระบุในเอกสารเดิม ไม่ใช่การรับรองว่า Production ทุกฟังก์ชันผ่าน End-to-End แล้ว โดยแยกสิ่งที่ต้องยืนยันกับผู้ใช้งานจริงไว้ท้ายเอกสาร

## B.1 เมนูหลักที่พบจริงใน `src/components/Sidebar.tsx`

1. Dashboard ภาพรวม (`dashboard`)
2. Dashboard ผู้บริหาร (`executive`) — ADMIN/EXECUTIVE
3. ทะเบียนคุมจัดซื้อ (PO) (`purchase`)
4. ทะเบียนคุมจัดจ้าง (HO) (`hiring`)
5. ทะเบียนคุมอื่น ๆ (`other`)
6. รอยืนยันการสมัคร (`pending_users`) — ADMIN
7. จัดการผู้ใช้งาน (`users`) — ADMIN
8. ถังขยะกู้คืนข้อมูล (`recycle_bin`) — ADMIN
9. ประวัติการใช้งาน (`audit_logs`) — ADMIN
10. ตั้งค่าระบบ & สำรอง (`settings`) — ADMIN

**หน้าหรือส่วนประกอบที่เกี่ยวข้อง:** Login/Register, ล็อกหน้าจอ, ประวัติรายการ, ฟอร์มพิจารณา (`ConsiderationPage.tsx`), ฟอร์มตรวจรับ (`ReceivingPage.tsx`) ซึ่งมีไฟล์ Components/Pages แต่บางส่วนไม่ได้เป็นเมนูระดับบนสุด

### B.2 Login / Register / Session

**ระบบเดิม:** หน้า Login มี username/password, เปลี่ยนรหัสผ่านที่แสดง/ซ่อน, CAPTCHA ใน UI, สมัครบัญชี, ช่วยเหลือ, Session token, ล็อกหน้าจอ และการเข้าใช้งานตาม Role; ชนิดผู้ใช้ใน TypeScript คือ `ADMIN`, `USER`, `EXECUTIVE`; สถานะ `PENDING`, `ACTIVE`, `SUSPENDED`.

**ระบบใหม่ต้องทำ:** Login, Logout, Session expiry, Idle lock, รหัสผ่าน hash (Argon2id หรือ bcrypt), rate limiting, CAPTCHA ต้องตรวจสอบบน Server หากนำมาใช้จริง, สมัคร/รออนุมัติ, reset password โดย ADMIN อย่างปลอดภัย; ไม่ส่ง password hashes ออก API; ไม่ใช้ demo account หรือรหัสผ่านเริ่มต้นแบบคงที่ใน Production; ทุก sensitive action ต้องมี Audit.

### B.3 Dashboard ภาพรวม

**ระบบเดิม:** ข้อมูลสรุปการจัดซื้อและจัดจ้าง จำนวนรายการ มูลค่ารวม และสถานะเอกสาร รายการที่ยังรอพิจารณา/รอตรวจรับ ค้นหาและกรองข้อมูลตามขอบเขตที่ผู้ใช้มีสิทธิ์.

**ระบบใหม่ต้องมี:** KPI แยก Purchase/Hiring/Other, จำนวนรายการตามสถานะ, ยอดมูลค่า, ค้างพิจารณา, ค้างตรวจรับ, ล่าสุด, ตัวกรองปีงบประมาณ/กลุ่มงาน/ฝ่าย/ประเภท/ช่วงวัน/สถานะ; คลิก KPI แล้วเปิดรายการที่ตรงเงื่อนไข; ไม่รวมรายการ Soft Delete; แสดงสูตรคำนวณ/ความหมาย KPI ชัดเจน.

### B.4 Dashboard ผู้บริหาร

**ระบบเดิม:** `ExecutiveDashboard.tsx` มีเลือกปีงบประมาณ/ไตรมาส, กราฟรายเดือน, Top 5 หมวดที่ใช้งบ, ตารางผล Q1–Q4, รายการค้าง, รายการมูลค่าสูง และพิมพ์รายงาน. คู่มืออ้างถึงงบประมาณรวม, เงินตรวจรับ/เบิกจ่าย, มูลค่าผูกพัน และงานมูลค่า >=500,000 บาท.

**ระบบใหม่ต้องมี:** ตัวกรองปีงบฯ (1 ตุลาคม–30 กันยายน) กับไตรมาสราชการ, กราฟรายเดือน, เปรียบเทียบประเภทและหน่วยงาน, Top categories, รายการค้างและ High Value, พิมพ์ A4/PDF, ตรวจสอบตัวเลขจาก SQL จริง, แยกความหมาย `มูลค่าตรวจรับ` กับ `เบิกจ่ายจริง`: **หากไม่มีข้อมูลการจ่ายเงินห้ามอ้างว่าเป็นยอดเบิกจ่าย**; งบประมาณจัดสรรต้องมีแหล่งข้อมูลจริงก่อนแสดงเป็น KPI.

### B.5 ทะเบียนคุมจัดซื้อ (PO)

**ระบบเดิม:** ฟอร์มและตาราง `ProcurementTable.tsx` รองรับข้อมูลเลขที่คำขอ (`requestId`), วันที่คำขอ, หมวด, จำนวนรายการ, จำนวนเงิน, บริษัท/ผู้ขาย, หมายเหตุ, เลขที่ทางการ (`officialNumber`), ฝ่าย/กลุ่มงาน, ผู้บันทึก, วันสร้าง, เลข/วันที่พิจารณา, เลข/วันที่ตรวจรับ; ค้นหา, กรองปีงบ/หน่วยงาน/ผู้ขาย/สถานะ, แบ่งหน้า, เลือกคอลัมน์, จัดเรียง, พิมพ์, ดูประวัติ, lock/unlock และ edit/delete ตามสิทธิ์. **ข้อมูล amount บางกรณีอาจไม่ต้องระบุ** ซึ่งต้องรักษาความต้องการนี้ให้สอดคล้องกับการใช้งานจริง.

**ระบบใหม่ต้องทำ:** CRUD จริง, validation ตามประเภทและงานจริง, ไม่บังคับจำนวนเงินในทะเบียนที่อนุญาตให้ว่าง, มี `amount NULL` แตกต่างจาก `amount=0`, เลขทะเบียนอัตโนมัติไม่ซ้ำ, เลขที่คำขอและเลขทางการเป็นคนละฟิลด์, preview ก่อน Save ที่มีผลต่อเลข, ข้อมูลเชื่อมถึงพิจารณาและตรวจรับ, ค้นหา/เรียง/กรอง/แบ่งหน้าฝั่ง Server, ตรวจสอบผู้มีสิทธิ์แก้ไขจาก DB, Audit field-level changes, soft delete และ lock.

### B.6 ทะเบียนคุมจัดจ้าง (HO)

คล้าย PO แต่ `type=HIRING` และ Label เป็นข้อมูลจัดจ้าง เช่น เลขสั่งจ้าง/ผู้รับจ้าง โดยต้องรักษา Logic ออกเลข แสดงเลขและวันที่พิจารณา/ตรวจรับ การกรอง และการพิมพ์อย่างสอดคล้องกัน ทั้งนี้ **ห้ามนำเงื่อนไขเงินของ PO ไปบังคับ HO อัตโนมัติ** ต้องกำหนด validation ต่อชนิดเอกสาร.

### B.7 ทะเบียนคุมอื่น ๆ

ใช้ `type=OTHER` รองรับเลขทะเบียนงานที่ไม่อยู่ใน PO/HO ค้นหา บันทึก แก้ไข ล็อก ประวัติ และพิมพ์; ฟอร์มต้องปรับ Label/Required Fields ได้เหมาะกับลักษณะทะเบียน โดยไม่ทำให้ข้อมูลเดิมหาย.

### B.8 การพิจารณา (`Consideration`)

**ระบบเดิม:** `considerations` มี `consideration_number`, `consideration_date`, `request_id`, `procurement_id`; Backend มี API upsert; ฟอร์มเชื่อมกับทะเบียนหลัก.

**ระบบใหม่:** เชื่อมรายการด้วย `procurement_id` เป็นหลัก, ตรวจเลขคำขอ/วัน/หน่วยงานเมื่อ import จากข้อมูลเก่า, รองรับเพิ่ม/แก้วันที่/เลขที่พิจารณาและ auto sequence ตามกฎ, ห้ามโยงผิดเมื่อ `request_id` ซ้ำต่างปี/หน่วยงาน.

### B.9 การตรวจรับ (`Receiving`)

**ระบบเดิม:** `receivings` มี `delivery_note_no`, `receive_date`, `request_id`, `procurement_id`; Backend upsert และจับคู่ทะเบียนด้วยเงื่อนไขเวลา/เลขคำขอ.

**ระบบใหม่:** บันทึกเลขและวันตรวจรับ เชื่อมกับทะเบียนหลักแบบแม่นยำ, ป้องกันสร้างซ้ำจากกดปุ่มรัว, audit การแก้ไข, ตรวจเงื่อนไขวันที่ตามนโยบายงานพัสดุ; **อย่าคิดว่ามีการเบิกจ่ายจริงเพียงเพราะมีวันตรวจรับ**.

### B.10 รอยืนยันการสมัคร

แสดงบัญชี `PENDING`, ตรวจข้อมูลผู้สมัคร, อนุมัติ/ปฏิเสธตามขั้นตอน, ค้นหาและติดตามผู้อนุมัติ พร้อมข้อความสถานะให้เจ้าหน้าที่ทราบ; ใช้ Backend Authorization สำหรับ ADMIN.

### B.11 จัดการผู้ใช้งาน

รายชื่อผู้ใช้, สังกัด, Username, อีเมล, บทบาท ADMIN/USER/EXECUTIVE, สถานะ Pending/Active/Suspended, เพิ่ม/แก้ไข/ระงับ/เปิดใช้, Reset credentials, ป้องกันลบหรือถอดสิทธิ์ ADMIN คนสุดท้าย, Audit การเปลี่ยนสิทธิ์. โค้ดเดิมมีฟิลด์ `providerId`, `cid`, `position`, `licenseNo`; หากใช้จริงต้องมีเหตุผลการเก็บ ใช้ข้อมูลเท่าที่จำเป็นและปกป้องข้อมูลส่วนบุคคล.

### B.12 ถังขยะกู้คืนข้อมูล

ค้นหารายการที่ soft-deleted, เห็นผู้ลบ/วันลบ/เหตุผล, Restore, Permanent Delete เฉพาะผู้มีสิทธิ์และต้องยืนยันหลายชั้น; ค่าเริ่มต้นสำหรับระบบใหม่ควร **ไม่อนุญาตลบถาวรข้อมูลทะเบียนที่มีประวัติทางราชการ** จนมีนโยบายที่ชัดเจน.

### B.13 ประวัติการใช้งาน / ประวัติรายการ

`audit_logs` สำหรับ login, create, update, delete, restore, lock/unlock, security alerts; `RecordHistoryModal` ใช้แสดงการเปลี่ยนแปลงรายการ; ระบุผู้กระทำ เวลา ค่าเดิม/ใหม่ เหตุผลและ request ID; Audit ต้อง append-only, ห้ามแก้ไขผ่าน UI โดยทั่วไป, ค้นหาตามรายการ/ผู้ใช้/วัน/การกระทำ.

### B.14 ตั้งค่าระบบ

จัดการ **กลุ่มงาน `work_groups`**, **ฝ่าย/งาน `departments`**, **หมวดพัสดุ `procurement_categories`**, Prefix กลุ่มงาน, Prefix เอกสารของฝ่าย, สถานะ Active/Inactive, ความสัมพันธ์กลุ่มงาน→ฝ่าย→หมวด; ห้ามลบ Master Data ที่ยังถูกอ้างอิง โดยใช้ปิดใช้งานแทน.

### B.15 สำรองและกู้คืน

**ระบบเดิม:** หน้า Settings มี Export JSON, SQL export และ Import JSON Restore; โค้ดที่พบแสดงการสร้าง SQL INSERT ด้วย Client. **ระบบใหม่ต้องไม่ถือว่าไฟล์ Export ของ Frontend เป็น Full MySQL Backup ที่กู้คืนได้ครบถ้วน**. ให้ทำ Server-side encrypted/compressed backup ที่ตรวจ schema/version, checksum, retention, สิทธิ์ และทดสอบ restore บน DB ทดสอบ; รองรับ import/export ที่แยกชัดระหว่าง Business Data Export กับ Disaster Recovery Backup.

### B.16 ค้นหา, พิมพ์, ตัวเลขไทย และปีงบประมาณ

ระบบเดิมรองรับค้นหาหลายฟิลด์, ไฮไลต์, แบ่งหน้า, เลือกคอลัมน์, ข้อมูลตัวเลขไทย, แปลงจำนวนเงินเป็นตัวอักษร, พิมพ์เอกสาร/รายงาน และคิดปีงบประมาณจากวันที่เริ่ม 1 ต.ค. ระบบใหม่ต้องทดสอบภาษาไทย ปี พ.ศ./ค.ศ. ปีงบ และเรียงเลขทะเบียนในรูปเลขไทยอย่างถูกต้อง ไม่เรียงตาม String อย่างเดียว.

---

# ส่วนที่ C — ฐานข้อมูลและความสัมพันธ์

## C.1 ตาราง 8 ตารางที่พบใน `database.sql` ของ Repository

| ตาราง | หน้าที่ | ข้อมูลสำคัญ |
|---|---|---|
| `work_groups` | กลุ่มงาน | id, name, prefix, is_active |
| `departments` | ฝ่าย/งาน | id, name, prefix, request_prefix, work_group_id, is_active |
| `procurement_categories` | หมวดพัสดุ | id, name, department_id, is_active |
| `users` | ผู้ใช้งาน | id, username, password, name, email, role, department_id, status |
| `procurements` | ทะเบียนหลัก PO/HO/OTHER | request_id, request_date, category, item_count, amount, company, official_number, type, department_id, created_by, flags lock/delete |
| `receivings` | การตรวจรับ | procurement_id, request_id, delivery_note_no, receive_date |
| `considerations` | ผลพิจารณา | procurement_id, request_id, consideration_number, consideration_date |
| `audit_logs` | ประวัติการกระทำ | timestamp, user_id, action, record_id, details, changes |

> หมายเหตุแก้ความเข้าใจ: `database.sql` มี **8 ตาราง** ตามรายการข้างต้น คู่มือ `SYSTEM_MANUAL.md` รุ่นเก่ากล่าวถึง 6 ตาราง ซึ่งไม่ตรงกับ SQL ล่าสุด ต้องยึด schema ที่ตรวจสอบจริงและยืนยันจาก DB ที่จะย้ายอีกครั้ง

## C.2 Data Model ใหม่ที่แนะนำ

ใช้ 8 ตารางเดิมเป็นต้นแบบ แล้วเพิ่ม **เฉพาะตารางที่จำเป็นจริง**:

- `document_sequences` ใช้เก็บเลขรันตาม scope `doc_type + fiscal_year + department/group/prefix`, UNIQUE constraint และ atomic transaction
- `procurement_history` เก็บประวัติการเปลี่ยนแปลงเฉพาะรายการแบบ structured (ถ้าจำเป็นเพิ่มเติมจาก `audit_logs`)
- `app_settings` สำหรับ config ธุรกิจที่ไม่ใช่รหัสลับ
- `backup_history` เก็บสถานะ Backup/Restore, checksum, actor
- `schema_migrations` เวอร์ชัน DB Migration
- `sessions`/`revoked_tokens` หรือ session store ที่รองรับ logout/invalidation หากเลือก token-based auth

**กฎฐานข้อมูล:** `procurements.id` เป็น Primary Key; `considerations.procurement_id` และ `receivings.procurement_id` เป็น FK; จำนวนเงิน `DECIMAL(15,2) NULL`; ปีงบคำนวณจาก `request_date`; DB-level unique สำหรับเลขเอกสารตามขอบเขตจริง; indexes สำหรับวันที่/ประเภท/ฝ่าย/สถานะ; timestamps timezone-aware; ใช้ parameterized SQL; migration ต้อง reversible เมื่อทำได้และไม่ลบข้อมูลอัตโนมัติ.

```mermaid
 erDiagram
  work_groups ||--o{ departments : contains
  departments ||--o{ procurement_categories : offers
  departments ||--o{ users : has
  departments ||--o{ procurements : owns
  users ||--o{ procurements : creates
  procurements ||--o{ considerations : considered_by
  procurements ||--o{ receivings : received_by
  procurements ||--o{ audit_logs : audited_by
  document_sequences ||--o{ procurements : assigns_numbers
```

## C.3 ข้อห้ามข้อมูลเดิม

**ไฟล์ `database.sql` ของ Repo เดิมมี `DROP DATABASE IF EXISTS procurement_db;` จริง**: ห้ามเรียกใช้ไฟล์นี้กับ Production หรือใช้เป็น Migration สำหรับระบบใหม่. ให้ AI Studio สร้าง `schema-init.sql` ที่สร้างฐานข้อมูลใหม่เฉพาะเครื่องทดสอบ (no-drop), และ `migrations/*.sql` แบบ non-destructive; ใน Production ต้องให้ DBA ตรวจ review และอนุมัติก่อนทุกครั้ง.

**การย้ายข้อมูลจริงต้องทำแยกโครงการ**: อ่าน schema จริง, export สำเนาที่ได้รับอนุมัติ, scrub ข้อมูลส่วนบุคคลสำหรับ test, mapping รหัสเก่า→ใหม่, ตรวจจำนวนแถว, checksum/field comparisons, test report parity, freeze/write-cutover plan, rollback และผู้ใช้งานยืนยันผล. ห้ามให้ AI Studio เชื่อม Production DB.

---

# ส่วนที่ D — กฎธุรกิจที่ห้ามทำหาย

## D.1 การออกเลขเอกสาร

1. ต้องแยกเลขคำขอ `request_id`, เลขทะเบียน/เลขสั่งซื้อ-จ้าง `official_number`, เลขพิจารณา `consideration_number`, เลขตรวจรับ `delivery_note_no`
2. มี Prefix ระดับกลุ่มงาน/ฝ่าย ตาม config ที่กำหนด
3. พิจารณาปีงบฯ และประเภทเอกสารเป็นองค์ประกอบของ Sequence ตามกฎที่ผู้ใช้งานยืนยัน; ห้ามเดาสูตรจากตัวอย่างอย่างเดียว
4. ห้ามใช้วิธี `SELECT MAX(number)+1` โดยไม่มี Transaction/Lock/Unique Constraint เพราะเลขชนกันได้
5. รองรับเลขไทยที่แสดงผลกับตัวเลขที่เก็บสำหรับ sorting โดยไม่ทำลายรูปแบบเอกสาร
6. เมื่อเลขออกไปแล้ว การลบ/ยกเลิก/เปลี่ยนปีห้ามนำเลขกลับมาใช้ซ้ำโดยพลการ
7. ต้องมี Test ยิงพร้อมกันอย่างน้อย 100 คำขอเพื่อยืนยันไม่ซ้ำ

## D.2 สถานะรายการ

กำหนด State Model ที่อ่านได้จากข้อมูลจริง เช่น `DRAFT`, `PENDING_CONSIDERATION`, `PENDING_RECEIVING`, `RECEIVED`, `CANCELLED`, โดย mapping สถานะเก่า (ที่ UI เดิมอนุมานจากเลขพิจารณา/ตรวจรับ) อย่างชัดเจน; ห้ามแปลงข้อมูลเดิมแล้วเปลี่ยนความหมายเงียบ ๆ; รายการล็อกต้องปฏิเสธการแก้ไขใน Backend; การลบเป็น soft delete ตามสิทธิ์.

## D.3 จำนวนเงิน

- ไม่บังคับกรอกจำนวนเงินทุกทะเบียนโดยไม่มีเหตุผล; รองรับ `NULL` อย่างมีความหมาย
- `0`, `NULL`, และจำนวนเงินมากกว่า 0 ต้องไม่ถูกสรุปรวมว่าเหมือนกัน
- ในรายงาน ให้แยกจำนวนรายการที่ไม่ระบุมูลค่ากับมูลค่ารวมที่ทราบ
- ห้ามใช้ Float สำหรับเงิน; ต้องทดสอบการปัดเศษ
- งบจัดสรร/ผูกพัน/ตรวจรับ/เบิกจ่ายต้องมาจากฟิลด์หรือแหล่งข้อมูลที่ตรงความหมายจริง

## D.4 การแก้ไขและ Audit

- ADMIN จัดการสิทธิ์/ตั้งค่า; USER แก้เฉพาะรายการที่ได้รับอนุญาต; EXECUTIVE อ่าน Dashboard/รายงานเท่านั้นเป็นค่าเริ่มต้น
- กฎการมองเห็นข้ามฝ่าย/กลุ่มงานต้องกำหนดชัดเจนและ enforce Backend ทุก query
- History ต้องเก็บ changed fields (old/new), timestamp, actor, reason; ล็อก/ปลดล็อกต้องมีเหตุผล
- ไม่ทำ physical delete เป็นค่าเริ่มต้นของรายการราชการ

---

# ส่วนที่ E — API Contract ตัวอย่างสำหรับระบบใหม่

กำหนด Prefix `/api/Procurement` และ REST semantics; ทุก endpoint ที่เกี่ยวข้องกับข้อมูลจริงต้องผ่าน Authentication และ Authorization; **ห้ามใช้ `optionalAuthenticate` แบบเดิมสำหรับการเขียน/อ่านข้อมูลบุคคลหรือทะเบียน**

| Method | Endpoint | งาน |
|---|---|---|
| POST | `/auth/login` | เข้าสู่ระบบ |
| POST | `/auth/logout` | ออกจากระบบ/ยกเลิก Session |
| GET | `/auth/me` | Profile ผู้ใช้งาน |
| POST | `/auth/register` | สมัครบัญชี (ถ้าเปิดใช้งาน) |
| GET | `/dashboard/summary` | Dashboard ทั่วไป |
| GET | `/dashboard/executive` | KPI ผู้บริหาร |
| GET | `/procurements` | รายการ/ตัวกรอง/แบ่งหน้า |
| POST | `/procurements` | สร้างรายการ + ออกเลขธุรกรรม |
| GET | `/procurements/:id` | รายละเอียดรายการ |
| PATCH | `/procurements/:id` | แก้ไขตามสิทธิ์ |
| POST | `/procurements/:id/lock` | ล็อก/ปลดล็อกตามสิทธิ์ |
| DELETE | `/procurements/:id` | Soft delete |
| POST | `/procurements/:id/restore` | Restore |
| GET | `/procurements/:id/history` | ประวัติรายการ |
| PUT | `/procurements/:id/consideration` | เพิ่ม/แก้ผลพิจารณา |
| PUT | `/procurements/:id/receiving` | เพิ่ม/แก้ตรวจรับ |
| GET | `/work-groups` | กลุ่มงาน |
| GET | `/departments` | ฝ่าย/งาน |
| GET | `/categories` | หมวดพัสดุ |
| GET | `/users` | ผู้ใช้งาน (ADMIN) |
| PATCH | `/users/:id` | ปรับสิทธิ์/สถานะ (ADMIN) |
| GET | `/registrations/pending` | รออนุมัติ (ADMIN) |
| POST | `/registrations/:id/approve` | อนุมัติ (ADMIN) |
| GET | `/audit-logs` | ประวัติการใช้งาน (ADMIN) |
| POST | `/backups` | สร้าง Backup (ADMIN) |
| GET | `/backups` | รายการ Backup (ADMIN) |
| POST | `/backups/:id/restore-preview` | ตรวจสอบก่อน Restore (ADMIN) |
| POST | `/backups/:id/restore` | Restore ที่อนุมัติ (ADMIN) |
| GET | `/health/live` | Process liveness (no secrets) |
| GET | `/health/ready` | Readiness; จำกัดการเข้าถึงถ้าข้อมูลละเอียด |

**API นี้เป็นสัญญาออกแบบใหม่ ไม่ใช่การอ้างว่า Endpoint ทุกตัวมีใน Repo เดิม**. ต้องมี OpenAPI schema, request/response examples, error codes, pagination, validation, rate limits, logging, และ tests.

---

# ส่วนที่ F — UI/UX / การออกแบบใหม่

- เน้นภาษาไทย ตัวอักษร Sarabun ที่อ่านชัดเจน รองรับ Desktop, Tablet, Mobile
- Sidebar ตามเมนูเดิม, Topbar พร้อมปีงบประมาณและข้อมูลผู้ใช้
- ตารางทะเบียน: sticky header, ค้นหา, filters, sort, pagination, เลือกคอลัมน์, รวมยอดแบบถูกต้อง, พิมพ์ A4
- Modal ใหม่/แก้ไข: มีการตรวจค่าก่อนบันทึกและแจ้งข้อผิดพลาดเป็นภาษาไทย
- รายการล็อกแสดงไอคอนและเหตุผลที่แก้ไขไม่ได้
- มี Loading/Empty/Error/Permission Denied states และการกลับมาเชื่อมต่อ DB โดยไม่สร้างข้อมูลจำลองแทน
- Export CSV/XLSX/PDF เป็นข้อเสนอเพิ่มใหม่; ต้องสร้างงานจริงและทดสอบภาษาไทยเมื่อเลือกทำ
- ผู้บริหารสามารถดูข้อมูลข้ามหน่วยงานตามสิทธิ์โดยไม่เห็นเมนูแก้ไข

---

# ส่วนที่ G — การติดตั้ง Standalone บน Windows

## G.1 Runtime

```
Node.js: 26.13.1 (target)
PORT=4201
HOST=0.0.0.0
FRONTEND_BASE_PATH=/Procurement/
API_BASE_PATH=/api/Procurement/
NODE_ENV=production
PROCUREMENT_DB_HOST=127.0.0.1
PROCUREMENT_DB_PORT=3306
PROCUREMENT_DB_NAME=procurement_standalone_test
PROCUREMENT_DB_USER=<dedicated-least-privilege-account>
PROCUREMENT_DB_PASSWORD=<secret-not-committed>
HTTPS_CERT_PATH=<valid-certificate-file>
HTTPS_KEY_PATH=<private-key-file>
SESSION_SECRET=<strong-random-secret>
```

- TLS certificate ต้องตรงชื่อหรือ IP ที่เข้าใช้งาน และได้รับความเชื่อถือจากเครื่องลูกข่าย
- ห้ามเก็บ Secret ใน GitHub, Frontend bundle, AI Studio Prompt หรือ Log
- Process manager/Windows Service ตั้ง restart policy, log rotation, health checks
- Backup code, DB, config (ไม่เผย secrets), restore runbook; บันทึก deploy SHA และ version
- ติดตั้งครั้งแรกบน Test VM เท่านั้น; Production เปลี่ยนภายหลังด้วย Change Approval
- ปิด Public Internet access, คุม Firewall เฉพาะ subnet โรงพยาบาล
- ใช้ Port เดียวสำหรับ Web/API; DB network connection แยกได้แต่ต้องจำกัดผู้เข้าถึง

## G.2 GitHub / CI

- Repository ใหม่โดยเฉพาะ, `main` protected, feature branches/PRs
- `.nvmrc`: `26.13.1`, `package.json engines.node=26.13.1` (เลือก strict หาก package รองรับ)
- `npm ci`, typecheck, lint, tests, build, DB migration dry-run
- GitHub Actions Windows runner + Node 26.13.1 (ตรวจว่ามี runtime ให้ติดตั้งได้จริง)
- Unit tests: fiscal year, Thai digits, amount null, sequence rules, RBAC
- Integration tests: auth/roles, CRUD, concurrency sequence, linked documents, audit, backup/restore
- E2E tests: ทุกเมนู, login, lock, approval, filtering, report printing smoke
- Security tests: no insecure fallback, no unauthenticated access, SQLi/XSS/CSRF protections, token invalidation
- หาก CI ไม่ผ่าน ห้ามรายงาน PASS หรือข้าม Tests

---

# ส่วนที่ H — แผนพัฒนาเป็น Phase

| Phase | ผลงานที่ต้องเสร็จ | Acceptance |
|---|---|---|
| 0 — Foundation | Repo ใหม่, Single-Port HTTPS, Build, DB migrations, CI | เข้าหน้า `/Procurement/` และ `/api/Procurement/health/live` ได้บน test VM |
| 1 — Identity | Login/Register, Admin approval, RBAC | ทดสอบผู้ใช้ 3 role และปฏิเสธ endpoint ที่ไม่มีสิทธิ์ |
| 2 — Master Data | กลุ่มงาน/ฝ่าย/หมวด, prefix config | CRUD จริงและห้ามลบข้อมูลที่มี reference |
| 3 — Core Registry | PO/HO/OTHER, list/search/filter/edit/lock/delete | เลขไม่ซ้ำ แม้มี concurrency; NULL amount ผ่าน |
| 4 — Documents | พิจารณาและตรวจรับ; linked data | ไม่มีเอกสารโยงผิดเมื่อ request_id ซ้ำ |
| 5 — Dashboards | General/Executive, ปีงบ, ไตรมาส, Print | ค่า KPI ตรง SQL และนิยามการเงิน |
| 6 — Governance | Users, pending, recycle, audit, backups | ทดสอบ RBAC, restore, audit integrity |
| 7 — Operations | Windows Service, monitoring, backup, rollback, CI E2E | Test VM deploy/rollback ผ่าน; Production ไม่ถูกแตะ |
| 8 — Migration planning | mapping/extraction/read-only validation | แผนย้ายข้อมูล, ข้อมูลทดสอบและ reconciliation ผ่าน; รออนุมัติ Go-live |

**แต่ละ Phase ต้อง:** สร้างไฟล์จริง, ระบุ Commit/PR, ทดสอบจริง, ส่งรายงาน PASS/FAIL พร้อมหลักฐาน, แจ้งส่วนที่ยังรอผู้ใช้งานยืนยัน; ห้ามอ้างว่า Preview UI คือระบบสมบูรณ์

---

# ส่วนที่ I — ประเด็นจาก Repository เดิมที่ห้ามลอกมาทั้งดุ้น

1. `database.sql` มี `DROP DATABASE IF EXISTS procurement_db` — เสี่ยงลบข้อมูลทั้งหมด **ห้ามใช้กับระบบจริง**
2. Backend route การสร้าง/แก้ไข/ลบบางตัวใช้ `optionalAuthenticate` — ต้องเปลี่ยนเป็น **mandatory authentication + server RBAC**
3. มี JWT secret fallback ที่เป็น string ใน Source — ต้อง fail closed ถ้า Secret ยังไม่กำหนด
4. มี demo credentials และ mock generator ใน source — ห้ามอยู่ใน Production หรือสร้างบัญชีด้วยรหัสผ่านง่าย ๆ
5. Frontend `src/services/store.tsx` fallback ไป Gateway port 3002 — ต้องเปลี่ยนเป็น Relative URL
6. โครงสร้างซ้ำ `Backend/`, `Frontend/`, `server/`, `src/` — Repo ใหม่ให้เหลือเพียง source of truth ชุดเดียว
7. README, SYSTEM_MANUAL และ Schema ไม่ตรงกันเรื่อง DB, roles, versions — ต้องให้ DB Migration และ Source ปัจจุบันเป็นแหล่งความจริงและ update docs ต่อเนื่อง
8. มีฟังก์ชัน Export/Restore แบบ Client-side — ต้องทดสอบความครบถ้วน แยกจาก Backup ฝั่ง Server จริง
9. ข้อมูล `amount` ไม่ควรถูกบังคับโดยไม่สัมพันธ์กับกรณีใช้งาน
10. การกำหนดปีงบฯ และเลขที่เอกสารต้องตรวจเคสวันที่ 30 ก.ย./1 ต.ค. และเลขไทย
11. Hard-code IP, port, prefix, credentials และ demo data ไม่ควรมีใน source ที่ใช้ Production
12. ต้องตรวจสถานะ Production จริงก่อนวางแผนย้าย เพราะ Repository ไม่จำเป็นต้องเท่ากับไฟล์ที่รันอยู่บน Server

---

# ส่วนที่ J — ข้อมูลที่ต้องยืนยันก่อน Go-live (ไม่ใช่เหตุให้หยุดสร้างโครงการทดสอบ)

- กฎเลขทะเบียนแต่ละประเภท/ฝ่าย/ปีงบ รวมรูปแบบเลขไทยและข้อยกเว้น
- เงื่อนไขทะเบียนที่ไม่ต้องกรอกจำนวนเงิน และเงื่อนไขที่ต้องกรอก
- Permission Matrix แท้จริงสำหรับ ADMIN/USER/EXECUTIVE แยกการดู/เพิ่ม/แก้/ลบ/อนุมัติ
- จำนวนการพิจารณาและการตรวจรับต่อหนึ่งรายการ (หนึ่งต่อหนึ่งหรือหนึ่งต่อหลาย)
- Definition ของยอดงบประมาณจัดสรร ยอดผูกพัน ยอดตรวจรับ และยอดเบิกจ่าย
- ระเบียนข้อมูลจริงขนาดใหญ่, ความสัมพันธ์, การซ้ำของ `request_id`, เวอร์ชัน DB Production
- รายงาน/แบบพิมพ์ที่ต้องตรงกับงานราชการจริง
- กฎการเก็บข้อมูลและผู้มีสิทธิ์ลบถาวร/อนุมัติ Restore
- Certificate, DNS, Firewall, VM, Backup และ Windows Service requirements
- ความต่างระหว่าง GitHub `main` กับสิ่งที่ Deploy อยู่ใน Procurement Production

---

# ส่วนที่ K — คำสั่งหลักสำหรับวางใน Google AI Studio

> คัดลอกข้อความในส่วนนี้ไปพร้อมแนบไฟล์เอกสารทั้งฉบับ

```text
คุณเป็นทีมวิศวกร Full-stack, Database, QA, Security และ Windows Deployment ของโรงพยาบาลสามชุก

ให้สร้างโครงการใหม่ชื่อ Samchuk Hospital Procurement Registry System — Standalone จากข้อกำหนดในไฟล์นี้ทั้งหมด โดยใช้ Repository เดิมเป็น Reference ทางธุรกิจเท่านั้น ไม่แก้ไข Repository เดิมและไม่แตะระบบ Production/Gateway/Procurement ที่รันอยู่จริง

ข้อกำหนดที่ห้ามละเมิด:
1) Node.js v26.13.1 ตามเป้าหมาย และทดสอบ compatibility จริง
2) Frontend React + TypeScript + Vite; Backend Express; MySQL จริง
3) Standalone HTTPS Single-Port เช่น 4201; Frontend /Procurement/ และ API /api/Procurement/ บน Port เดียว; ไม่ใช้ Central API Gateway
4) Environment variables สำหรับ port, certificates, database, secrets; ห้าม hard-code IP, password, API URLs
5) Production ไม่มี Mock Data, Demo Login หรือ Fake API; ถ้า DB ไม่พร้อมให้ fail closed
6) เก็บเมนูและฟังก์ชันของระบบเดิมทั้งหมดตาม Part B ครบถ้วน พร้อม API และตารางฐานข้อมูลที่ทำงานจริง
7) ไม่บังคับจำนวนเงินในทะเบียนที่กฎธุรกิจอนุญาตให้เว้นว่าง; เก็บ NULL แยกจากศูนย์
8) เลขทะเบียน/เลขพิจารณา/เลขตรวจรับต้องถูกต้อง ไม่ซ้ำ และรองรับ concurrent users
9) Authentication + Authorization ที่ Backend ทุก endpoint, no optional auth for private data; Audit logs, soft delete, record locking
10) Migration แบบ No Data Loss, ไม่มี DROP/TRUNCATE ในชุดติดตั้งหรืออัปเกรด; Backup และ Restore ต้องทดสอบจริง
11) พัฒนาใน Repository ใหม่ มี CI Windows, Unit/Integration/Security/E2E tests และ Windows Service installer
12) ห้าม Deploy, Restart หรือเขียนข้อมูลบน FILESERVER/Procurement Production/Gateway เดิมโดยเด็ดขาดหากไม่ได้รับอนุมัติ

เริ่ม Phase 0 ด้วยโครงสร้าง Repository เดียวที่ไม่มีไฟล์/โฟลเดอร์ซ้ำ; สร้าง package.json, .nvmrc, .env.example (placeholder only), schema migrations, backend HTTPS listener, frontend build/static hosting, health check, test scaffolding, CI และ README ที่ตรงความจริง

หลัง Phase 0 ให้ดำเนิน Phase 1–8 ตามเอกสาร โดยต้องยืนยันการทำงานจริงของแต่ละ Phase; ทุกครั้งรายงานไฟล์ที่สร้าง, commands ที่รัน, PASS/FAIL ตามหลักฐาน, สิ่งที่ยังไม่เสร็จ, และเหตุผลทางเทคนิค ห้ามอ้างว่าโค้ดทำงานแล้วถ้ายังไม่ทดสอบ

สำหรับข้อกำหนดธุรกิจที่ยังไม่ชัด ให้สร้างโครงสร้างรองรับการกำหนดค่าภายหลัง ใช้ค่าเริ่มต้นที่ไม่เสี่ยง พร้อมแสดงรายการ pending decisions ชัดเจน ไม่สร้างข้อมูลเท็จหรืออ้างว่าผ่าน Live Acceptance แล้ว
```

---

# ส่วนที่ L — แหล่งอ้างอิง Repo ที่ใช้จัดทำเอกสาร

- `README.md` — architecture, security, configuration, deployment instructions (บางข้อความล้าสมัย)
- `SYSTEM_MANUAL.md` — workflow และคู่มือเมนูแบบเก่า
- `src/components/Sidebar.tsx` — เมนูที่มองเห็นจริงตาม Role
- `src/App.tsx` — การนำทางและหน้าที่ถูก mount จริง
- `src/pages/ProcurementTable.tsx` — PO/HO/OTHER, Filters, History, Lock และ Form
- `src/pages/ExecutiveDashboard.tsx` — Dashboard/Quarterly Reports
- `src/pages/SettingsPage.tsx` — Master Data, JSON/SQL Export, Restore
- `src/pages/LoginPage.tsx`, `UserManagementPage.tsx` — Auth/User Management
- `src/services/store.tsx`, `src/types.ts` — state, API URL, data models
- `server/routes/procurement.js` — API, JWT, sequence และ DB operations
- `database.sql`, `upgrade_database.sql`, `server/migrations/001_safe_schema_update.sql` — DB schema และ migrations

**ข้อเท็จจริงในการตรวจสอบ:** ตรวจเนื้อหาจาก GitHub branch `main` ตาม commit ที่ระบุ แต่ยังไม่ได้เข้าถึงฐานข้อมูล Production, เครื่อง FILESERVER, Windows Service หรือผลการทดสอบจริง จึงไม่รับรองว่าฟังก์ชันทั้งหมดตรงกับระบบที่กำลังรันอยู่ทุกประการ
