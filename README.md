# ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
**Production Hardening V1.0 — SAM-DEV V1.3 Final Edition (Single-Port HTTPS Enterprise Edition)**

ระบบสารสนเทศเพื่อการบริหารจัดการทะเบียนคุมการจัดซื้อ (`PO`) การจัดจ้าง (`HO`) และทะเบียนคุมเอกสารอื่นๆ (`OTHER`) สำหรับโรงพยาบาลสามชุก จังหวัดสุพรรณบุรี ออกแบบในรูปแบบ **Standalone Full-Stack Application** รองรับการรันบน **Windows Server 2025 Standard (`10.2.0.23`)** เชื่อมต่อฐานข้อมูล **MySQL / MariaDB (`10.1.0.201:3306`)** ผ่านพอร์ต HTTPS เดียว (`4102`) และมาพร้อม **SAM-DEV V1.3 Easy Deployment Kit** สำหรับติดตั้ง อัปเดต ย้อนกลับ สำรองข้อมูล และตรวจสอบระบบผ่านไฟล์ `.bat` และ PowerShell

---

## 1. ข้อมูลจำเพาะของระบบ (Production Environment Summary)

| รายการ | ค่ามาตรฐาน Production |
| :--- | :--- |
| **Application Server** | `10.2.0.23` (Windows Server 2025 Standard) |
| **Database Server** | `10.1.0.201:3306` (MariaDB 10.11 — `procurement_db_test` / `samchuk_procurement`) |
| **Single-Port HTTPS** | Port `4102` (TLS 1.2 / 1.3) |
| **Frontend URL** | `https://10.2.0.23:4102/Procurement/` |
| **Backend API Base URL** | `https://10.2.0.23:4102/api/Procurement/` |
| **Health Probes** | `/api/Procurement/health/live`, `/health/ready`, `/health/version` |
| **Windows Service Name** | `ProcurementStandalone` (*Samchuk Hospital Procurement Standalone*) |
| **Service Account** | `NT AUTHORITY\LocalService` (Least-Privilege) |
| **Pinned Node.js Runtime** | `D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe` |
| **Installation Root** | `D:\WebApps\Procurement\` (`App\`, `Config\`, `Certs\`, `Logs\`, `Service\`, `Runtime\`, `Tools\`) |
| **Easy Deployment Kit (Server)** | `D:\WebApps\Procurement\Tools\` (`BAT\`, `PowerShell\`, `docs\`) |
| **Backup Root** | `D:\Backups\Procurement\` (`Application\`, `Database\`, `Releases\`, `FailedApps\`) |

---

## 2. โครงสร้างชุดเครื่องมือ SAM-DEV V1.3 Easy Deployment Kit

เอกสารแบบสองภาษา (ไทยและอังกฤษ — `README.txt`) มีอยู่ในทุกโฟลเดอร์สำคัญ:

- **`/README.txt`** — คู่มือภาพรวมระบบ โครงสร้างโฟลเดอร์ และวิธีใช้งาน Easy Deployment Kit (TH/EN)
- **`/BAT/`** — ไฟล์ `.bat` สำหรับผู้ดูแลระบบคลิกขวา **Run as administrator** (ใช้ Relative Path `%~dp0..\PowerShell\...` และส่งคืน `%ERRORLEVEL%`):
  - `Install_Procurement.bat` — ติดตั้งหรือซ่อมแซมระบบและ Windows Service (แยกขั้นตอน Build ด้วยบัญชีสิทธิ์ต่ำ)
  - `Update_Procurement.bat` — อัปเดตระบบแบบ In-Place Update ด้วยบัญชีสิทธิ์ต่ำ พร้อมสำรองและตรวจสอบข้อมูลก่อนหยุดบริการ และ Auto-Rollback (ที่เก็บ Failed App และไม่ทับ Config ปัจจุบัน) เมื่อไม่ผ่าน Health Check
  - `Rollback_Procurement.bat` — ย้อนกลับเฉพาะส่วน Application (`App`) ไปยังชุดสำรองข้อมูลที่ตรวจสอบแล้ว (เก็บ Failed App ไว้ตรวจสอบ รักษา `.env.production` ปัจจุบัน และไม่ย้อนกลับฐานข้อมูลอัตโนมัติ)
  - `Backup_Procurement.bat` — จำกัดสิทธิ์ NTFS ACL ก่อนคัดลอก Secrets สำรองข้อมูล Application + `.git` + Config + `node_modules` พร้อมไฟล์ `.sha256` และ `backup_manifest.json`
  - `Check_Procurement.bat` — ตรวจสอบสุขภาพระบบแบบ Read-Only 100% (Service, Port `4102`, Certificate, Database, Thai UTF-8 `utf8mb4`, Health API, Operation Lock)
  - `Restart_Procurement.bat` — รีสตาร์ทเฉพาะ Service `ProcurementStandalone` พร้อมตรวจ Health Check
  - `README.txt` — คู่มือการใช้งานไฟล์ `.bat` (TH/EN)
- **`/PowerShell/`** — สคริปต์ PowerShell หลักที่ทำงานเบื้องหลัง (`Install.ps1`, `Update.ps1`, `Rollback.ps1`, `Backup.ps1`, `Check.ps1`, `Restart.ps1`, `Restore.ps1`, `Uninstall.ps1`, `README.txt`)
- **`/docs/`** — โฟลเดอร์เอกสารคู่มือระบบ (`docs/README.txt`, `docs/EASY_DEPLOYMENT_KIT_GUIDE.md` และคู่มือสถาปัตยกรรม 14 ฉบับใน `/docs/`)

---

## 3. สารบัญเอกสารคู่มือระบบฉบับสมบูรณ์ (`/docs/`)

- [00. คู่มือชุดเครื่องมือ SAM-DEV V1.3 Easy Deployment Kit](./docs/EASY_DEPLOYMENT_KIT_GUIDE.md)
1. [01. สถาปัตยกรรมระบบ (System Architecture)](./docs/01_ARCHITECTURE.md)
2. [02. คู่มือการติดตั้งบน Windows Server 2025 (Installation Guide)](./docs/02_INSTALLATION_WINDOWS_SERVER.md)
3. [03. การกำหนดค่าสภาพแวดล้อม (Environment Configuration Guide)](./docs/03_ENV_CONFIGURATION.md)
4. [04. ความเข้ากันได้และการตรวจสอบโครงสร้างฐานข้อมูล (Database Compatibility & Schema Audit)](./docs/04_DATABASE_COMPATIBILITY.md)
5. [05. การตั้งค่าใบรับรองความปลอดภัย HTTPS (HTTPS Certificate Guide)](./docs/05_HTTPS_CERTIFICATE.md)
6. [06. การจัดการ Windows Service (Windows Service Management)](./docs/06_WINDOWS_SERVICE.md)
7. [07. คู่มือการอัปเดตระบบแบบคลิกเดียวและย้อนกลับอัตโนมัติ (One-Click Deployment & Auto-Rollback)](./docs/07_ONE_CLICK_DEPLOYMENT.md)
8. [08. การสำรองและกู้คืนข้อมูล (Backup and Restore Guide)](./docs/08_BACKUP_AND_RESTORE.md)
9. [09. คู่มือการแก้ไขปัญหา (Troubleshooting Guide)](./docs/09_TROUBLESHOOTING.md)
10. [10. แนวทางปฏิบัติและมาตรการความปลอดภัย (Security Guidelines)](./docs/10_SECURITY_GUIDELINES.md)
11. [11. การติดตามสถานะและตรวจสอบสุขภาพระบบ (Application Monitoring & Logging)](./docs/11_APPLICATION_MONITORING.md)
12. [12. คู่มือการย้ายระบบจากเซิร์ฟเวอร์เดิมสู่ Production ใหม่ (Migration Guide)](./docs/12_MIGRATION_FROM_OLD_SERVER.md)
13. [13. รายการตรวจรับระบบก่อนขึ้นใช้งานจริง (Production Acceptance Checklist)](./docs/13_PRODUCTION_ACCEPTANCE_CHECKLIST.md)
14. [14. บันทึกการเปลี่ยนแปลง (CHANGELOG — Production Hardening V1.0)](./docs/14_CHANGELOG.md)

---

## 4. คำสั่งสำคัญสำหรับการดูแลระบบ

```powershell
# 1. ตรวจสอบสุขภาพระบบแบบครบวงจร (Read-Only 100%)
D:\WebApps\Procurement\Tools\BAT\Check_Procurement.bat

# 2. สำรองข้อมูลระบบและฐานข้อมูลก่อนดำเนินการสำคัญ
D:\WebApps\Procurement\Tools\BAT\Backup_Procurement.bat

# 3. อัปเดตระบบด้วย SAM-DEV V1.3 In-Place Update พร้อม Auto-Rollback
D:\WebApps\Procurement\Tools\BAT\Update_Procurement.bat

# 4. ย้อนกลับ Application ไปยัง Snapshot ล่าสุด (เมื่อต้องการ Rollback)
D:\WebApps\Procurement\Tools\BAT\Rollback_Procurement.bat

# 5. รีสตาร์ทเฉพาะ Service ProcurementStandalone พร้อมตรวจ Health Check
D:\WebApps\Procurement\Tools\BAT\Restart_Procurement.bat

# 6. รันชุดทดสอบอัตโนมัติและตรวจสอบโครงสร้างฐานข้อมูล
npm test
npm run db:audit
```

