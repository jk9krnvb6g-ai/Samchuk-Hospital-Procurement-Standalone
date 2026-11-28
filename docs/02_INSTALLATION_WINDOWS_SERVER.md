# 02. คู่มือการติดตั้งบน Windows Server 2025 (Installation Guide)

## 1. ข้อมูลสภาพแวดล้อมเป้าหมาย (Target Server Specification)

- **ระบบปฏิบัติการ**: Windows Server 2025 Standard
- **Application Server IP**: `10.2.0.23`
- **Database Server IP**: `10.1.0.201` (Port `3306` — MySQL / MariaDB)
- **Node.js Runtime**: `v26.13.1` (รองรับ `>=20.0.0`) / NPM `11.20.0`
- **HTTPS Port**: `4102`
- **Frontend URL**: `https://10.2.0.23:4102/Procurement/`
- **API Base URL**: `https://10.2.0.23:4102/api/Procurement/`

---

## 2. การเตรียมโครงสร้างโฟลเดอร์บนเครื่องแม่ข่าย

เปิด **PowerShell (Run as Administrator)** บนเครื่อง `10.2.0.23` แล้วรันคำสั่งสร้างโฟลเดอร์มาตรฐาน:

```powershell
New-Item -ItemType Directory -Force -Path "D:\WebApps\Procurement\App"
New-Item -ItemType Directory -Force -Path "D:\WebApps\Procurement\Config"
New-Item -ItemType Directory -Force -Path "D:\WebApps\Procurement\Certs"
New-Item -ItemType Directory -Force -Path "D:\WebApps\Procurement\Logs"
New-Item -ItemType Directory -Force -Path "D:\WebApps\Procurement\Service"
New-Item -ItemType Directory -Force -Path "D:\Backups\Procurement\Application"
New-Item -ItemType Directory -Force -Path "D:\Backups\Procurement\Database"
New-Item -ItemType Directory -Force -Path "D:\Backups\Procurement\Releases"
```

---

## 3. การดึงโค้ดจาก GitHub Repository

```powershell
cd D:\WebApps\Procurement\App
git clone https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone.git .
```

ตรวจสอบเวอร์ชัน Node.js และติดตั้งแพ็กเกจ:

```powershell
node -v
npm -v
npm ci
```

---

## 4. การเตรียมไฟล์ตั้งค่า `.env.production` และใบรับรอง HTTPS

1. คัดลอกไฟล์ตัวอย่าง `.env.example` ไปยัง `D:\WebApps\Procurement\Config\.env.production`:
   ```powershell
   Copy-Item "D:\WebApps\Procurement\App\.env.example" "D:\WebApps\Procurement\Config\.env.production"
   ```
2. แก้ไขค่าใน `D:\WebApps\Procurement\Config\.env.production` ให้ตรงกับรหัสผ่านฐานข้อมูล MySQL (`10.1.0.201`) และ `SESSION_SECRET` (ดูรายละเอียดใน `03_ENV_CONFIGURATION.md`)
3. นำไฟล์ใบรับรอง SSL/TLS (`procurement.crt` และ `procurement.key` หรือ `procurement.pfx`) ไปวางไว้ใน `D:\WebApps\Procurement\Certs\` แล้วตรวจสอบด้วยสคริปต์:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\check-certificate.ps1 -EnvFile "D:\WebApps\Procurement\Config\.env.production"
   ```

---

## 5. การตรวจสอบความเข้ากันได้ของฐานข้อมูล (Database Compatibility Check)

ก่อนเปิดระบบ ให้รันสคริปต์ตรวจสอบโครงสร้างฐานข้อมูลบน `10.1.0.201:3306` (โหมด Read-Only 100%):

```powershell
npm run db:audit
```

- หากเป็นฐานข้อมูลใหม่ที่ยังไม่มีตารางเลย ให้ดูขั้นตอนใน `04_DATABASE_COMPATIBILITY.md` เพื่อรัน `npm run db:migrate -- --approve-migrations`

---

## 6. การ Build และติดตั้ง Windows Service

1. สั่ง Build Frontend:
   ```powershell
   npm run build
   ```
2. ติดตั้ง Windows Service ชื่อ `ProcurementStandalone`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-service.ps1
   ```
3. เริ่มต้นบริการและตรวจสอบสถานะ:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-service.ps1
   powershell -ExecutionPolicy Bypass -File .\scripts\check-health.ps1
   ```

---

## 7. การตั้งค่า Windows Firewall (เฉพาะพอร์ต 4102)

เปิดพอร์ต `4102` สำหรับเครื่องลูกข่ายในเครือข่ายโรงพยาบาล:

```powershell
New-NetFirewallRule -DisplayName "Samchuk Procurement HTTPS (4102)" `
  -Direction Inbound -Protocol TCP -LocalPort 4102 -Action Allow
```
