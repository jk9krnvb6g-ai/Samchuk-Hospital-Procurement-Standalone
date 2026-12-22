# 07. คู่มือการอัปเดตระบบแบบคลิกเดียวและย้อนกลับอัตโนมัติ (One-Click Deployment & Auto-Rollback)

## 1. ภาพรวมกระบวนการอัปเดต (8-Step Safe Deployment Pipeline)

ไฟล์ `Deploy_Procurement.bat` และ `deployment/Deploy_Procurement.ps1` ทำหน้าที่อัปเดตระบบบนเครื่อง `10.2.0.23` อย่างปลอดภัยผ่าน 8 ขั้นตอนอัตโนมัติ:

1. **Pre-Flight Checks**:
   - ตรวจสอบสิทธิ์ Administrator, เวอร์ชัน Node.js/NPM
   - ตรวจสอบว่า Git Working Tree สะอาด (ไม่มีไฟล์แก้ไขค้างไว้)
   - ตรวจสอบไฟล์ `D:\WebApps\Procurement\Config\.env.production` และใบรับรอง HTTPS (`check-certificate.ps1`)
2. **Pre-Deploy Snapshot Backup**:
   - สำรองโฟลเดอร์ `dist`, `backend`, `src`, `package.json`, `package-lock.json` และ `.env.production` ไปยัง `D:\Backups\Procurement\Application\pre_deploy_YYYYMMDD_HHMMSS\`
   - บันทึกหมายเลข Git Commit ปัจจุบันไว้ใน `previous_commit.txt`
3. **Fetch & Fast-Forward Pull**:
   - ดึงโค้ดล่าสุดจาก GitHub (`git fetch origin main` และ `git merge --ff-only origin/main`) โดยไม่ใช้คำสั่งทำลายข้อมูล (`git reset --hard` หรือ `git clean -fd`)
4. **Install Dependencies**:
   - รัน `npm ci` เพื่อติดตั้งแพ็กเกจให้ตรงตาม `package-lock.json`
5. **Read-Only Database Compatibility Audit**:
   - รัน `npm run db:audit` เพื่อตรวจสอบว่าฐานข้อมูล MySQL (`10.1.0.201:3306`) มีตารางและคอลัมน์ครบถ้วนก่อนเริ่ม Build
6. **Build & Type-Check**:
   - รัน `npm run lint` และ `npm run build` และตรวจสอบว่ามีไฟล์ `dist/index.html`
7. **Controlled Service Restart**:
   - รีสตาร์ทเฉพาะ Windows Service `ProcurementStandalone` (ไม่กระทบ Service อื่นบนเซิร์ฟเวอร์)
8. **Post-Deploy Health Verification**:
   - ตรวจสอบ `/api/Procurement/health/live`, `/api/Procurement/health/ready`, `/api/Procurement/health/version` และหน้าเว็บ `https://10.2.0.23:4102/Procurement/`

---

## 2. ชุดเครื่องมือมาตรฐาน SAM-DEV V1.3 Easy Deployment Kit (`BAT/` & `PowerShell/`)

ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION** ระบบได้จัดเตรียมชุดเครื่องมือติดตั้ง อัปเดต ย้อนกลับ สำรองข้อมูล และตรวจสอบสถานะไว้ในโฟลเดอร์ `BAT\`, `PowerShell\` และ `docs\` ซึ่งจะถูกคัดลอกไปเก็บไว้นอกโฟลเดอร์ `App` ที่ `D:\WebApps\Procurement\Tools\`:

- `D:\WebApps\Procurement\Tools\BAT\Install_Procurement.bat` -> เรียก `..\PowerShell\Install.ps1`
- `D:\WebApps\Procurement\Tools\BAT\Update_Procurement.bat` -> เรียก `..\PowerShell\Update.ps1` (อัปเดตแบบ In-Place Update `git fetch` + `git checkout --detach` + Low-Privilege `npm ci --ignore-scripts` & `npm run build` + `tsx` check + `icacls` `NT AUTHORITY\LocalService` + Auto-Rollback ที่เก็บ Failed App และไม่ทับ Config ปัจจุบัน)
- `D:\WebApps\Procurement\Tools\BAT\Rollback_Procurement.bat` -> เรียก `..\PowerShell\Rollback.ps1` (ตรวจสอบ Backup ก่อนหยุดบริการ เก็บ Failed App ไว้ตรวจสอบ ย้อนกลับเฉพาะ Application โดยไม่ทับ `.env.production` และไม่ย้อนกลับฐานข้อมูลอัตโนมัติ)
- `D:\WebApps\Procurement\Tools\BAT\Backup_Procurement.bat` -> เรียก `..\PowerShell\Backup.ps1` (จำกัด ACL ก่อนคัดลอก Secrets และตรวจความสมบูรณ์ของ App, `.git`, Config และ `node_modules`)
- `D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat` -> เรียก `..\PowerShell\Check.ps1` (Read-Only 100%)
- `D:\WebApps\Procurement\Tools\BAT\Restart_Procurement.bat` -> เรียก `..\PowerShell\Restart.ps1`

ดูรายละเอียดฉบับเต็มได้ที่ `docs/EASY_DEPLOYMENT_KIT_GUIDE.md` และ `README.txt`

---

## 3. วิธีใช้งาน One-Click Deployment

คลิกขวาที่ไฟล์ `D:\WebApps\Procurement\Tools\BAT\Update_Procurement.bat` (หรือ `D:\WebApps\Procurement\App\Deploy_Procurement.bat`) แล้วเลือก **Run as administrator** หรือรันผ่าน PowerShell:

```powershell
D:\WebApps\Procurement\Tools\BAT\Update_Procurement.bat
```

ตัวเลือกเพิ่มเติมเมื่อรันผ่าน `PowerShell\Update.ps1` หรือ `deployment\Deploy_Procurement.ps1`:
- อัปเดตไปยัง Approved Commit หรือ Branch ที่ระบุ:
  ```powershell
  powershell -ExecutionPolicy Bypass -File D:\WebApps\Procurement\Tools\PowerShell\Update.ps1 -ApprovedCommit "origin/main"
  ```
- สร้างและอัปเดตจากโค้ดในเครื่องโดยไม่ดึงจาก Git (กรณีทดสอบออฟไลน์):
  ```powershell
  powershell -ExecutionPolicy Bypass -File D:\WebApps\Procurement\Tools\PowerShell\Update.ps1 -SkipGitFetch
  ```

---

## 4. กลไกการย้อนกลับอัตโนมัติ (Automatic Rollback)

หากขั้นตอนการอัปเดตเกิดข้อผิดพลาด หรือ Health Check หลังรีสตาร์ทไม่ผ่าน (`HTTP 503` หรือพอร์ต `4102` ไม่ตอบสนอง):
1. สคริปต์จะหยุดบริการ `ProcurementStandalone` ชั่วคราว
2. คืนค่าโฟลเดอร์ `dist`, `backend`, `src` และไฟล์ `package*.json` จาก Snapshot ล่าสุดใน `D:\Backups\Procurement\Application\pre_deploy_*\` (และย้อนกลับ Git Commit เดิม)
3. เริ่มต้นบริการ `ProcurementStandalone` ใหม่และตรวจสอบ `/health/ready` ซ้ำเพื่อให้ระบบกลับมาใช้งานได้ทันที

