================================================================================
SAM-DEV V1.3 FINAL EDITION — ชุดสคริปต์หลัก Easy Deployment Kit (PowerShell/)
ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
================================================================================

[ภาษาไทย]

1. ภาพรวมและหลักการทำงาน
โฟลเดอร์ `PowerShell/` บรรจุสคริปต์บริหารจัดการระบบสำหรับ Windows Server 2025 (10.2.0.23:4102)
ที่ถูกเรียกใช้งานโดยไฟล์ในโฟลเดอร์ `BAT/` (หรือเรียกผ่าน PowerShell โดยตรงเมื่อจำเป็น)
ออกแบบตามมาตรฐาน SAM-DEV V1.3 FINAL EDITION (SIMPLE FIRST / KISS):
  - ใช้ Exclusive Operation Lock (`D:\WebApps\Procurement\Config\deployment-operation.lock`)
    พร้อม `ownerId` เพื่อป้องกันการรัน Install, Update, Rollback, Backup หรือ Restart ซ้อนกัน
    โดยปล่อยหรือลบ Lock ได้เฉพาะเจ้าของ Lock เท่านั้น และรองรับการเรียก `Backup.ps1` จาก `Update.ps1`/`Rollback.ps1`
    ผ่าน `-ParentLockOwnerId` โดยไม่เกิด Deadlock
  - แสดง Database Target ปัจจุบัน (`procurement_db_test` [TEST] หรือ `procurement_db` [PRODUCTION])
    อย่างชัดเจน และห้ามเปลี่ยน Database Target หรือรัน Auto-Migrate อัตโนมัติ
  - แยกขั้นตอน `npm ci --ignore-scripts`, `npm run lint`, `npm run build` และการตรวจสอบ `node --import tsx`
    ให้รันด้วยบัญชีสิทธิ์ต่ำ (`NT AUTHORITY\NetworkService` ระดับ `/RL LIMITED`) ห้ามรันด้วยสิทธิ์ `Administrator`
    หรือ `NT AUTHORITY\SYSTEM` และห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ `App` ด้วยสิทธิ์สูงโดยอัตโนมัติ
  - ตรวจสอบ `$LASTEXITCODE` ของทุกคำสั่ง Native (`git`, `node`, `npm`, `icacls`, `sc.exe`, `schtasks.exe`)
    และไม่แสดงสถานะ `SUCCESS` จนกว่าการตรวจสอบ HTTPS Health Check และ Running Commit จริงจะผ่านครบถ้วน

บนเซิร์ฟเวอร์จริง สคริปต์ชุดนี้จะถูกติดตั้งไว้ที่ `D:\WebApps\Procurement\Tools\PowerShell\`
และจำกัดสิทธิ์ NTFS ACL ให้แก้ไขได้เฉพาะ OS Administrator เท่านั้น

2. รายชื่อไฟล์ หน้าที่ พารามิเตอร์สำคัญ และข้อควรระวัง

--------------------------------------------------------------------------------
(1) Install.ps1
--------------------------------------------------------------------------------
- หน้าที่: ตรวจสอบความพร้อมของเครื่อง (OS, Pinned Node.js v22.23.5, Port 4102, ใบรับรอง HTTPS,
  ไฟล์ `.env.production`), ติดตั้งจาก Approved Commit, แยกขั้นตอน `npm ci --ignore-scripts` และ `npm run build`
  ไปรันด้วยบัญชีสิทธิ์ต่ำ (`$BuilderAccount`), ทดสอบ Runtime Import (`node --import tsx`), ตรวจ Read-Only DB Schema Audit,
  คัดลอกชุด Tools ไปยัง `D:\WebApps\Procurement\Tools\` (`BAT\`, `PowerShell\`, `docs\`) พร้อมตั้งค่า ACL,
  ลงทะเบียนบริการ `ProcurementStandalone` (WinSW) และตรวจ HTTPS Health Check
- พารามิเตอร์: `-TargetCommit <SHA>`, `-Force`, `-InstallRoot`, `-BackupRoot`, `-HostIp`, `-Port`, `-BuilderAccount`
- ข้อควรระวัง: รันซ้ำได้อย่างปลอดภัย (Safe Rerun) โดยไม่ทับ `.env.production` หรือใบรับรองเดิม

--------------------------------------------------------------------------------
(2) Update.ps1
--------------------------------------------------------------------------------
- หน้าที่: อัปเดตระบบแบบ In-Place ตามมาตรฐาน SAM-DEV V1.3:
  1) ตรวจสอบว่า Git Working Tree สะอาด (`git status --porcelain`) และดึงข้อมูล (`git fetch origin`)
  2) แสดง Current Commit, Latest Commit และ Changelog ให้ผู้ดูแลระบุและยืนยัน Approved Commit SHA
  3) เรียก `Backup.ps1 -ParentLockOwnerId` เพื่อสำรองข้อมูลและตรวจสอบความสมบูรณ์ครบทุกส่วนก่อนหยุดบริการ
  4) หยุดเฉพาะบริการ `ProcurementStandalone` และตรวจสอบว่า Stopped จริงและพอร์ต 4102 ว่างแล้วก่อนแก้ไข App
  5) สลับโค้ดด้วย `git checkout --detach <ApprovedCommit>` และตรวจ Git HEAD จริง
  6) แยกขั้นตอน `npm ci --ignore-scripts`, `npm run lint`, `npm run build`, ตรวจ `node --import tsx`
     และตรวจ Read-Only DB Audit ไปรันด้วยบัญชีสิทธิ์ต่ำ (`$BuilderAccount`, `/RL LIMITED`)
  7) รักษา `Config\.env.production` เดิม 100%, อัปเดตเฉพาะ `release_metadata.json`, ตั้งค่า ACL ให้ `NT AUTHORITY\LocalService`,
     เริ่มบริการ และตรวจ HTTPS Health Check + Running Commit จริง
  8) หากล้มเหลวในขั้นตอนใดหลังแก้ไข App จะตรวจสอบ Backup เก็บ Failed App ไว้ที่ `D:\Backups\Procurement\FailedApps\`
     และทำ Automatic Application Rollback โดยไม่ทับ `.env.production` และไม่ Rollback ฐานข้อมูลอัตโนมัติ
- พารามิเตอร์: `-TargetCommit <ApprovedSHA>`, `-CheckOnly`, `-DryRun`, `-Force`, `-BuilderAccount`
- ข้อควรระวัง: ห้ามระบุ `main` หรือ `latest` เป็นค่า `-TargetCommit` ต้องใช้เลข Commit SHA 7-40 ตัวอักษรเท่านั้น

--------------------------------------------------------------------------------
(3) Rollback.ps1
--------------------------------------------------------------------------------
- หน้าที่: แสดงรายการชุดสำรองข้อมูลที่ผ่านการตรวจสอบใน `D:\Backups\Procurement\Releases\` พร้อมวันที่,
  Commit และ DB Target ให้ผู้ดูแลเลือกและยืนยัน ตรวจสอบความสมบูรณ์ของ Backup (SHA-256, Git Commit,
  Dependencies, TSX Runtime Import, Frontend Assets และ DB Compatibility) ก่อนหยุดบริการ สำรองสถานะปัจจุบันก่อนย้อนกลับ
  ตรวจผล Stop Service เก็บ App เดิมไว้ที่ `D:\Backups\Procurement\FailedApps\` คืนค่าเฉพาะ Application
  (รักษา `.env.production` ปัจจุบัน 100%) แล้วเริ่มบริการและตรวจ Health Check
- พารามิเตอร์: `-BackupDirectory <Path>`, `-TargetCommit <SHA>`, `-Force`
- ข้อควรระวัง: ย้อนกลับเฉพาะ Application เท่านั้น ห้ามนำ `.env.production` เก่ามาทับ Config ปัจจุบัน และห้ามย้อนกลับฐานข้อมูลอัตโนมัติ

--------------------------------------------------------------------------------
(4) Backup.ps1
--------------------------------------------------------------------------------
- หน้าที่: จำกัดสิทธิ์ NTFS ACL บนโฟลเดอร์สำรองข้อมูล *ก่อน* คัดลอกไฟล์ความลับ (`.env.production`) สำรอง `App\`, `.git\`,
  `Config\`, `node_modules\`, `Service\` และสร้าง `backup_manifest.json` / `release_metadata.json` พร้อม SHA-256 Checksum
  และตรวจสอบความสมบูรณ์ครบทุกส่วน
- พารามิเตอร์: `-InstallRoot`, `-BackupRoot`, `-ParentLockOwnerId`, `-PassThruPath`

--------------------------------------------------------------------------------
(5) Check.ps1
--------------------------------------------------------------------------------
- หน้าที่: ตรวจสอบสถานะระบบแบบ Read-Only 100% (Database Target `TEST`/`PRODUCTION`, Git Commit บนดิสก์,
  ใบรับรอง HTTPS, สถานะบริการ `ProcurementStandalone`, Port 4102, `/health/live`, `/health/ready`,
  `/health/version`, Frontend Assets, Operation Lock และ Error Log ล่าสุดที่ปกปิด Secrets แล้ว)
- พารามิเตอร์: `-ExpectedCommit <SHA>`, `-RunOfflineDbAudit`

--------------------------------------------------------------------------------
(6) Restart.ps1
--------------------------------------------------------------------------------
- หน้าที่: ขอคำยืนยัน (`YES`) ก่อนรีสตาร์ทเฉพาะบริการ `ProcurementStandalone` และตรวจสอบ HTTPS Health Check หลังรีสตาร์ท
- พารามิเตอร์: `-Force`

--------------------------------------------------------------------------------
(7) Restore.ps1 และ (8) Uninstall.ps1
--------------------------------------------------------------------------------
- `Restore.ps1`: สคริปต์กู้คืนระบบตามมาตรฐาน V1.1/V1.2 โดยเชื่อมต่อไปยังกลไกตรวจสอบและย้อนกลับของ `Rollback.ps1`
- `Uninstall.ps1`: ถอนการลงทะเบียนเฉพาะบริการ `ProcurementStandalone` และ Scheduled Task โดยไม่ลบฐานข้อมูล,
  `Config\`, `Certs\` หรือ `Backups\`

================================================================================
[ENGLISH]

1. Overview and Core Safeguards
The `PowerShell/` folder contains the administrator-approved maintenance scripts invoked by `BAT/`.
Designed under SAM-DEV V1.3 FINAL EDITION:
  - Enforces an exclusive file lock (`Config\deployment-operation.lock`) to prevent concurrent install,
    update, rollback, or restart jobs.
  - Clearly displays the active Database Target (`TEST` vs `PRODUCTION`) without exposing passwords,
    and never automatically changes DB target or runs schema migrations.
  - Blocks execution of `npm ci` / `npm run build` under `NT AUTHORITY\SYSTEM` and always uses
    `--ignore-scripts` so dependency lifecycle scripts never run with elevated privileges.
  - Verifies `$LASTEXITCODE` on every native command and only reports `SUCCESS` after trusted HTTPS
    health and running commit checks pass.

2. Script Summary
- `Install.ps1`: First installation & safe rerun; provisions `D:\WebApps\Procurement\Tools` with admin-only ACLs.
- `Update.ps1`: In-place update to an exact confirmed Approved Commit SHA with verified pre-update backup,
  low-privilege lockfile install/build, TSX import check, `LocalService` ACL check, and automatic application rollback.
- `Rollback.ps1`: Interactive/targeted application-only rollback from verified backups with DB compatibility check.
- `Backup.ps1`: Full Application + Config + Version metadata backup with SHA-256 manifest and strict NTFS ACLs.
- `Check.ps1`: 100% read-only inspection of service, Port 4102, trusted HTTPS, DB connection/target, commit, and sanitized error logs.
- `Restart.ps1`: Confirmed restart of `ProcurementStandalone` only, followed by HTTPS health verification.
- `Restore.ps1` & `Uninstall.ps1`: V1.1/V1.2 compatible application restore wrapper and non-destructive service uninstaller.
