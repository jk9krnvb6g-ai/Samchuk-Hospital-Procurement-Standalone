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
- โฟลเดอร์สำรองข้อมูล: D:\Backups\Procurement\ (Releases\, Application\, Database\)

2. โครงสร้างโฟลเดอร์และไฟล์สำคัญ
- `BAT/` : ชุดไฟล์ Batch Launcher 6 ไฟล์ (`Install_Procurement.bat`, `Update_Procurement.bat`,
  `Rollback_Procurement.bat`, `Backup_Procurement.bat`, `Check_Procurement.bat`, `Restart_Procurement.bat`)
  และ `BAT/README.txt` สำหรับผู้ดูแลระบบคลิกใช้งาน โดยเรียกสคริปต์ใน `PowerShell/` ผ่าน Relative Path
- `PowerShell/` : ชุดสคริปต์ PowerShell เบื้องหลัง 8 ไฟล์ (`Install.ps1`, `Update.ps1`, `Rollback.ps1`,
  `Backup.ps1`, `Check.ps1`, `Restart.ps1`, `Restore.ps1`, `Uninstall.ps1`) และ `PowerShell/README.txt`
- `Docs/` และ `docs/` : คู่มือการติดตั้ง การใช้งาน Easy Deployment Kit และการดูแลรักษาระบบ พร้อม `README.txt`
- `src/`, `backend/`, `server.ts`, `scripts/`, `service/` : ซอร์สโค้ดของระบบทะเบียนคุมพัสดุ (รักษา UX/UI,
  Business Logic, การแก้ไข Thai Character Encoding utf8mb4 และ Procurement Category Dropdown เดิมทั้งหมด)

3. วิธีใช้งานชุด Easy Deployment Kit บนเซิร์ฟเวอร์
บนเครื่องเซิร์ฟเวอร์ `10.2.0.23` ให้เก็บชุดเครื่องมือที่ผ่านการอนุมัติแล้วไว้นอกโฟลเดอร์ `App` ที่:
  `D:\WebApps\Procurement\Tools\BAT\` และ `D:\WebApps\Procurement\Tools\PowerShell\`
โดยจำกัดสิทธิ์การแก้ไข (NTFS ACL) ให้เฉพาะกลุ่ม `Administrators` และ `SYSTEM` เท่านั้น

- ตรวจสอบสถานะระบบ (Read-Only): รัน `D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat`
- สำรองข้อมูลระบบ: คลิกขวา `Backup_Procurement.bat` -> Run as administrator
- อัปเดตระบบไปยัง Approved Commit (In-Place Update): คลิกขวา `Update_Procurement.bat` -> Run as administrator
  ระบุรหัส Approved Commit SHA (7-40 ตัวอักษร Hex) และพิมพ์ `YES`
- ย้อนกลับเวอร์ชันแอปพลิเคชัน: คลิกขวา `Rollback_Procurement.bat` -> Run as administrator เลือกชุดสำรองข้อมูลและพิมพ์ `YES`
- รีสตาร์ทบริการ: คลิกขวา `Restart_Procurement.bat` -> Run as administrator และพิมพ์ `YES`
- ติดตั้งครั้งแรกหรือรันซ้ำอย่างปลอดภัย: คลิกขวา `Install_Procurement.bat` -> Run as administrator

4. ข้อควรระวังสำคัญ
- ห้ามเปลี่ยน Database Target (`procurement_db_test` / `procurement_db`) หรือรัน Schema Migration อัตโนมัติ
- ห้ามอนุมัติ `main` หรือ `latest` โดยอัตโนมัติ ต้องระบุ Approved Commit SHA ที่ผ่านการตรวจแล้วเท่านั้น
- ห้ามรัน `npm ci` หรือ `npm run build` ด้วยสิทธิ์ `NT AUTHORITY\SYSTEM` และห้ามรัน dependency lifecycle scripts (`--ignore-scripts`)
- การย้อนกลับ (`Rollback_Procurement.bat`) จะย้อนกลับเฉพาะ Application เท่านั้น ไม่ย้อนกลับหรือเขียนทับข้อมูลในฐานข้อมูล MariaDB
- ห้ามเปิดใช้งาน Built-in Web Updater (`BUILTIN_SYSTEM_UPDATE_ENABLED=false`) จนกว่าจะผ่านการทดสอบความปลอดภัยบนเครื่องจริงครบถ้วน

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
- Backup Root: `D:\Backups\Procurement\`

2. Directory Layout
- `BAT/`: 6 Windows Batch launchers (`Install_Procurement.bat`, `Update_Procurement.bat`, `Rollback_Procurement.bat`,
  `Backup_Procurement.bat`, `Check_Procurement.bat`, `Restart_Procurement.bat`) + `BAT/README.txt`.
- `PowerShell/`: 8 PowerShell scripts (`Install.ps1`, `Update.ps1`, `Rollback.ps1`, `Backup.ps1`, `Check.ps1`,
  `Restart.ps1`, `Restore.ps1`, `Uninstall.ps1`) + `PowerShell/README.txt`.
- `Docs/` & `docs/`: Bilingual README.txt and operational manuals including `EASY_DEPLOYMENT_KIT_GUIDE.md`.
- `src/`, `backend/`, `server.ts`, `scripts/`, `service/`: Application source code (preserving all existing UX/UI,
  business logic, BUG FIX 04 Thai UTF-8 encoding, and BUG FIX 05 Procurement Category Dropdown).

3. Server Installation & Cautions
Install the approved kit outside `App` under `D:\WebApps\Procurement\Tools\` with NTFS ACL restricted to
`Administrators` and `SYSTEM`. Never auto-approve `main`/`latest`, never run dependency lifecycle scripts as
Administrator/SYSTEM, never auto-change the database target, and never auto-rollback database records.
