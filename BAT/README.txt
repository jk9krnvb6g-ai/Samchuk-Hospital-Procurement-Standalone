================================================================================
SAM-DEV V1.3 FINAL EDITION — ชุดไฟล์เริ่มต้นใช้งาน Easy Deployment Kit (BAT/)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ภาพรวมและตำแหน่งการติดตั้งบนเซิร์ฟเวอร์
โฟลเดอร์ `BAT/` บรรจุไฟล์ Batch Launcher สำหรับผู้ดูแลระบบ Windows Server 2025 (10.2.0.23:4102)
เพื่อให้สามารถติดตั้ง อัปเดต ย้อนกลับ สำรองข้อมูล ตรวจสอบสถานะ และรีสตาร์ทระบบได้โดยการคลิกหรือรันคำสั่ง
โดยไฟล์ BAT ทุกไฟล์จะเรียกสคริปต์ PowerShell คู่กันผ่าน Relative Path (`"%~dp0..\PowerShell\<Script>.ps1"`)
และส่งคืนค่า Exit Code จริงเสมอ

บนเครื่องเซิร์ฟเวอร์จริง ให้ติดตั้งชุดเครื่องมือที่ผ่านการอนุมัติแล้วไว้นอกโฟลเดอร์ App ที่:
  - `D:\WebApps\Procurement\Tools\BAT\`
  - `D:\WebApps\Procurement\Tools\PowerShell\`
โดยจำกัดสิทธิ์การแก้ไข (NTFS ACL) ให้เฉพาะกลุ่ม `Administrators` และ `SYSTEM` เท่านั้น

2. รายชื่อไฟล์ หน้าที่ วิธีใช้งาน สิทธิ์ที่ต้องการ และข้อควรระวัง

--------------------------------------------------------------------------------
(1) Install_Procurement.bat -> เรียก ..\PowerShell\Install.ps1
--------------------------------------------------------------------------------
- หน้าที่: ติดตั้งระบบครั้งแรก หรือรันซ้ำอย่างปลอดภัย (Safe Rerun) ตรวจสอบ OS, Pinned Node.js Runtime
  (v22.23.5), Port 4102, Database Target และใบรับรอง HTTPS พร้อมติดตั้งชุด Tools และลงทะเบียนบริการ
  `ProcurementStandalone` (WinSW)
- วิธีใช้งาน: คลิกขวาเลือก "Run as administrator" หรือรันจาก Command Prompt (Admin)
- สิทธิ์ที่ต้องการ: OS Administrator (ห้ามรันด้วยบัญชี SYSTEM)
- ผลกระทบและข้อควรระวัง: ไม่เขียนทับไฟล์ `D:\WebApps\Procurement\Config\.env.production` หรือใบรับรอง HTTPS เดิม
  และไม่ทำการ Reset/Seed/Migrate ฐานข้อมูลอัตโนมัติ

--------------------------------------------------------------------------------
(2) Update_Procurement.bat -> เรียก ..\PowerShell\Update.ps1
--------------------------------------------------------------------------------
- หน้าที่: อัปเดตระบบแบบ In-Place ไปยัง Approved Commit ที่ผ่านการตรวจแล้ว แสดง Current Commit,
  Latest Commit และ Changelog ให้ผู้ดูแลยืนยัน สำรองข้อมูลและตรวจสอบ Backup ก่อนหยุดบริการ
  ติดตั้ง Dependencies จาก Lockfile (`npm ci --ignore-scripts`) และ Build ด้วยสิทธิ์ต่ำ
  ตรวจสอบ Runtime TSX Import (`node --import tsx`), สิทธิ์ `LocalService`, เริ่มบริการ และตรวจ
  HTTPS Health Check + Running Commit จริง หากล้มเหลวจะทำ Automatic Application Rollback ทันที
- วิธีใช้งาน: คลิกขวาเลือก "Run as administrator" แล้วกรอกรหัส Approved Commit SHA (7-40 ตัวอักษร Hex)
  และพิมพ์ `YES` เพื่อยืนยัน
- สิทธิ์ที่ต้องการ: OS Administrator (ห้ามรัน npm lifecycle scripts ด้วยสิทธิ์ Administrator/SYSTEM)
- ผลกระทบและข้อควรระวัง: หยุดเฉพาะบริการ `ProcurementStandalone` ชั่วคราว (ไม่กระทบ Sam_Att)
  ห้ามพิมพ์ `main` หรือ `latest` เป็นรหัส Commit โดยตรง และไม่เปลี่ยน Database Target อัตโนมัติ

--------------------------------------------------------------------------------
(3) Rollback_Procurement.bat -> เรียก ..\PowerShell\Rollback.ps1
--------------------------------------------------------------------------------
- หน้าที่: แสดงรายการชุดสำรองข้อมูล (Verified Backups) พร้อมวันที่, Git Commit และ DB Target
  ให้ผู้ดูแลเลือกและยืนยัน ตรวจสอบความเข้ากันได้กับฐานข้อมูลปัจจุบัน สำรองสถานะปัจจุบันก่อนย้อนกลับ
  แล้วคืนค่าเฉพาะ Application และ Version Metadata พร้อมตรวจสอบ Service และ HTTPS Health Check
- วิธีใช้งาน: คลิกขวาเลือก "Run as administrator" เลือกหมายเลขชุดสำรองข้อมูล และพิมพ์ `YES`
- สิทธิ์ที่ต้องการ: OS Administrator
- ผลกระทบและข้อควรระวัง: ย้อนกลับเฉพาะโค้ดแอปพลิเคชัน ไม่ย้อนกลับหรือเขียนทับข้อมูลในฐานข้อมูล MariaDB

--------------------------------------------------------------------------------
(4) Backup_Procurement.bat -> เรียก ..\PowerShell\Backup.ps1
--------------------------------------------------------------------------------
- หน้าที่: สำรองไฟล์ Application, Config (`.env.production`), WinSW XML และ Version Metadata ไปยัง
  `D:\Backups\Procurement\Releases\` พร้อมสร้างและตรวจสอบ SHA-256 Manifest, ทดสอบ Runtime Import
  และจำกัดสิทธิ์ NTFS ACL เฉพาะ `SYSTEM` และ `Administrators`
- วิธีใช้งาน: คลิกขวาเลือก "Run as administrator"
- สิทธิ์ที่ต้องการ: OS Administrator
- ผลกระทบและข้อควรระวัง: ไม่หยุดบริการขณะสำรองข้อมูล โฟลเดอร์สำรองมีข้อมูลความลับจาก Config จึงจำกัดสิทธิ์เข้าถึง

--------------------------------------------------------------------------------
(5) Check_Procurement.bat -> เรียก ..\PowerShell\Check.ps1
--------------------------------------------------------------------------------
- หน้าที่: ตรวจสอบสถานะระบบแบบอ่านอย่างเดียว (Read-Only 100%) ได้แก่ Windows Service (`ProcurementStandalone`),
  Port 4102, ใบรับรอง HTTPS, การเชื่อมต่อฐานข้อมูล, Database Target (`TEST` หรือ `PRODUCTION`),
  Version/Running Commit และแสดง Error Log ล่าสุดโดยปกปิดข้อมูลลับ (Redacted Secrets)
- วิธีใช้งาน: ดับเบิลคลิก หรือรันจาก Command Prompt
- สิทธิ์ที่ต้องการ: ผู้ดูแลระบบทั่วไป / OS Administrator
- ผลกระทบและข้อควรระวัง: ไม่มีผลกระทบต่อบริการหรือฐานข้อมูล (Read-Only 100%)

--------------------------------------------------------------------------------
(6) Restart_Procurement.bat -> เรียก ..\PowerShell\Restart.ps1
--------------------------------------------------------------------------------
- หน้าที่: ขอการยืนยันจากผู้ดูแลก่อนรีสตาร์ทเฉพาะบริการ `ProcurementStandalone` และตรวจสอบ HTTPS Health Check หลังรีสตาร์ท
- วิธีใช้งาน: คลิกขวาเลือก "Run as administrator" และพิมพ์ `YES` เพื่อยืนยัน
- สิทธิ์ที่ต้องการ: OS Administrator
- ผลกระทบและข้อควรระวัง: บริการ `ProcurementStandalone` จะหยุดชั่วคราวประมาณ 5-10 วินาที ไม่กระทบระบบ Sam_Att

================================================================================
[ENGLISH]

1. Overview and Server Installation Path
The `BAT/` directory contains Windows Batch launchers for Windows Server 2025 (10.2.0.23:4102),
enabling administrators to install, update, roll back, back up, check, and restart the system safely.
Every `.bat` launcher resolves its paired PowerShell script via relative path (`"%~dp0..\PowerShell\<Script>.ps1"`),
quotes paths safely, displays UTF-8 Thai/English messages, and propagates the real exit code.

On the production/test server, store the approved Deployment Kit outside `App` under:
  - `D:\WebApps\Procurement\Tools\BAT\`
  - `D:\WebApps\Procurement\Tools\PowerShell\`
with NTFS ACL restricted to `Administrators` and `SYSTEM` only.

2. File Reference, Usage, Privileges, and Cautions

- `Install_Procurement.bat` (-> `..\PowerShell\Install.ps1`):
  First installation or safe rerun. Checks OS, pinned Node.js runtime (v22.23.5), Port 4102, DB target,
  and HTTPS certificate. Preserves existing `.env.production` and certificates. Never auto-migrates or seeds DB.
- `Update_Procurement.bat` (-> `..\PowerShell\Update.ps1`):
  In-place update to an exact reviewed Approved Commit SHA. Shows Current Commit, Target Commit, and Changelog;
  requires administrator confirmation (never auto-approves `main`/`latest`). Creates and verifies a full backup first,
  stops only `ProcurementStandalone`, runs `npm ci --ignore-scripts` and `npm run build`, verifies TSX runtime import
  and `LocalService` permissions, restarts the service, and verifies HTTPS health and running commit. Automatically
  rolls back the application if any verification fails.
- `Rollback_Procurement.bat` (-> `..\PowerShell\Rollback.ps1`):
  Lists verified backups with timestamp, commit, and DB target. Checks DB compatibility, backs up current state,
  restores application files only (preserving DB data and active DB target), and verifies service health.
- `Backup_Procurement.bat` (-> `..\PowerShell\Backup.ps1`):
  Archives Application, Config, Service XML, and Version Metadata with SHA-256 verification and restricted NTFS ACLs.
- `Check_Procurement.bat` (-> `..\PowerShell\Check.ps1`):
  100% read-only inspection of Windows Service, Port 4102, trusted HTTPS, DB connection, DB target (`TEST`/`PRODUCTION`),
  running commit, and sanitized recent error logs (secrets redacted).
- `Restart_Procurement.bat` (-> `..\PowerShell\Restart.ps1`):
  Prompts for confirmation (`YES`), restarts only `ProcurementStandalone`, and verifies HTTPS health check.
