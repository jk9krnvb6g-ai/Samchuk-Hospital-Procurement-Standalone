# 03. การกำหนดค่าสภาพแวดล้อม (Environment Configuration Guide)

## 1. ตำแหน่งการจัดเก็บไฟล์ `.env.production`

เพื่อความปลอดภัยสูงสุดในระดับ Production ไฟล์กำหนดค่าระบบที่มีรหัสผ่านจริงต้องเก็บไว้นอกโฟลเดอร์ Git Repository ที่:

```text
D:\WebApps\Procurement\Config\.env.production
```

ระบบจะอ่านตำแหน่งไฟล์นี้ผ่านตัวแปรสภาพแวดล้อม `PROCUREMENT_ENV_FILE` ที่กำหนดไว้ใน Windows Service (`service/ProcurementStandalone.xml`) หรือค้นหาจาก `D:\WebApps\Procurement\Config\.env.production` โดยอัตโนมัติเมื่อ `NODE_ENV=production`

---

## 2. โครงสร้างไฟล์ `.env.production` มาตรฐาน

```dotenv
# ============================================================================
# SAMCHUK HOSPITAL PROCUREMENT STANDALONE — PRODUCTION CONFIGURATION
# ============================================================================
NODE_ENV=production
APP_NAME=Samchuk-Hospital-Procurement-Standalone
APP_VERSION=1.0.0

# Network & Routing
HOST=0.0.0.0
PORT=4102
PUBLIC_BASE_URL=https://10.2.0.23:4102/Procurement
FRONTEND_BASE_PATH=/Procurement/
API_BASE_PATH=/api/Procurement

# HTTPS / TLS Configuration (Fail-Closed in Production)
HTTPS_ENABLED=true
SSL_CERT_PATH=D:/WebApps/Procurement/Certs/procurement.crt
SSL_KEY_PATH=D:/WebApps/Procurement/Certs/procurement.key
SSL_CA_PATH=
SSL_PFX_PATH=
SSL_PFX_PASSPHRASE=

# MySQL / MariaDB Database Configuration (Fail-Closed in Production)
PROCUREMENT_DB_ENGINE=mysql
PROCUREMENT_DB_HOST=10.1.0.201
PROCUREMENT_DB_PORT=3306
PROCUREMENT_DB_NAME=samchuk_procurement
PROCUREMENT_DB_USER=procurement_app
PROCUREMENT_DB_PASSWORD=<กรอกรหัสผ่านฐานข้อมูลจริง>
PROCUREMENT_DB_POOL_LIMIT=10
PROCUREMENT_DB_CONNECT_TIMEOUT_MS=10000

# Security & Session
SESSION_SECRET=<กรอกคีย์สุ่มความยาวอย่างน้อย 32 ตัวอักษร>
CORS_ORIGIN=https://10.2.0.23:4102
TRUST_PROXY=false

# Fail-Closed Production Guards
USE_MOCK_DATA=false
ALLOW_SQLITE_FALLBACK=false
SKIP_INITIAL_SEED=true
AUTO_MIGRATE=false
AUTO_BACKFILL=false

# Logging & Backups
LOG_LEVEL=info
LOG_DIR=D:/WebApps/Procurement/Logs
LOG_MAX_SIZE_MB=20
LOG_RETENTION_FILES=30
BACKUP_DIR=D:/Backups/Procurement
```

---

## 3. คำอธิบายตัวแปรสำคัญและกฎ Fail-Closed

| ตัวแปร | ค่าบังคับใน Production | คำอธิบาย |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | เปิดโหมดใช้งานจริง บังคับตรวจสอบความปลอดภัยทุกชั้น |
| `PORT` | `4102` | พอร์ต HTTPS เดียวสำหรับทั้ง Frontend และ API |
| `HTTPS_ENABLED` | `true` | บังคับเข้ารหัส HTTPS เสมอ ห้ามรัน HTTP ในโหมด Production |
| `PROCUREMENT_DB_ENGINE` | `mysql` | บังคับเชื่อมต่อฐานข้อมูล MySQL/MariaDB เท่านั้น |
| `ALLOW_SQLITE_FALLBACK` | `false` | ห้ามสลับไปใช้ฐานข้อมูล SQLite หากเชื่อมต่อ MySQL ไม่สำเร็จ |
| `USE_MOCK_DATA` | `false` | ห้ามจำลองข้อมูล (Mock Data) ในระบบใช้งานจริง |
| `SKIP_INITIAL_SEED` | `true` | ห้ามเติมข้อมูลตัวอย่างลงฐานข้อมูลจริงขณะเปิดระบบ |
| `AUTO_MIGRATE` | `false` | ห้ามรัน `CREATE TABLE` หรือ `ALTER TABLE` อัตโนมัติขณะเริ่มบริการ |
| `AUTO_BACKFILL` | `false` | ห้ามปรับแก้ข้อมูลย้อนหลังอัตโนมัติขณะเริ่มบริการ |
| `SESSION_SECRET` | ความยาว >= 16 ตัวอักษร | คีย์เข้ารหัสและตรวจสอบความถูกต้องของเซสชัน |
