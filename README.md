# ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)
**Production Hardening V1.0 — Single-Port HTTPS Enterprise Edition**

ระบบสารสนเทศเพื่อการบริหารจัดการทะเบียนคุมการจัดซื้อ (`PO`) การจัดจ้าง (`HO`) และทะเบียนคุมเอกสารอื่นๆ (`OTHER`) สำหรับโรงพยาบาลสามชุก จังหวัดสุพรรณบุรี ออกแบบในรูปแบบ **Standalone Full-Stack Application** รองรับการรันบน **Windows Server 2025 Standard (`10.2.0.23`)** เชื่อมต่อฐานข้อมูล **MySQL / MariaDB (`10.1.0.201:3306`)** ผ่านพอร์ต HTTPS เดียว (`4102`)

---

## 1. ข้อมูลจำเพาะของระบบ (Production Environment Summary)

| รายการ | ค่ามาตรฐาน Production |
| :--- | :--- |
| **Application Server** | `10.2.0.23` (Windows Server 2025 Standard) |
| **Database Server** | `10.1.0.201:3306` (MySQL / MariaDB — `samchuk_procurement`) |
| **Single-Port HTTPS** | Port `4102` (TLS 1.2 / 1.3) |
| **Frontend URL** | `https://10.2.0.23:4102/Procurement/` |
| **Backend API Base URL** | `https://10.2.0.23:4102/api/Procurement/` |
| **Health Probes** | `/api/Procurement/health/live`, `/health/ready`, `/health/version` |
| **Windows Service Name** | `ProcurementStandalone` (*Samchuk Hospital Procurement Standalone*) |
| **Installation Root** | `D:\WebApps\Procurement\` (`App\`, `Config\`, `Certs\`, `Logs\`, `Service\`) |
| **Backup Root** | `D:\Backups\Procurement\` (`Application\`, `Database\`, `Releases\`) |

---

## 2. สารบัญเอกสารคู่มือระบบฉบับสมบูรณ์ (`/docs/`)

เอกสารทั้งหมดจัดทำเป็นภาษาไทยแยกตามหมวดหมู่การติดตั้ง ความปลอดภัย และการดูแลรักษาระบบครบทั้ง 14 ฉบับ:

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

## 3. คำสั่งสำคัญสำหรับการดูแลระบบ

```powershell
# 1. ตรวจสอบโครงสร้างฐานข้อมูล MySQL (Read-Only 100%)
npm run db:audit

# 2. ตรวจสอบคำสั่ง Migration (Dry-Run) และสั่งรันจริงเมื่ออนุมัติ
npm run db:migrate
npm run db:migrate -- --approve-migrations

# 3. รันชุดทดสอบอัตโนมัติ (45 Regression & Security Test Cases)
npm test

# 4. ตรวจสอบใบรับรอง HTTPS และสุขภาพของระบบ
powershell -ExecutionPolicy Bypass -File .\scripts\check-certificate.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\check-health.ps1

# 5. อัปเดตระบบแบบคลิกเดียวพร้อมระบบย้อนกลับอัตโนมัติ (One-Click Deploy)
.\Deploy_Procurement.bat
```
