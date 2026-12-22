================================================================================
SAM-DEV V1.3 FINAL EDITION — คู่มือภาพรวมและโครงสร้างไฟล์ (Root README.txt)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ข้อมูลระบบและสภาพแวดล้อมปัจจุบัน
- ชื่อระบบ: ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
- มาตรฐานอ้างอิง: SAM-DEV V1.3 FINAL EDITION (SIMPLE FIRST / KISS)
- ระบบปฏิบัติการ: Windows Server 2025 Standard
- เซิร์ฟเวอร์แอปพลิเคชัน: 10.2.0.23 (Single-Port HTTPS: 4102)
- URL ระบบงาน: https://10.2.0.23:4102/Procurement/
- บริการ Windows Service: ProcurementStandalone (รันด้วยบัญชีสิทธิ์ต่ำ NT AUTHORITY\LocalService ผ่าน WinSW)
- Pinned Node.js Runtime: D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe
- ฐานข้อมูล: MariaDB 10.11 ที่ 10.1.0.201:3306 (ฐานข้อมูลปัจจุบัน: procurement_db_test [TEST] / Production: procurement_db)
- โฟลเดอร์ติดตั้งหลัก: D:\WebApps\Procurement\ (App\, Config\, Certs\, Logs\, Runtime\, Service\, Tools\)
- โฟลเดอร์สำรองข้อมูล: D:\Backups\Procurement\ (Releases\, Application\, Database\, FailedApps\)

2. โครงสร้างโฟลเดอร์และไฟล์สำคัญ
- `BAT/` : ชุดไฟล์ Batch Launcher 6 ไฟล์ (`Install_Procurement.bat`, `Update_Procurement.bat`,
  `Rollback_Procurement.bat`, `Backup_Procurement.bat`, `Check_Procurement.bat`, `Restart_Procurement.bat`)
  และ `BAT/README.txt` สำหรับผู้ดูแลระบบคลิกใช้งาน โดยเรียกสคริปต์ใน `PowerShell/` ผ่าน Relative Path
- `PowerShell/` : ชุดสคริปต์ PowerShell เบื้องหลัง 8 ไฟล์ (`Install.ps1`, `Update.ps1`, `Rollback.ps1`,
  `Backup.ps1`, `Check.ps1`, `Restart.ps1`, `Restore.ps1`, `Uninstall.ps1`) และ `PowerShell/README.txt`
- `docs/` : โฟลเดอร์เอกสารกลางเพียงโฟลเดอร์เดียว (รวมคู่มือ `docs/EASY_DEPLOYMENT_KIT_GUIDE.md`,
  คู่มือสถาปัตยกรรม 14 ฉบับ และ `docs/README.txt`)
- `src/`, `backend/`, `server.ts`, `scripts/`, `service/` : ซอร์สโค้ดของระบบทะเบียนคุมพัสดุ (รักษา UX/UI,
  Business Logic, การแก้ไข Thai Character Encoding utf8mb4 และ Procurement Category Dropdown เดิมทั้งหมด)

3. วิธีใช้งานชุด Easy Deployment Kit บนเซิร์ฟเวอร์
บนเครื่องเซิร์ฟเวอร์ `10.2.0.23` ให้เก็บชุดเครื่องมือที่ผ่านการอนุมัติแล้วไว้นอกโฟลเดอร์ `App` ที่:
  `D:\WebApps\Procurement\Tools\BAT\`, `D:\WebApps\Procurement\Tools\PowerShell\` และ `D:\WebApps\Procurement\Tools\docs\`
โดยจำกัดสิทธิ์การแก้ไข (NTFS ACL) ให้เฉพาะกลุ่ม `Administrators` และ `SYSTEM` เท่านั้น

- ตรวจสอบสถานะระบบ (Read-Only): รัน `D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat`
- สำรองข้อมูลระบบ: คลิกขวา `Backup_Procurement.bat` -> Run as administrator
- อัปเดตระบบไปยัง Approved Commit (In-Place Update): คลิกขวา `Update_Procurement.bat` -> Run as administrator
  ระบุรหัส Approved Commit SHA (7-40 ตัวอักษร Hex) และพิมพ์ `YES`
- ย้อนกลับเวอร์ชันแอปพลิเคชัน: คลิกขวา `Rollback_Procurement.bat` -> Run as administrator เลือกชุดสำรองข้อมูลและพิมพ์ `YES`
- รีสตาร์ทบริการ: คลิกขวา `Restart_Procurement.bat` -> Run as administrator และพิมพ์ `YES`
- ติดตั้งครั้งแรกหรือรันซ้ำอย่างปลอดภัย: คลิกขวา `Install_Procurement.bat` -> Run as administrator

4. มาตรการความปลอดภัยและข้อควรระวังสำคัญ (P0-01 ถึง P0-04, P1-01 ถึง P1-02)
- P0-01 Privilege Separation: `Install.ps1` และ `Update.ps1` แยกขั้นตอน `npm ci --ignore-scripts`, `lint`, `build`
  และการตรวจสอบ `node --import tsx` ให้รันด้วยบัญชีสิทธิ์ต่ำ (`NT AUTHORITY\NetworkService` ระดับ `/RL LIMITED`)
  ห้ามรันด้วยสิทธิ์ `Administrator` หรือ `NT AUTHORITY\SYSTEM` และห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ `App` ด้วยสิทธิ์สูงโดยอัตโนมัติ
- P0-02 Preserve Production Config: ทั้ง Manual Rollback และ Automatic Rollback ห้ามนำ `.env.production` เก่ามาทับ Config ปัจจุบัน
  รักษา Database Target (`procurement_db_test` / `procurement_db`), Credentials, HTTPS Certificate และ Safety Flags เดิม 100%
- P0-03 Safe Application Rollback: ตรวจสอบความสมบูรณ์ของ Backup ก่อนหยุดบริการ ตรวจสอบว่า Service หยุดจริงก่อนแก้ไข `App`
  และเก็บ Failed Application ไว้ที่ `D:\Backups\Procurement\FailedApps\` เพื่อการตรวจสอบย้อนหลัง
- P0-04 Operation Lock: ใช้ `Config\deployment-operation.lock` ที่ผูกกับ `ownerId` ปล่อย Lock ได้เฉพาะเจ้าของ Lock เท่านั้น
  รองรับการเรียก `Backup.ps1` จาก `Update.ps1` ผ่าน `-ParentLockOwnerId` โดยไม่เกิด Deadlock และไม่ลบ Lock ค้างโดยอัตโนมัติ
- P1-02 Backup Verification: จำกัดสิทธิ์ NTFS ACL บนโฟลเดอร์สำรองก่อนคัดลอก Secrets และตรวจสอบ Application, `.git`, Config,
  `node_modules` และ `$LASTEXITCODE` ของทุกคำสั่ง

================================================================================
[ENGLISH]

1. System & Environment Summary
- Application: Samchuk Hospital Procurement Standalone
- Reference Standard: SAM-DEV V1.3 FINAL EDITION (SIMPLE FIRST / KISS)
- Target OS: Windows Server 2025 Standard (`10.2.0.23`, Single-Port HTTPS `4102`)
- Windows Service: `ProcurementStandalone` (WinSW running as `NT AUTHORITY\LocalService`)
- Pinned Runtime: `D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe`
- Database Server: MariaDB 10.11 at `10.1.0.201:3306` (Current DB: `procurement_db_test`)
- Application Root: `D:\WebApps\Procurement\` (`App\`, `Config\`, `Certs\`, `Logs\`, `Runtime\`, `Service\`, `Tools\`)
- Backup Root: `D:\Backups\Procurement\` (`Releases\`, `Application\`, `Database\`, `FailedApps\`)

2. Directory Layout
- `BAT/`: 6 Windows Batch launchers (`Install_Procurement.bat`, `Update_Procurement.bat`, `Rollback_Procurement.bat`,
  `Backup_Procurement.bat`, `Check_Procurement.bat`, `Restart_Procurement.bat`) + `BAT/README.txt`.
- `PowerShell/`: 8 PowerShell scripts (`Install.ps1`, `Update.ps1`, `Rollback.ps1`, `Backup.ps1`, `Check.ps1`,
  `Restart.ps1`, `Restore.ps1`, `Uninstall.ps1`) + `PowerShell/README.txt`.
- `docs/`: Single unified documentation directory (`docs/README.txt`, `docs/EASY_DEPLOYMENT_KIT_GUIDE.md`, and 14 manuals).
- `src/`, `backend/`, `server.ts`, `scripts/`, `service/`: Application source code (preserving all existing UX/UI,
  business logic, BUG FIX 04 Thai UTF-8 encoding, and BUG FIX 05 Procurement Category Dropdown).

3. Server Installation & Core Safeguards
Install the approved kit outside `App` under `D:\WebApps\Procurement\Tools\` with NTFS ACL restricted to
`Administrators` and `SYSTEM`. Enforces P0-01 Low-Privilege Build Separation (no `npm` as Admin/SYSTEM, no executing
PowerShell scripts from downloaded `App`), P0-02 Config Preservation, P0-03 Safe Application Rollback with FailedApp
archiving, P0-04 Owner-Verified Operation Lock, and P1-02 Pre-Copy ACL Hardening & Full Backup Verification.
