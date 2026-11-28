# 01. สถาปัตยกรรมระบบ (System Architecture) — Samchuk Hospital Procurement Standalone

## 1. ภาพรวมสถาปัตยกรรม (Production Hardening V1.0)

ระบบ **Samchuk Hospital Procurement Standalone** ถูกออกแบบตามสถาปัตยกรรม **Single-Port HTTPS Standalone Application** โดยใช้ **Node.js + Express + React (Vite SPA) + MySQL/MariaDB** ให้บริการทั้ง Frontend และ Backend API ผ่านพอร์ตเดียว (`4102`) บนระบบปฏิบัติการ **Windows Server 2025 Standard (`10.2.0.23`)**

```text
+-------------------------------------------------------------------------+
|                    เครือข่ายภายในโรงพยาบาลสามชุก (LAN)                    |
|              Client Browser: https://10.2.0.23:4102/Procurement/        |
+------------------------------------+------------------------------------+
                                     | HTTPS (TLS 1.2 / 1.3) Port 4102
                                     v
+-------------------------------------------------------------------------+
|                Application Server: 10.2.0.23 (Windows Server 2025)      |
|  Windows Service: ProcurementStandalone (WinSW / Native Service)        |
|  Process: Node.js Runtime (server.ts -> backend/app.ts)                 |
|                                                                         |
|  +-------------------------------------------------------------------+  |
|  | 1. Security & Path Guard Layer                                    |  |
|  |    - Block /.env*, /*.sqlite*, /*.key, /*.pfx, /data/* -> HTTP 403|  |
|  |    - Structured Access / Security / Error Logger                  |  |
|  +-------------------------------------------------------------------+  |
|  | 2. Single-Port HTTPS Routing (Port 4102)                          |  |
|  |    - Frontend SPA: /Procurement/ -> dist/index.html & assets      |  |
|  |    - REST API:     /api/Procurement/* -> backend/routes.ts        |  |
|  |    - Health Probes:/api/Procurement/health/{live,ready,version}   |  |
|  +-------------------------------------------------------------------+  |
|  | 3. Fail-Closed Database & Transaction Layer (backend/db.ts)       |  |
|  |    - Production MySQL-only Enforcement (No SQLite Fallback)       |  |
|  |    - Read-Only Schema Compatibility Verification                  |  |
|  |    - Atomic Document Numbering (SELECT ... FOR UPDATE + Retry)    |  |
|  +-------------------------------------------------------------------+  |
+------------------------------------+------------------------------------+
                                     | MySQL Protocol (TCP Port 3306)
                                     v
+-------------------------------------------------------------------------+
|                Database Server: 10.1.0.201:3306 (MySQL / MariaDB)       |
|                Database: samchuk_procurement (utf8mb4_unicode_ci)       |
+-------------------------------------------------------------------------+
```

---

## 2. โครงสร้างโฟลเดอร์มาตรฐานบนเครื่องแม่ข่าย (Server Directory Structure)

การติดตั้งบนเครื่องแม่ข่าย Windows Server (`10.2.0.23`) แยกโค้ดโปรแกรม ไฟล์ตั้งค่า ใบรับรองความปลอดภัย ไฟล์บันทึกเหตุการณ์ และไฟล์สำรองข้อมูลออกจากกันอย่างชัดเจน:

```text
D:\WebApps\Procurement\
├── App\                  # โค้ดโปรแกรม (Git Working Tree / Application Build)
│   ├── backend\          # โค้ดฝั่งเซิร์ฟเวอร์ (app.ts, db.ts, routes.ts, logger.ts)
│   ├── src\              # โค้ดฝั่งหน้าจอผู้ใช้งาน (React 19 + Tailwind CSS)
│   ├── dist\             # ไฟล์ Frontend ที่ผ่านการ Build สำหรับ Production
│   ├── migrations\       # ไฟล์โครงสร้างฐานข้อมูล (001_schema_init.sql)
│   ├── scripts\          # สคริปต์จัดการ Windows Service, Health Check, DB Audit
│   ├── service\          # ไฟล์กำหนดค่า WinSW (ProcurementStandalone.xml)
│   ├── deployment\       # สคริปต์ One-Click Deploy & Rollback (Deploy_Procurement.ps1)
│   └── Deploy_Procurement.bat
├── Config\
│   └── .env.production   # ไฟล์ตั้งค่าระบบจริง (อยู่นอก Git Repository)
├── Certs\
│   ├── procurement.crt   # ใบรับรอง SSL/TLS (Public Certificate)
│   ├── procurement.key   # กุญแจส่วนตัว SSL/TLS (Private Key)
│   └── procurement.pfx   # ไฟล์ใบรับรองรวมรูปแบบ PKCS#12 (ถ้าใช้ PFX)
├── Logs\
│   ├── application.log   # บันทึกเหตุการณ์การทำงานของแอปพลิเคชัน
│   ├── error.log         # บันทึกข้อผิดพลาดของระบบ
│   ├── access.log        # บันทึกการเรียกใช้งาน HTTP/HTTPS API
│   └── security.log      # บันทึกเหตุการณ์ด้านความปลอดภัยและการบล็อกพาธต้องห้าม
└── Service\              # โฟลเดอร์รันไทม์ของ Windows Service Wrapper (WinSW)

D:\Backups\Procurement\
├── Application\          # สำรองไฟล์โปรแกรมและ Config ก่อนการอัปเดตทุกครั้ง
├── Database\             # สำรองข้อมูลฐานข้อมูล (JSON / SQL Dump)
└── Releases\             # เก็บประวัติรุ่นการติดตั้ง (Release Snapshots)
```

---

## 3. หลักการออกแบบสำคัญ (Core Architectural Principles)

1. **Single-Port HTTPS Architecture (`4102`)**:
   - ใช้พอร์ต `4102` เพียงพอร์ตเดียวสำหรับทั้งหน้าเว็บ (`/Procurement/`) และ API (`/api/Procurement/`)
   - ลดปัญหา CORS และลดการเปิดพอร์ตบน Windows Firewall
2. **Fail-Closed Production Mode**:
   - เมื่อ `NODE_ENV=production` ระบบบังคับใช้ `PROCUREMENT_DB_ENGINE=mysql` และ `HTTPS_ENABLED=true` เท่านั้น
   - ห้ามสลับไปใช้ SQLite อัตโนมัติ (`ALLOW_SQLITE_FALLBACK=false`) และห้ามใช้ข้อมูลจำลอง (`USE_MOCK_DATA=false`)
   - ห้ามรันคำสั่งเปลี่ยนโครงสร้างตารางหรือเติมข้อมูลเริ่มต้นอัตโนมัติขณะเปิดระบบ (`AUTO_MIGRATE=false`, `AUTO_BACKFILL=false`, `SKIP_INITIAL_SEED=true`)
3. **Service Isolation**:
   - ทำงานภายใต้ Windows Service ชื่อ `ProcurementStandalone` แยกเป็นอิสระจากระบบอื่นบนเครื่อง `10.2.0.23` (เช่น `Sam_Att-V2-Standalone`)
   - ห้ามใช้คำสั่งหยุดโปรเซสแบบเหมา (`taskkill /IM node.exe /F`) เพื่อไม่ให้กระทบระบบอื่นของโรงพยาบาล
