================================================================================
SAM-DEV V1.3 FINAL EDITION — คู่มือระบบและการบำรุงรักษา (Docs/ & docs/)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ภาพรวมเอกสารคู่มือ
โฟลเดอร์ `Docs/` (และ `docs/`) บรรจุเอกสารคู่มือสถาปัตยกรรม การติดตั้ง การตั้งค่า การอัปเดตผ่าน Easy Deployment Kit
การสำรองและย้อนกลับระบบ การแก้ไขปัญหา และรายการตรวจรับระบบสำหรับเซิร์ฟเวอร์ Windows Server 2025 (`10.2.0.23:4102`)
ที่เชื่อมต่อฐานข้อมูล MariaDB 10.11 (`10.1.0.201:3306`)

2. รายชื่อไฟล์คู่มือและหน้าที่

- `EASY_DEPLOYMENT_KIT_GUIDE.md` (ใน `Docs/` และ `docs/07_ONE_CLICK_DEPLOYMENT.md`):
  คู่มือการใช้งานชุด Easy Deployment Kit ตามมาตรฐาน SAM-DEV V1.3 FINAL EDITION ครอบคลุมการใช้งานไฟล์
  `Install_Procurement.bat`, `Update_Procurement.bat`, `Rollback_Procurement.bat`, `Backup_Procurement.bat`,
  `Check_Procurement.bat` และ `Restart_Procurement.bat` รวมถึงขั้นตอนติดตั้งชุดเครื่องมือไว้ที่
  `D:\WebApps\Procurement\Tools\`
- `docs/01_ARCHITECTURE.md`: สถาปัตยกรรมระบบ Independent Standalone, Single-Port HTTPS (4102) และ WinSW
- `docs/02_INSTALLATION_WINDOWS_SERVER.md`: คู่มือการเตรียมเครื่องและติดตั้งบน Windows Server 2025
- `docs/03_ENV_CONFIGURATION.md`: คู่มือการตั้งค่าไฟล์ `D:\WebApps\Procurement\Config\.env.production`
- `docs/04_DATABASE_COMPATIBILITY.md`: คู่มือตรวจสอบความเข้ากันได้ของฐานข้อมูล MariaDB และโหมด Legacy 8 ตาราง
- `docs/05_HTTPS_CERTIFICATE.md`: คู่มือการติดตั้งและตรวจสอบใบรับรอง HTTPS (`server.crt` / `server.key`)
- `docs/06_WINDOWS_SERVICE.md`: คู่มือการจัดการบริการ `ProcurementStandalone` ภายใต้บัญชี `LocalService`
- `docs/08_BACKUP_AND_RESTORE.md`: คู่มือการสำรองข้อมูลและการย้อนกลับเฉพาะ Application
- `docs/09_TROUBLESHOOTING.md`: คู่มือการตรวจสอบและแก้ไขปัญหาจาก Log
- `docs/10_SECURITY_GUIDELINES.md`: มาตรการความปลอดภัย การแยกสิทธิ์ และการจำกัด NTFS ACL
- `docs/11_APPLICATION_MONITORING.md`: คู่มือการตรวจสอบ Health Endpoints (`/health/live`, `/ready`, `/version`)
- `docs/12_MIGRATION_FROM_OLD_SERVER.md`: คู่มือการย้ายระบบและฐานข้อมูลอย่างปลอดภัยตามมาตรฐาน SAM-DEV
- `docs/13_PRODUCTION_ACCEPTANCE_CHECKLIST.md`: รายการตรวจรับระบบบนฐานข้อมูล `TEST` ก่อนสลับใช้งานจริง
- `docs/14_CHANGELOG.md`: บันทึกประวัติการปรับปรุงระบบตั้งแต่ V1.0 ถึง SAM-DEV V1.3 FINAL EDITION

3. ข้อควรระวังในการใช้คู่มือ
- ห้ามบันทึกข้อมูลความลับ (รหัสผ่านฐานข้อมูล, `JWT_SECRET`, Private Key) หรือข้อมูลผู้ป่วยลงในไฟล์เอกสารหรือ GitHub
- การทดสอบติดตั้ง อัปเดต และย้อนกลับ ต้องดำเนินการกับฐานข้อมูลทดสอบ (`procurement_db_test`) จนผ่านครบทุกข้อก่อนเสมอ

================================================================================
[ENGLISH]

1. Documentation Overview
The `Docs/` (and `docs/`) directory contains architecture, installation, configuration, SAM-DEV V1.3
Easy Deployment Kit operation, backup/rollback, troubleshooting, and acceptance manuals for
Samchuk Hospital Procurement Standalone on Windows Server 2025 (`10.2.0.23:4102`) with MariaDB 10.11 (`10.1.0.201:3306`).

2. Document List and Purpose
- `EASY_DEPLOYMENT_KIT_GUIDE.md` (and `docs/07_ONE_CLICK_DEPLOYMENT.md`):
  Complete guide for the SAM-DEV V1.3 Easy Deployment Kit (`BAT/` and `PowerShell/`), including
  installation under `D:\WebApps\Procurement\Tools\` with administrator-only NTFS ACLs.
- `docs/01_ARCHITECTURE.md` to `docs/14_CHANGELOG.md`:
  Comprehensive operational manuals covering Independent Standalone architecture, Windows Server 2025 setup,
  `.env.production` configuration, MariaDB schema audit & legacy 8-table compatibility, HTTPS SAN certificates,
  WinSW service management under `LocalService`, backup/restore, security hardening, monitoring, migration,
  acceptance checklist, and changelog.

3. Important Cautions
- Never store database passwords, `JWT_SECRET`, TLS private keys, or patient data in documentation or Git.
- Always validate install, update, and rollback procedures against the isolated test database (`procurement_db_test`)
  before applying changes to production.
