# คู่มือการใช้งาน Easy Deployment Kit (SAM-DEV V1.3 FINAL EDITION)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)**

---

## 1. โครงสร้างชุดเครื่องมือ Easy Deployment Kit

ชุดเครื่องมือถูกออกแบบตามหลัก **SIMPLE FIRST / KISS** ของมาตรฐาน **SAM-DEV V1.3 FINAL EDITION** เพื่อให้ผู้ดูแลระบบ Windows Server 2025 (`10.2.0.23:4102`) สามารถติดตั้ง อัปเดต ย้อนกลับ สำรองข้อมูล ตรวจสอบสถานะ และรีสตาร์ทบริการ `ProcurementStandalone` ได้ผ่านไฟล์ `.bat` ที่เรียกสคริปต์ PowerShell เบื้องหลังโดยใช้ Relative Path (`"%~dp0..\PowerShell\<Script>.ps1"`):

```text
D:\WebApps\Procurement\Tools\
├── BAT\
│   ├── Install_Procurement.bat
│   ├── Update_Procurement.bat
│   ├── Rollback_Procurement.bat
│   ├── Backup_Procurement.bat
│   ├── Check_Procurement.bat
│   ├── Restart_Procurement.bat
│   └── README.txt
├── PowerShell\
│   ├── Install.ps1
│   ├── Update.ps1
│   ├── Rollback.ps1
│   ├── Backup.ps1
│   ├── Check.ps1
│   ├── Restart.ps1
│   ├── Restore.ps1
│   ├── Uninstall.ps1
│   └── README.txt
├── docs\
│   ├── README.txt
│   ├── EASY_DEPLOYMENT_KIT_GUIDE.md
│   └── 01_ARCHITECTURE.md ... 14_CHANGELOG.md
└── README.txt
```

บนเครื่องเซิร์ฟเวอร์จริง ชุดเครื่องมือที่ผ่านการอนุมัติแล้วจะถูกเก็บไว้นอกโฟลเดอร์ `App` ที่ `D:\WebApps\Procurement\Tools\` และจำกัดสิทธิ์การแก้ไข (NTFS ACL) ให้เฉพาะ `Administrators` และ `SYSTEM` เท่านั้น

---

## 2. มาตรการความปลอดภัยหลัก (P0-01 ถึง P0-04 และ P1-01 ถึง P1-02)

1. **P0-01 Privilege Separation (การแยกสิทธิ์ Build และห้ามรันสคริปต์จาก App ด้วยสิทธิ์สูง)**:
   - `Install.ps1` และ `Update.ps1` แยกขั้นตอน `npm ci --ignore-scripts`, `npm run lint`, `npm run build` และการตรวจสอบ `node --import tsx` ให้รันภายใต้บัญชีสิทธิ์ต่ำ (`NT AUTHORITY\NetworkService` ระดับ `/RL LIMITED`) ผ่าน Worker ที่อยู่นอก `App` (`D:\WebApps\Procurement\Tools\PowerShell\`)
   - ห้ามรัน `npm` หรือ dependency scripts ด้วยสิทธิ์ `Administrator` หรือ `NT AUTHORITY\SYSTEM` โดยเด็ดขาด
   - สิทธิ์สูง (`Administrator`) ใช้เฉพาะการจัดการ Windows Service, การตั้งค่า NTFS ACL และการสลับไฟล์ Activation เท่านั้น
   - ห้ามเรียกใช้สคริปต์ PowerShell ใดๆ จากโฟลเดอร์ `D:\WebApps\Procurement\App\scripts\` ด้วยสิทธิ์สูงโดยอัตโนมัติ
2. **P0-02 Preserve Production Config (การรักษา Config ปัจจุบันเสมอ)**:
   - ทั้ง Manual Rollback (`Rollback.ps1` / `Restore.ps1`) และ Automatic Rollback (`Update.ps1`) ห้ามนำ `.env.production` หรือใบรับรอง HTTPS เก่าจากชุดสำรองข้อมูลกลับมาทับ Config ปัจจุบันโดยเด็ดขาด
   - รักษา Database Target (`procurement_db_test` หรือ `procurement_db`), Credentials, HTTPS Certificate และ Safety Flags (`AUTO_MIGRATE=false`, `BUILTIN_SYSTEM_UPDATE_ENABLED=false`) เดิมทั้งหมด
   - ปรับเฉพาะ `release_metadata.json` ให้ตรงกับ Commit ที่รันจริง และไม่ Rollback ฐานข้อมูลอัตโนมัติ
3. **P0-03 Safe Application Rollback (การย้อนกลับอย่างปลอดภัยและเก็บ Failed App)**:
   - ตรวจสอบความสมบูรณ์ของ Backup (Manifest, SHA-256, Git Commit, Dependencies `node_modules`, TSX Runtime Import และ Frontend Assets `dist/index.html` + `dist/assets/*`) ให้ผ่านครบถ้วนก่อนหยุดบริการหรือแก้ไข `App`
   - ตรวจสอบว่าบริการ `ProcurementStandalone` หยุดทำงานจริง (`STOPPED`) และปล่อยพอร์ต `4102` แล้วก่อนแก้ไข `App`
   - เก็บโฟลเดอร์ `App` ที่ล้มเหลวไว้ที่ `D:\Backups\Procurement\FailedApps\FailedApp_<Timestamp>_<Commit>` เพื่อการตรวจสอบย้อนหลัง (Forensics) ก่อนกู้คืนจาก Backup
4. **P0-04 Operation Lock (การล็อกป้องกันการทำงานชนกันอย่างปลอดภัย)**:
   - `Install.ps1`, `Update.ps1`, `Rollback.ps1`, `Backup.ps1` และ `Restart.ps1` ใช้ไฟล์ล็อก `D:\WebApps\Procurement\Config\deployment-operation.lock` พร้อมรหัสเจ้าของ (`ownerId` และ `pid`)
   - ลบหรือปล่อย Lock ได้เฉพาะโปรเซสที่เป็นเจ้าของ Lock เท่านั้น หากพบ Lock ค้างจะแจ้งข้อมูลเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock ของโปรเซสอื่นอัตโนมัติ
   - รองรับการเรียก `Backup.ps1` จากภายใน `Update.ps1` และ `Rollback.ps1` ผ่าน `-ParentLockOwnerId` โดยไม่เกิด Deadlock
5. **P1-01 Folder Organization & P1-02 Backup Verification**:
   - รวมโฟลเดอร์เอกสารไว้ที่ `docs/` เพียงโฟลเดอร์เดียว
   - `Backup.ps1` จำกัดสิทธิ์ NTFS ACL ของโฟลเดอร์สำรองข้อมูลให้เฉพาะ `SYSTEM` และ `Administrators` **ก่อน** คัดลอกไฟล์ `.env.production` และตรวจสอบทั้ง Application, `.git`, `Config`, `node_modules` และ `$LASTEXITCODE` ของทุกคำสั่ง

---

## 3. สรุปหน้าที่ของแต่ละไฟล์ในชุด BAT / PowerShell

| ไฟล์ BAT | สคริปต์ PowerShell | หน้าที่หลัก |
| :--- | :--- | :--- |
| `Install_Procurement.bat` | `Install.ps1` | ตรวจสอบ OS, Pinned Node.js Runtime (`v22.23.5`), Port `4102`, Database Target และใบรับรอง HTTPS ติดตั้งจาก Approved Commit ด้วย Low-Privilege Build Worker โดยไม่ทับ Config/Cert เดิม ติดตั้งชุด Tools และลงทะเบียนบริการ `ProcurementStandalone` |
| `Update_Procurement.bat` | `Update.ps1` | แสดง Current Commit, Target Commit และ Changelog ให้ผู้ดูแลยืนยัน Approved Commit SHA สำรองข้อมูลและตรวจ Backup ก่อนหยุดบริการ อัปเดตแบบ In-Place ด้วย Low-Privilege Build Worker, ตรวจ `node --import tsx` และสิทธิ์ `LocalService`, เริ่มบริการ และตรวจ HTTPS Health Check + Running Commit จริง พร้อม Auto-Rollback (ที่เก็บ Failed App และไม่ทับ Config) เมื่อล้มเหลว |
| `Rollback_Procurement.bat` | `Rollback.ps1` | แสดงรายการ Backup พร้อมวันที่, Commit และ DB Target ให้ผู้ดูแลเลือกและยืนยัน ตรวจความสมบูรณ์ของ Backup ก่อนหยุดบริการ เก็บ Failed App ไว้ตรวจสอบ คืนค่าเฉพาะ Application (ไม่ทับ `.env.production` และไม่ย้อนกลับฐานข้อมูล) และตรวจ Health Check |
| `Backup_Procurement.bat` | `Backup.ps1` | จำกัดสิทธิ์ NTFS ACL บนโฟลเดอร์สำรองก่อนคัดลอก Secrets สำรอง Application, `.git`, Config (`.env.production`), `node_modules`, WinSW XML และ Version Metadata พร้อมตรวจ SHA-256 และ TSX Runtime Import |
| `Check_Procurement.bat` | `Check.ps1` | ตรวจสอบสถานะแบบ Read-Only 100% (Windows Service, Port `4102`, HTTPS, Database Connection, Database Target `TEST`/`PRODUCTION`, Running Commit, Operation Lock และ Error Log ล่าสุดโดยปกปิด Secrets) |
| `Restart_Procurement.bat` | `Restart.ps1` | ขอการยืนยัน (`YES`) ก่อนรีสตาร์ทเฉพาะบริการ `ProcurementStandalone` และตรวจ HTTPS Health Check หลังรีสตาร์ท |

---

## 4. ขั้นตอนการนำ Easy Deployment Kit ไปติดตั้งบนเซิร์ฟเวอร์เดิม (`10.2.0.23`)

รันคำสั่งต่อไปนี้ใน **PowerShell (Run as Administrator)** บนเครื่อง `10.2.0.23`:

```powershell
# 1. ดึงโค้ดชุดที่มี Easy Deployment Kit (SAM-DEV V1.3) เข้าสู่โฟลเดอร์ App
cd D:\WebApps\Procurement\App
git status --porcelain
git fetch origin

# 2. ตรวจสอบและสลับไปยัง Approved Commit ที่ต้องการ
$ApprovedCommit = "<ระบุ_APPROVED_COMMIT_SHA>"
git checkout --detach $ApprovedCommit

# 3. สร้างโฟลเดอร์ D:\WebApps\Procurement\Tools ภายนอก App และคัดลอกชุดเครื่องมือที่ผ่านการตรวจแล้ว
New-Item -ItemType Directory -Path "D:\WebApps\Procurement\Tools\BAT" -Force | Out-Null
New-Item -ItemType Directory -Path "D:\WebApps\Procurement\Tools\PowerShell" -Force | Out-Null
New-Item -ItemType Directory -Path "D:\WebApps\Procurement\Tools\docs" -Force | Out-Null

Copy-Item -Path "D:\WebApps\Procurement\App\BAT\*" -Destination "D:\WebApps\Procurement\Tools\BAT" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\PowerShell\*" -Destination "D:\WebApps\Procurement\Tools\PowerShell" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\docs\*" -Destination "D:\WebApps\Procurement\Tools\docs" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\README.txt" -Destination "D:\WebApps\Procurement\Tools\README.txt" -Force

# 4. จำกัดสิทธิ์ NTFS ACL ของโฟลเดอร์ Tools ให้แก้ไขได้เฉพาะ OS Administrators และ SYSTEM เท่านั้น
icacls.exe "D:\WebApps\Procurement\Tools" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F"

# 5. ทดสอบตรวจสอบสถานะระบบแบบ Read-Only ผ่านชุดเครื่องมือ
D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat
```
