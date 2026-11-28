# 14. บันทึกการเปลี่ยนแปลง (CHANGELOG — Production Hardening V1.0)

## รุ่น 2.0.0 — Production Hardening V1.0 (2026-11-28)

### 1. สถาปัตยกรรม HTTPS Single-Port และ Base Path (`/Procurement/`)
- ปรับปรุง `backend/app.ts` และ `server.ts` ให้รองรับ **Native HTTPS Server** บนพอร์ต `4102` (`https://10.2.0.23:4102/Procurement/`) โดยรองรับทั้งใบรับรองแบบ `.crt`/`.key` และ `.pfx` พร้อมตรวจสอบความถูกต้องของคู่กุญแจด้วย `tls.createSecureContext`
- กำหนด Base Path มาตรฐานสำหรับ Frontend ที่ `/Procurement/` (`vite.config.ts`) และ REST API ที่ `/api/Procurement`
- เพิ่มการปิดระบบอย่างปลอดภัย (Graceful Shutdown บนสัญญาณ `SIGTERM` และ `SIGINT`) เพื่อปิดการเชื่อมต่อฐานข้อมูลอย่างสมบูรณ์

### 2. โหมด Fail-Closed สำหรับ Production และความเข้ากันได้ของฐานข้อมูล MySQL
- ปรับปรุง `backend/db.ts` ให้บังคับใช้ `PROCUREMENT_DB_ENGINE=mysql`, `ALLOW_SQLITE_FALLBACK=false`, `USE_MOCK_DATA=false`, `SKIP_INITIAL_SEED=true`, `AUTO_MIGRATE=false`, `AUTO_BACKFILL=false` เมื่อ `NODE_ENV=production`
- เพิ่มฟังก์ชัน `validateDatabaseCompatibility()` สำหรับตรวจสอบตารางทั้ง 12 ตารางและคอลัมน์ทั้งหมดผ่าน `INFORMATION_SCHEMA` แบบอ่านอย่างเดียว (Read-Only 100%)
- สร้างเครื่องมือ CLI `scripts/db-schema-audit.ts` (`npm run db:audit`) และ `scripts/db-migrate.ts` (`npm run db:migrate`) ที่ต้องได้รับการยืนยัน `--approve-migrations` ก่อนรันจริง

### 3. การป้องกันเลขทะเบียนซ้ำและป้องกัน Deadlock ภายใต้การใช้งานพร้อมกัน (Concurrency Hardening)
- ปรับปรุง `generateMasterSequenceTx()` และ `generateOfficialNumberTx()` ใน `backend/db.ts` ให้ใช้ `INSERT IGNORE INTO document_sequences` ก่อน `SELECT ... FOR UPDATE` เพื่อลดปัญหา MySQL Gap-Lock Deadlock
- เพิ่มกลไกลองใหม่อัตโนมัติ (Automatic Retry สูงสุด 5 ครั้ง) ใน `withTransaction()` เมื่อเกิด `ER_LOCK_DEADLOCK (1213)` หรือ `ER_LOCK_WAIT_TIMEOUT (1205)`

### 4. ความปลอดภัย (Cybersecurity Hardening)
- เพิ่ม Middleware บล็อกการเข้าถึงไฟล์และโฟลเดอร์สำคัญ (`/.env*`, `/*.sqlite*`, `/*.db`, `/*.key`, `/*.pem`, `/*.pfx`, `/*.crt`, `/data/*`, `/backups/*`, `/backend/*`, `/migrations/*`, `/scripts/*`, `/deployment/*`, `/service/*`) ด้วยรหัส `HTTP 403 Forbidden`
- ป้องกัน Path Traversal ในระบบดาวน์โหลด/กู้คืน/ลบไฟล์สำรองข้อมูลด้วย `resolveSafeBackupFilePath()`
- สร้างระบบบันทึกเหตุการณ์ `backend/logger.ts` แยกไฟล์ `application.log`, `error.log`, `access.log`, `security.log` พร้อมระบบหมุนเวียนไฟล์อัตโนมัติและระบบซ่อนข้อมูลความลับ (`redactSecrets`)

### 5. Health Check, Windows Service, One-Click Deploy และ CI/CD
- เพิ่ม Endpoint `/api/Procurement/health/live`, `/api/Procurement/health/ready`, `/api/Procurement/health/version`
- สร้างไฟล์กำหนดค่า Windows Service `service/ProcurementStandalone.xml` และสคริปต์จัดการบริการใน `scripts/` โดยควบคุมเฉพาะบริการ `ProcurementStandalone` เท่านั้น
- สร้างระบบ One-Click Deployment & Auto-Rollback (`Deploy_Procurement.bat` และ `deployment/Deploy_Procurement.ps1`)
- แก้ไขปัญหา GitHub Actions (`.github/workflows/ci-windows.yml`, `.nvmrc`, `package.json`, `package-lock.json`) และเพิ่มชุดทดสอบ Regression Test ครบ 45 กรณีใน `tests/procurement.test.ts`
