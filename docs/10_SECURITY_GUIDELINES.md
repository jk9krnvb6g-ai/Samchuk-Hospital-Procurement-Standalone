# 10. แนวทางปฏิบัติและมาตรการความปลอดภัย (Security Guidelines)

## 1. มาตรการความปลอดภัยเชิงสถาปัตยกรรม (Defense-in-Depth)

ระบบ **Samchuk Hospital Procurement Standalone** ผ่านการปรับปรุงความปลอดภัยระดับ Production Hardening V1.0 ดังนี้:

### 1.1 การเข้ารหัสและป้องกันข้อมูลความลับ (Secrets & Credential Protection)
- **ไม่มีรหัสผ่านฝังในโค้ด (Zero Hardcoded Secrets)**: รหัสผ่านฐานข้อมูล MySQL, `SESSION_SECRET` และรหัสผ่านใบรับรอง `.pfx` ถูกอ่านจาก `D:\WebApps\Procurement\Config\.env.production` เท่านั้น
- **การปิดบังข้อมูลความลับใน Log (Automatic Log Redaction)**: โมดูล `backend/logger.ts` จะทำการซ่อนค่าของคีย์ที่มีชื่อเกี่ยวข้องกับ `password`, `secret`, `token`, `authorization`, `cookie`, `passphrase`, `private_key` เป็น `[REDACTED]` โดยอัตโนมัติก่อนบันทึกลงไฟล์ Log
- **การเข้ารหัสรหัสผ่านผู้ใช้**: รหัสผ่านของผู้ใช้งานทุกคนในตาราง `users` ถูกแฮชด้วยอัลกอริทึม `bcryptjs` (Salt Rounds = 10) และคอลัมน์ `password` จะถูกตัดออกเสมอเมื่อส่งข้อมูลผู้ใช้กลับไปยัง Frontend

### 1.2 การบล็อกการเข้าถึงไฟล์สำคัญผ่าน HTTP/HTTPS (Sensitive Path Guard)
Middleware ความปลอดภัยใน `backend/app.ts` จะปฏิเสธคำขอด้วยรหัส `HTTP 403 Forbidden` และบันทึกลง `security.log` ทันทีเมื่อมีความพยายามเข้าถึงพาธต่อไปนี้:
- `/.env`, `/.env.production`, `/.env.example`
- `/*.sqlite`, `/*.sqlite3`, `/*.db`
- `/*.key`, `/*.pem`, `/*.pfx`, `/*.crt`
- `/data/*`, `/backups/*`, `/backend/*`, `/migrations/*`, `/scripts/*`, `/deployment/*`, `/service/*`

### 1.3 การป้องกันช่องโหว่ Path Traversal ในระบบสำรองข้อมูล
ฟังก์ชัน `resolveSafeBackupFilePath()` ใน `backend/routes.ts` ตรวจสอบชื่อไฟล์ด้วย `path.basename(filename)` ร่วมกับ `path.resolve()` และบังคับให้พาธปลายทางต้องเริ่มต้นด้วยโฟลเดอร์ `BACKUP_DIR` เท่านั้น ป้องกันการโจมตีด้วย `../` หรือ `..\` อย่างสมบูรณ์

### 1.4 การป้องกัน SQL Injection
ทุกคำสั่งคิวรีใน `backend/db.ts` และ `backend/routes.ts` ใช้ Parameterized Queries (`?` placeholders) 100%

### 1.5 การควบคุมสิทธิ์ตามบทบาท (Server-Side RBAC Enforcement)
ทุก API Endpoint ตรวจสอบสิทธิ์จาก Header `x-user-id` กับฐานข้อมูลจริงฝั่งเซิร์ฟเวอร์:
- **`ADMIN`**: จัดการผู้ใช้ อนุมัติสมาชิก ตั้งค่าระบบ/SLA จัดการหมวดหมู่/หน่วยงาน จัดการทุกทะเบียน กู้คืนและลบถาวรในถังขยะ และสำรอง/กู้คืนฐานข้อมูล
- **`USER`**: สร้างและแก้ไขรายการทะเบียนคุมพัสดุเฉพาะในกลุ่มงาน (`departmentId`) ของตนเองเท่านั้น ไม่สามารถแก้ไขรายการของกลุ่มงานอื่นหรือเข้าถึงถังขยะและเมนูผู้ดูแลระบบได้
- **`EXECUTIVE`**: เข้าถึง Executive Dashboard และดูรายงานภาพรวมในโหมดอ่านอย่างเดียว (Read-Only) ไม่สามารถเพิ่ม แก้ไข หรือลบข้อมูลใดๆ ได้

---

## 2. ข้อปฏิบัติสำหรับผู้ดูแลระบบ Windows Server (`10.2.0.23`)

1. กำหนดสิทธิ์ NTFS Permission ของโฟลเดอร์ `D:\WebApps\Procurement\Config\` และ `D:\WebApps\Procurement\Certs\` ให้เข้าถึงได้เฉพาะกลุ่ม `Administrators` และบัญชีที่รันบริการ `ProcurementStandalone` เท่านั้น
2. เปลี่ยนรหัสผ่านเริ่มต้นของผู้ดูแลระบบ (`admin`) ทันทีหลังติดตั้งระบบครั้งแรก
3. ตรวจสอบไฟล์ `D:\WebApps\Procurement\Logs\security.log` อย่างสม่ำเสมอ
