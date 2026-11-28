# 1. คู่มือการติดตั้งระบบ (Installation & Environment Setup)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Samchuk Hospital Procurement Registry System — Standalone Edition)**

เอกสารฉบับนี้อธิบายขั้นตอนการติดตั้งระบบตั้งแต่เริ่มต้น การเตรียมสภาพแวดล้อมของเครื่องเซิร์ฟเวอร์ โครงสร้างโฟลเดอร์ที่แยกส่วน **Backend** และ **Frontend** อย่างชัดเจน รวมถึงการตั้งค่าตัวแปรสภาพแวดล้อม (`.env`) สำหรับทีมเทคโนโลยีสารสนเทศ (IT) ของโรงพยาบาล

---

## 1.1 ความต้องการของระบบ (System Requirements)

| รายการ | ขั้นต่ำ (Minimum) | แนะนำสำหรับใช้งานจริงใน รพ. (Recommended Production) |
| :--- | :--- | :--- |
| **ระบบปฏิบัติการ (OS)** | Windows 10/11, Ubuntu 20.04+, macOS | Ubuntu Server 22.04 LTS / 24.04 LTS หรือ Windows Server 2022 |
| **Node.js Runtime** | Node.js v20.x LTS ขึ้นไป | Node.js v20 LTS หรือ v22 LTS |
| **หน่วยความจำ (RAM)** | 2 GB | 4 GB – 8 GB |
| **พื้นที่จัดเก็บข้อมูล (Disk)** | 5 GB (สำหรับฐานข้อมูลและไฟล์ Backup) | 20 GB SSD ขึ้นไป |
| **ฐานข้อมูล (Database)** | SQLite 3 (ติดตั้งมาพร้อมระบบในตัว ไม่ต้องลงเพิ่ม) | SQLite 3 (WAL Mode) หรือ MySQL 8.0+ / MariaDB 10.6+ |
| **เครือข่าย (Network)** | LAN ภายในโรงพยาบาล พอร์ต `3000` (หรือผ่าน Nginx Reverse Proxy `80`/`443`) | รองรับทั้ง Desktop, Tablet และสมาร์ทโฟนผ่าน Wi-Fi ภายใน รพ. |

---

## 1.2 โครงสร้างโปรเจกต์ที่แยก Backend และ Frontend ชัดเจน (Project Directory Structure)

ระบบถูกจัดระเบียบโครงสร้างโค้ดให้แยกส่วน **Backend (ฝั่งเซิร์ฟเวอร์และฐานข้อมูล)** และ **Frontend (ส่วนติดต่อผู้ใช้งาน React UI)** ออกจากกันอย่างชัดเจน เพื่อให้ศึกษาต่อยอดและดูแลรักษาได้ง่าย:

```text
/ (Root Directory)
├── backend/                        # [BACKEND] โค้ดฝั่งเซิร์ฟเวอร์ทั้งหมด (Node.js + Express + SQLite/MySQL)
│   ├── app.ts                      # ตัวสร้าง Express Application, Security Headers และการผูก API เข้ากับระบบ
│   ├── db.ts                       # ระบบจัดการฐานข้อมูล 12 ตาราง, Migration อัตโนมัติ, Mutex Transaction และ алгоритึมออกเลขทะเบียน
│   ├── routes.ts                   # REST API Endpoints ทั้งหมด (/api/Procurement/*) พร้อม RBAC Middleware และระบบ Backup
│   └── README.md                   # คำอธิบายสถาปัตยกรรมฝั่ง Backend สำหรับนักพัฒนา
│
├── src/                            # [FRONTEND] โค้ดฝั่งหน้าจอผู้ใช้งานทั้งหมด (React 19 + TypeScript + Tailwind CSS)
│   ├── main.tsx                    # จุดเริ่มต้นของ React Application (Entry Point)
│   ├── App.tsx                     # โครงสร้างหลักของหน้าจอ (Sidebar, Topbar, Mobile Drawer, Idle Screen Lock)
│   ├── types.ts                    # โครงสร้างข้อมูล TypeScript Interfaces & Enums ที่ใช้ร่วมกัน
│   ├── index.css                   # ตั้งค่าฟอนต์ราชการไทย (Sarabun / IBM Plex Sans Thai) และ Print Stylesheet A4
│   ├── shared/
│   │   └── numbering.ts            # ฟังก์ชันคำนวณปีงบประมาณ พ.ศ., แปลงเลขไทย-อารบิก, แปลงจำนวนเงินเป็นตัวอักษรบาทถ้วน
│   ├── services/
│   │   └── api.ts                  # ตัวจัดการเรียก HTTP REST API ไปยัง Backend พร้อมแนบ Bearer Token อัตโนมัติ
│   └── components/                 # หน้าจอการทำงานทั้ง 10 เมนูหลักของระบบ
│       ├── GeneralDashboardView.tsx     # 1. Dashboard ภาพรวมระบบ (กราฟรายเดือน, สัดส่วนงบประมาณ, หมวดพัสดุ Top 5)
│       ├── ExecutiveDashboardView.tsx   # 2. Dashboard ผู้บริหาร (วิเคราะห์ 4 ไตรมาส, เกณฑ์ พ.ร.บ. 2560, Top Vendors)
│       ├── ProcurementRegistryView.tsx  # 3-5. ทะเบียนคุมจัดซื้อ (PO), จัดจ้าง (HO), และทะเบียนคุมอื่นๆ (OTHER)
│       ├── GovernanceAdminViews.tsx     # 6-10. รอยืนยันสมาชิก, จัดการผู้ใช้, ถังขยะ, Audit Log, ตั้งค่า & สำรองข้อมูล
│       ├── LoginRegisterView.tsx        # หน้าเข้าสู่ระบบและลงทะเบียนบุคลากรใหม่
│       ├── RecordHistoryModal.tsx       # หน้าต่างแสดงประวัติการแก้ไขเอกสารรายฟิลด์ (Field-level Diff)
│       └── ScreenLockModal.tsx          # หน้าจอล็อกอัตโนมัติเมื่อไม่มีการใช้งานเกิน 15 นาที
│
├── docs/                           # [DOCUMENTATION] เอกสารคู่มือระบบแยกตามหมวดหมู่ 5 ไฟล์
│   ├── 01_INSTALLATION.md          # 1. เกี่ยวกับการติดตั้งระบบ
│   ├── 02_SYSTEM_CAPABILITIES.md   # 2. ความสามารถของระบบและกฎทางธุรกิจ (Business Rules)
│   ├── 03_DATABASE_SCHEMA.md       # 3. โครงสร้างฐานข้อมูล 12 ตารางและระบบสำรองข้อมูล
│   ├── 04_UPDATE_AND_MAINTENANCE.md# 4. การอัพเดทระบบและการดูแลรักษา
│   └── 05_RUNNING_PRODUCTION.md    # 5. การรันระบบใช้งานจริง (Dev, Production, PM2, Docker)
│
├── data/                           # โฟลเดอร์เก็บไฟล์ฐานข้อมูล SQLite และไฟล์สำรองข้อมูล (สร้างอัตโนมัติ)
│   ├── procurement_standalone_test.sqlite
│   └── backups/                    # เก็บไฟล์สำรองข้อมูล .json พร้อมรหัสตรวจสอบ SHA-256
│
├── tests/                          # ชุดทดสอบอัตโนมัติ (Automated Regression & Concurrency Tests)
│   └── procurement.test.ts
│
├── server.ts                       # ไฟล์เริ่มต้นระบบหลัก (Bootstraps Backend Server และเชื่อมต่อ Frontend)
├── package.json                    # รายการไลบรารีและคำสั่งสคริปต์ทั้งหมด
└── .env.example                    # ตัวอย่างไฟล์ตั้งค่าสภาพแวดล้อม
```

---

## 1.3 ขั้นตอนการติดตั้งทีละขั้นตอน (Step-by-Step Installation)

### ขั้นตอนที่ 1: ดาวน์โหลดหรือโคลนซอร์สโค้ด (Clone Repository)
เปิดโปรแกรม Terminal (Linux/macOS) หรือ PowerShell / Command Prompt (Windows) แล้วรันคำสั่ง:

```bash
git clone <URL_ของ_REPOSITORY_โรงพยาบาลสามชุก> samchuk-procurement-os
cd samchuk-procurement-os
```
*(หรือหากได้รับเป็นไฟล์ `.zip` ให้แตกไฟล์ไปยังโฟลเดอร์ที่ต้องการ เช่น `C:\samchuk-procurement-os` หรือ `/opt/samchuk-procurement-os`)*

---

### ขั้นตอนที่ 2: ติดตั้งไลบรารีที่จำเป็น (Install Dependencies)
รันคำสั่งต่อไปนี้เพื่อติดตั้งแพ็กเกจทั้งฝั่ง Backend และ Frontend:

```bash
npm install
```

> **หมายเหตุสำหรับเครื่องเซิร์ฟเวอร์ Linux (Ubuntu/Debian):**
> เนื่องจากระบบใช้ `better-sqlite3` ซึ่งเป็น Native C++ Addon ที่มีความเร็วสูงและรองรับการล็อกธุรกรรมแบบ ACID หากเครื่องเซิร์ฟเวอร์ยังไม่มีเครื่องมือคอมไพล์พื้นฐาน สามารถติดตั้งเพิ่มได้ด้วยคำสั่ง:
> ```bash
> sudo apt-get update && sudo apt-get install -y build-essential python3
> ```

---

### ขั้นตอนที่ 3: ตั้งค่าไฟล์สภาพแวดล้อม (`.env` Configuration)
คัดลอกไฟล์ `.env.example` ไปเป็นไฟล์ `.env`:

```bash
cp .env.example .env
```

จากนั้นเปิดไฟล์ `.env` เพื่อกำหนดค่าตามรูปแบบฐานข้อมูลที่ต้องการใช้งาน:

#### กรณีที่ 1: ใช้งานด้วยฐานข้อมูล SQLite (ค่าเริ่มต้น — แนะนำสำหรับการติดตั้งแบบ Standalone รวดเร็ว)
ไม่ต้องติดตั้งโปรแกรมฐานข้อมูลเพิ่ม ระบบจะสร้างไฟล์ฐานข้อมูลให้อัตโนมัติที่ `data/procurement_standalone_test.sqlite`:

```env
PORT=3000
NODE_ENV=development
PROCUREMENT_DB_ENGINE=sqlite
PROCUREMENT_SQLITE_PATH=./data/procurement_standalone_test.sqlite
```

#### กรณีที่ 2: ใช้งานด้วยฐานข้อมูล MySQL / MariaDB ของโรงพยาบาล
หากต้องการเชื่อมต่อกับ MySQL Server กลางของโรงพยาบาล ให้ตั้งค่าดังนี้:

```env
PORT=3000
NODE_ENV=production
PROCUREMENT_DB_ENGINE=mysql
PROCUREMENT_DB_HOST=127.0.0.1
PROCUREMENT_DB_PORT=3306
PROCUREMENT_DB_USER=procurement_user
PROCUREMENT_DB_PASSWORD=รหัสผ่านฐานข้อมูลของคุณ
PROCUREMENT_DB_NAME=samchuk_procurement_db
ALLOW_SQLITE_FALLBACK=false
```

---

### ขั้นตอนที่ 4: ทดสอบความถูกต้องของระบบหลังติดตั้ง (Verification)
เมื่อติดตั้งแพ็กเกจเสร็จเรียบร้อยแล้ว สามารถรันคำสั่งตรวจสอบความถูกต้องของโค้ดและชุดทดสอบฐานข้อมูลได้ทันที:

```bash
# 1. ตรวจสอบความถูกต้องของ TypeScript ทั้งระบบ
npm run lint

# 2. รันชุดทดสอบ Business Logic และการออกเลขทะเบียนอัตโนมัติ
npm test

# 3. ทดสอบคอมไพล์หน้าจอ Frontend สำหรับ Production
npm run build
```

หากทุกคำสั่งแสดงสถานะสำเร็จ (`PASS` / `built in ...s`) แสดงว่าระบบพร้อมสำหรับการเปิดใช้งานจริงตามคู่มือในไฟล์ **`05_RUNNING_PRODUCTION.md`** ทันที
