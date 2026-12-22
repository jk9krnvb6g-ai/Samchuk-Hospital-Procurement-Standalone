================================================================================
SAM-DEV V1.3 FINAL EDITION — คู่มือระบบและการบำรุงรักษา (docs/)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ภาพรวมเอกสารคู่มือ
โฟลเดอร์ `docs/` เป็นโฟลเดอร์เอกสารกลางเพียงโฟลเดอร์เดียวของระบบ (ตามมาตรฐาน P1-01 Folder Organization)
บรรจุเอกสารคู่มือสถาปัตยกรรม การติดตั้ง การตั้งค่า การอัปเดตผ่าน Easy Deployment Kit การสำรองและย้อนกลับระบบ
การแก้ไขปัญหา และรายการตรวจรับระบบสำหรับเซิร์ฟเวอร์ Windows Server 2025 (`10.2.0.23:4102`)
ที่เชื่อมต่อฐานข้อมูล MariaDB 10.11 (`10.1.0.201:3306`)

2. รายชื่อไฟล์คู่มือและหน้าที่
- `EASY_DEPLOYMENT_KIT_GUIDE.md`: คู่มือการใช้งานชุดเครื่องมือ SAM-DEV V1.3 Easy Deployment Kit (`BAT/`, `PowerShell/`, `docs/`)
  และมาตรการความปลอดภัย P0-01 ถึง P0-04, P1-01 ถึง P1-02
- `01_ARCHITECTURE.md`: สถาปัตยกรรมระบบ Independent Standalone, Single-Port HTTPS (4102) และ WinSW
- `02_INSTALLATION_WINDOWS_SERVER.md`: คู่มือการเตรียมเครื่องและติดตั้งบน Windows Server 2025
- `03_ENV_CONFIGURATION.md`: คู่มือการตั้งค่าไฟล์ `D:\WebApps\Procurement\Config\.env.production`
- `04_DATABASE_COMPATIBILITY.md`: คู่มือตรวจสอบความเข้ากันได้ของฐานข้อมูล MariaDB และโหมด Legacy 8 ตาราง
- `05_HTTPS_CERTIFICATE.md`: คู่มือการติดตั้งและตรวจสอบใบรับรอง HTTPS (`server.crt` / `server.key`)
- `06_WINDOWS_SERVICE.md`: คู่มือการจัดการบริการ `ProcurementStandalone` ภายใต้บัญชี `LocalService`
- `07_ONE_CLICK_DEPLOYMENT.md`: คู่มือการอัปเดตแบบ In-Place Update และการย้อนกลับอัตโนมัติ (One-Click Deployment & Auto-Rollback)
- `08_BACKUP_AND_RESTORE.md`: คู่มือการสำรองข้อมูลและการย้อนกลับเฉพาะ Application โดยไม่ทับ Config ปัจจุบัน
- `09_TROUBLESHOOTING.md`: คู่มือการตรวจสอบและแก้ไขปัญหาจาก Log
- `10_SECURITY_GUIDELINES.md`: มาตรการความปลอดภัย การแยกสิทธิ์ Build (`Privilege Separation`) และการจำกัด NTFS ACL
- `11_APPLICATION_MONITORING.md`: คู่มือการตรวจสอบ Health Endpoints (`/health/live`, `/ready`, `/version`)
- `12_MIGRATION_FROM_OLD_SERVER.md`: คู่มือการย้ายระบบและฐานข้อมูลอย่างปลอดภัยตามมาตรฐาน SAM-DEV
- `13_PRODUCTION_ACCEPTANCE_CHECKLIST.md`: รายการตรวจรับระบบบนฐานข้อมูล `TEST` ก่อนสลับใช้งานจริง
- `14_CHANGELOG.md`: บันทึกประวัติการปรับปรุงระบบตั้งแต่ V1.0 ถึง SAM-DEV V1.3 FINAL EDITION

3. วิธีใช้งานเอกสารและการอ้างอิงเมื่อเกิดปัญหา
- ก่อนติดตั้งหรืออัปเดตระบบบนเครื่อง `10.2.0.23`: อ่าน `EASY_DEPLOYMENT_KIT_GUIDE.md` และ `07_ONE_CLICK_DEPLOYMENT.md`
- เมื่อต้องการตรวจสอบสถานะระบบแบบ Read-Only: รัน `BAT\Check_Procurement.bat` และเทียบผลกับ `11_APPLICATION_MONITORING.md`
- เมื่อเกิดปัญหาระหว่างอัปเดตหรือต้องการย้อนกลับ: อ่าน `08_BACKUP_AND_RESTORE.md` และ `09_TROUBLESHOOTING.md`
  (โฟลเดอร์ App ที่ล้มเหลวจะถูกเก็บไว้ใน `D:\Backups\Procurement\FailedApps\` เพื่อการตรวจสอบสาเหตุ)

================================================================================
[ENGLISH]

1. Documentation Overview
The `docs/` directory is the single unified documentation folder for Samchuk Hospital Procurement Standalone
on Windows Server 2025 (`10.2.0.23:4102`) with MariaDB 10.11 (`10.1.0.201:3306`), organized under
SAM-DEV V1.3 FINAL EDITION (P1-01 Folder Organization).

2. File Index and Purpose
- `EASY_DEPLOYMENT_KIT_GUIDE.md`: Comprehensive guide for the `BAT/` and `PowerShell/` Easy Deployment Kit,
  including P0-01 Privilege Separation, P0-02 Config Preservation, P0-03 Safe Application Rollback,
  P0-04 Owner-Verified Operation Lock, and P1-02 Pre-Copy ACL & Full Backup Verification.
- `01_ARCHITECTURE.md`: Single-Port HTTPS (4102) standalone architecture and WinSW service model.
- `02_INSTALLATION_WINDOWS_SERVER.md`: Windows Server 2025 prerequisites and installation guide.
- `03_ENV_CONFIGURATION.md`: Production configuration (`D:\WebApps\Procurement\Config\.env.production`).
- `04_DATABASE_COMPATIBILITY.md`: MariaDB 10.11 schema audit and 8-table legacy mode compatibility.
- `05_HTTPS_CERTIFICATE.md`: TLS certificate setup and SAN validation (`10.2.0.23`).
- `06_WINDOWS_SERVICE.md`: `ProcurementStandalone` service management under `NT AUTHORITY\LocalService`.
- `07_ONE_CLICK_DEPLOYMENT.md`: In-place update workflow and automatic rollback procedures.
- `08_BACKUP_AND_RESTORE.md`: Verified backup and config-preserving application rollback guide.
- `09_TROUBLESHOOTING.md`: Diagnostic and troubleshooting steps.
- `10_SECURITY_GUIDELINES.md`: Privilege separation, NTFS ACL hardening, and fail-closed policies.
- `11_APPLICATION_MONITORING.md`: Health probes (`/health/live`, `/ready`, `/version`) and log auditing.
- `12_MIGRATION_FROM_OLD_SERVER.md`: Safe migration procedures.
- `13_PRODUCTION_ACCEPTANCE_CHECKLIST.md`: Pre-production verification checklist on `TEST` database.
- `14_CHANGELOG.md`: Release history through SAM-DEV V1.3 FINAL EDITION.
