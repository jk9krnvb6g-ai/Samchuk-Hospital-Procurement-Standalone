# 13. รายการตรวจรับระบบก่อนขึ้นใช้งานจริง (Production Acceptance Checklist)

ใช้รายการตรวจสอบนี้เพื่อยืนยันความพร้อมของระบบ **Samchuk Hospital Procurement Standalone** บนเครื่องแม่ข่าย `10.2.0.23` และฐานข้อมูล `10.1.0.201`:

## หมวดที่ 1: โครงสร้างพื้นฐานและการตั้งค่า (Infrastructure & Configuration)
- [ ] สร้างโฟลเดอร์ `D:\WebApps\Procurement\{App,Config,Certs,Logs,Service}` และ `D:\Backups\Procurement\{Application,Database,Releases}` ครบถ้วน
- [ ] ไฟล์ `D:\WebApps\Procurement\Config\.env.production` ตั้งค่า `NODE_ENV=production`, `PORT=4102`, `HTTPS_ENABLED=true`, `PROCUREMENT_DB_ENGINE=mysql`
- [ ] ตั้งค่า Fail-Closed Guards ครบทุกตัว: `ALLOW_SQLITE_FALLBACK=false`, `USE_MOCK_DATA=false`, `SKIP_INITIAL_SEED=true`, `AUTO_MIGRATE=false`, `AUTO_BACKFILL=false`
- [ ] สคริปต์ `.\scripts\check-certificate.ps1` รายงานสถานะใบรับรอง HTTPS เป็น `[PASS]` และยังไม่หมดอายุ

## หมวดที่ 2: ฐานข้อมูลและความถูกต้องของโครงสร้าง (Database Compatibility)
- [ ] คำสั่ง `npm run db:audit` เชื่อมต่อ `10.1.0.201:3306` สำเร็จและรายงานตารางครบทั้ง 12 ตาราง (`[PASS]`)
- [ ] ทดสอบสร้างรายการจัดซื้อ (`PO`), จัดจ้าง (`HO`) และทะเบียนอื่นๆ (`OTHER`) ได้เลขคำขอเป็นเลขไทย (`สพ ๐๐๓๓.๐๖/๑/๒/...`) ต่อเนื่องถูกต้อง
- [ ] ทดสอบออกเลขใบสั่งซื้อ/สั่งจ้าง/ทะเบียนอื่นในขั้นตอนที่ 3 ได้รหัสย่อหน่วยงานตาม `sub_department` (เช่น `พด 1/2570`) ถูกต้อง
- [ ] ทดสอบบันทึกจำนวนเงินเป็น `NULL` (ไม่ระบุวงเงิน) และ `0.00` บาท ระบบแยกแยะและแสดงผลได้อย่างถูกต้อง

## หมวดที่ 3: ความปลอดภัยและการควบคุมสิทธิ์ (Security & RBAC)
- [ ] เข้าถึง `https://10.2.0.23:4102/.env` หรือ `https://10.2.0.23:4102/data/procurement_standalone.sqlite` ได้รับ `HTTP 403 Forbidden`
- [ ] บัญชี `USER` สามารถเพิ่ม/แก้ไขได้เฉพาะรายการในกลุ่มงานของตนเอง และไม่สามารถเข้าเมนูถังขยะหรือตั้งค่าระบบได้
- [ ] บัญชี `EXECUTIVE` สามารถดู Executive Dashboard ได้อย่างเดียว ไม่สามารถเพิ่ม แก้ไข หรือลบข้อมูลได้
- [ ] บัญชี `ADMIN` สามารถจัดการผู้ใช้ ตั้งค่าระบบ กู้คืนข้อมูลในถังขยะ และสำรองฐานข้อมูลได้ครบถ้วน

## หมวดที่ 4: Windows Service และการดูแลรักษา (Operations & Resilience)
- [ ] บริการ `ProcurementStandalone` อยู่ในสถานะ `Running` และตั้งค่า Startup Type เป็น `Automatic (Delayed Start)`
- [ ] สคริปต์ `.\scripts\check-health.ps1` รายงาน `HTTP 200` ทั้ง `/health/live`, `/health/ready`, `/health/version` และหน้าเว็บ `/Procurement/`
- [ ] ทดสอบรีสตาร์ทบริการด้วย `.\scripts\restart-service.ps1` แล้วไม่กระทบระบบอื่นบนเครื่อง `10.2.0.23`
- [ ] ไฟล์ Log (`application.log`, `error.log`, `access.log`, `security.log`) ถูกสร้างใน `D:\WebApps\Procurement\Logs\` และไม่มีรหัสผ่านปรากฏในไฟล์ Log
