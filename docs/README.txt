================================================================================
SAM-DEV V1.3 FINAL EDITION — คู่มือ系统และการบำรุงรักษา (Docs/ & docs/)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ภาพรวมเอกสารคู่มือ
โฟลเดอร์ `docs/` (และ `Docs/`) บรรจุเอกสารคู่มือสถาปัตยกรรม การติดตั้ง การตั้งค่า การอัปเดตผ่าน Easy Deployment Kit
การสำรองและย้อนกลับระบบ การแก้ไขปัญหา และรายการตรวจรับระบบสำหรับเซิร์ฟเวอร์ Windows Server 2025 (`10.2.0.23:4102`)
ที่เชื่อมต่อฐานข้อมูล MariaDB 10.11 (`10.1.0.201:3306`)

2. รายชื่อไฟล์คู่มือและหน้าที่
- `01_ARCHITECTURE.md`: สถาปัตยกรรมระบบ Independent Standalone, Single-Port HTTPS (4102) และ WinSW
- `02_INSTALLATION_WINDOWS_SERVER.md`: คู่มือการเตรียมเครื่องและติดตั้งบน Windows Server 2025
- `03_ENV_CONFIGURATION.md`: คู่มือการตั้งค่าไฟล์ `D:\WebApps\Procurement\Config\.env.production`
- `04_DATABASE_COMPATIBILITY.md`: คู่มือตรวจสอบความเข้ากันได้ของฐานข้อมูล MariaDB และโหมด Legacy 8 ตาราง
- `05_HTTPS_CERTIFICATE.md`: คู่มือการติดตั้งและตรวจสอบใบรับรอง HTTPS (`server.crt` / `server.key`)
- `06_WINDOWS_SERVICE.md`: คู่มือการจัดการบริการ `ProcurementStandalone` ภายใต้บัญชี `LocalService`
- `07_ONE_CLICK_DEPLOYMENT.md`: คู่มือการใช้งาน Easy Deployment Kit (`BAT/` และ `PowerShell/`) ตามมาตรฐาน SAM-DEV V1.3
- `08_BACKUP_AND_RESTORE.md`: คู่มือการสำรองข้อมูลและการย้อนกลับเฉพาะ Application
- `09_TROUBLESHOOTING.md`: คู่มือการตรวจสอบและแก้ไขปัญหาจาก Log
- `10_SECURITY_GUIDELINES.md`: มาตรการความปลอดภัย การแยกสิทธิ์ และการจำกัด NTFS ACL
- `11_APPLICATION_MONITORING.md`: คู่มือการตรวจสอบ Health Endpoints (`/health/live`, `/ready`, `/version`)
- `12_MIGRATION_FROM_OLD_SERVER.md`: คู่มือการย้ายระบบและฐานข้อมูลอย่างปลอดภัยตามมาตรฐาน SAM-DEV
- `13_PRODUCTION_ACCEPTANCE_CHECKLIST.md`: รายการตรวจรับระบบบนฐานข้อมูล `TEST` ก่อนสลับใช้งานจริง
- `14_CHANGELOG.md`: บันทึกประวัติการปรับปรุงระบบตั้งแต่ V1.0 ถึง SAM-DEV V1.3 FINAL EDITION

================================================================================
[ENGLISH]

1. Documentation Overview
The `docs/` (and `Docs/`) directory contains operational manuals for Samchuk Hospital Procurement Standalone
on Windows Server 2025 (`10.2.0.23:4102`) with MariaDB 10.11 (`10.1.0.201:3306`), including the
SAM-DEV V1.3 Easy Deployment Kit guide (`07_ONE_CLICK_DEPLOYMENT.md` and `Docs/EASY_DEPLOYMENT_KIT_GUIDE.md`).
