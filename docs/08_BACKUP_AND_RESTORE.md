# 08. การสำรองและกู้คืนข้อมูล (Backup and Restore Guide)

## 1. โครงสร้างโฟลเดอร์สำรองข้อมูลบนเครื่องแม่ข่าย

ไฟล์สำรองข้อมูลทั้งหมดถูกแยกออกจากโฟลเดอร์โปรแกรมและเก็บไว้ที่ `D:\Backups\Procurement\`:

```text
D:\Backups\Procurement\
├── Application\          # สำรองโค้ดโปรแกรมและ .env.production ก่อน Deploy ทุกครั้ง
├── Database\             # สำรองข้อมูลฐานข้อมูล (MySQL SQL Dump)
└── Releases\             # สำรองชุด Release ที่ผ่านการรับรองแล้ว
```
*(ไฟล์สำรองข้อมูล JSON ที่สร้างจากเมนู "จัดการฐานข้อมูล" ในหน้าเว็บสำหรับผู้ดูแลระบบ จะถูกบันทึกไว้ภายใต้ `BACKUP_DIR` คือ `D:\Backups\Procurement\`)*

---

## 2. การสำรองข้อมูลผ่านหน้าเว็บ (สำหรับผู้ดูแลระบบ ADMIN)

1. เข้าสู่ระบบด้วยบัญชีที่มีสิทธิ์ `ADMIN`
2. ไปที่เมนู **จัดการฐานข้อมูล (Database Management)**
3. คลิกปุ่ม **สร้างไฟล์สำรองข้อมูลใหม่ (Create Backup)**
4. ระบบจะส่งออกข้อมูลทุกตารางเป็นไฟล์ `.json` พร้อมบันทึกเวลาไว้ใน `D:\Backups\Procurement\` และสามารถดาวน์โหลดเก็บไว้ที่เครื่องผู้ดูแลระบบได้

---

## 3. การสำรองฐานข้อมูล MySQL ระดับเซิร์ฟเวอร์ (`mysqldump`)

แนะนำให้ตั้ง Task Scheduler สำรองฐานข้อมูลจาก `10.1.0.201:3306` ทุกวันเวลา 23:00 น.:

```powershell
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupFile = "D:\Backups\Procurement\Database\samchuk_procurement_$timestamp.sql"

mysqldump -h 10.1.0.201 -P 3306 -u procurement_app -p `
  --single-transaction --routines --triggers --default-character-set=utf8mb4 `
  samchuk_procurement > $backupFile
```

---

## 4. ขั้นตอนการกู้คืนข้อมูล (Database & Application Restore)

### 4.1 การกู้คืนฐานข้อมูลจากไฟล์ `.sql`
1. หยุดบริการ `ProcurementStandalone` ชั่วคราวเพื่อป้องกันการเขียนข้อมูลซ้อน:
   ```powershell
   powershell -ExecutionPolicy Bypass -File D:\WebApps\Procurement\App\scripts\stop-service.ps1
   ```
2. นำเข้าข้อมูลจากไฟล์สำรอง:
   ```powershell
   mysql -h 10.1.0.201 -P 3306 -u procurement_app -p --default-character-set=utf8mb4 samchuk_procurement < "D:\Backups\Procurement\Database\samchuk_procurement_YYYYMMDD_HHMMSS.sql"
   ```
3. ตรวจสอบความเข้ากันได้ของโครงสร้างฐานข้อมูล:
   ```powershell
   cd D:\WebApps\Procurement\App
   npm run db:audit
   ```
4. เริ่มต้นบริการและตรวจสอบ Health Check:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-service.ps1
   powershell -ExecutionPolicy Bypass -File .\scripts\check-health.ps1
   ```

### 4.2 การกู้คืนข้อมูลจากเมนูจัดการฐานข้อมูล (JSON Restore)
ผู้ดูแลระบบ (`ADMIN`) สามารถเลือกไฟล์สำรองในเมนู **จัดการฐานข้อมูล** แล้วกด **กู้คืนข้อมูล (Restore)** ซึ่งระบบจะทำงานภายใต้ Database Transaction (หากตารางใดล้มเหลว ระบบจะ Rollback กลับสู่สถานะเดิมทั้งหมด)
