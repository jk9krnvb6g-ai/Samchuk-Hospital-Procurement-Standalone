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
├── Docs\
│   ├── README.txt
│   └── EASY_DEPLOYMENT_KIT_GUIDE.md
└── README.txt
```

บนเครื่องเซิร์ฟเวอร์จริง ชุดเครื่องมือที่ผ่านการอนุมัติแล้วจะถูกเก็บไว้นอกโฟลเดอร์ `App` ที่ `D:\WebApps\Procurement\Tools\` และจำกัดสิทธิ์การแก้ไข (NTFS ACL) ให้เฉพาะ `Administrators` และ `SYSTEM` เท่านั้น

---

## 2. สรุปหน้าที่ของแต่ละไฟล์ในชุด BAT / PowerShell

| ไฟล์ BAT | สคริปต์ PowerShell | หน้าที่หลัก |
| :--- | :--- | :--- |
| `Install_Procurement.bat` | `Install.ps1` | ตรวจสอบ OS, Pinned Node.js Runtime (`v22.23.5`), Port `4102`, Database Target และใบรับรอง HTTPS ติดตั้งจาก Approved Commit โดยไม่ทับ Config/Cert เดิม ติดตั้งชุด Tools และลงทะเบียนบริการ `ProcurementStandalone` |
| `Update_Procurement.bat` | `Update.ps1` | แสดง Current Commit, Target Commit และ Changelog ให้ผู้ดูแลยืนยัน Approved Commit SHA สำรองข้อมูลและตรวจ Backup ก่อนหยุดบริการ อัปเดตแบบ In-Place (`git checkout --detach`, `npm ci --ignore-scripts`, `npm run lint`, `npm run build`), ตรวจ `node --import tsx` และสิทธิ์ `LocalService`, เริ่มบริการ และตรวจ HTTPS Health Check + Running Commit จริง พร้อม Auto-Rollback เมื่อล้มเหลว |
| `Rollback_Procurement.bat` | `Rollback.ps1` | แสดงรายการ Backup พร้อมวันที่, Commit และ DB Target ให้ผู้ดูแลเลือกและยืนยัน ตรวจความเข้ากันได้กับฐานข้อมูลปัจจุบัน สำรองสถานะปัจจุบันก่อนย้อนกลับ คืนค่าเฉพาะ Application และตรวจ Health Check |
| `Backup_Procurement.bat` | `Backup.ps1` | สำรอง Application, Config (`.env.production`), WinSW XML และ Version Metadata พร้อมตรวจ SHA-256, ตรวจ Runtime Import และจำกัดสิทธิ์ NTFS ACL |
| `Check_Procurement.bat` | `Check.ps1` | ตรวจสอบสถานะแบบ Read-Only 100% (Windows Service, Port `4102`, HTTPS, Database Connection, Database Target `TEST`/`PRODUCTION`, Running Commit และ Error Log ล่าสุดโดยปกปิด Secrets) |
| `Restart_Procurement.bat` | `Restart.ps1` | ขอการยืนยัน (`YES`) ก่อนรีสตาร์ทเฉพาะบริการ `ProcurementStandalone` และตรวจ HTTPS Health Check หลังรีสตาร์ท |

---

## 3. ขั้นตอนการนำ Easy Deployment Kit ไปติดตั้งบนเซิร์ฟเวอร์เดิม (`10.2.0.23`)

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
New-Item -ItemType Directory -Path "D:\WebApps\Procurement\Tools\Docs" -Force | Out-Null

Copy-Item -Path "D:\WebApps\Procurement\App\BAT\*" -Destination "D:\WebApps\Procurement\Tools\BAT" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\PowerShell\*" -Destination "D:\WebApps\Procurement\Tools\PowerShell" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\Docs\*" -Destination "D:\WebApps\Procurement\Tools\Docs" -Recurse -Force
Copy-Item -Path "D:\WebApps\Procurement\App\README.txt" -Destination "D:\WebApps\Procurement\Tools\README.txt" -Force

# 4. จำกัดสิทธิ์ NTFS ACL ของโฟลเดอร์ Tools ให้แก้ไขได้เฉพาะ OS Administrators และ SYSTEM เท่านั้น
icacls.exe "D:\WebApps\Procurement\Tools" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F"

# 5. ทดสอบตรวจสอบสถานะระบบแบบ Read-Only ผ่านชุดเครื่องมือ
D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat
```
