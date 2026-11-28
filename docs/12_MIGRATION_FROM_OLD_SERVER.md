# 12. คู่มือการย้ายระบบจากเซิร์ฟเวอร์เดิมสู่ Production ใหม่ (Migration Guide)

## 1. ภาพรวมการย้ายระบบ

คู่มือนี้อธิบายขั้นตอนการย้ายข้อมูลจากระบบเดิม (หรือฐานข้อมูลเดิม) มายังโครงสร้าง Production Hardening V1.0 บนเครื่อง:
- **Application Server**: `10.2.0.23` (`https://10.2.0.23:4102/Procurement/`)
- **Database Server**: `10.1.0.201:3306` (ฐานข้อมูล `samchuk_procurement`)

---

## 2. ขั้นตอนการเตรียมข้อมูลและสำรองข้อมูลจากระบบเดิม

1. แจ้งผู้ใช้งานงดบันทึกข้อมูลชั่วคราวระหว่างทำการย้ายระบบ (Maintenance Window)
2. สำรองฐานข้อมูลเดิม:
   - **กรณีระบบเดิมใช้ MySQL/MariaDB**:
     ```powershell
     mysqldump -h <OLD_DB_HOST> -u <USER> -p --single-transaction --default-character-set=utf8mb4 samchuk_procurement > samchuk_procurement_old.sql
     ```
   - **กรณีระบบเดิมมีไฟล์สำรองรูปแบบ JSON**:
     ดาวน์โหลดไฟล์ `samchuk_procurement_backup_*.json` จากเมนู **จัดการฐานข้อมูล**

---

## 3. การนำเข้าข้อมูลสู่ Database Server `10.1.0.201:3306`

1. สร้างฐานข้อมูล `samchuk_procurement` บน `10.1.0.201` (หากยังไม่มี):
   ```sql
   CREATE DATABASE IF NOT EXISTS samchuk_procurement
     CHARACTER SET utf8mb4
     COLLATE utf8mb4_unicode_ci;
   ```
2. หากนำเข้าจากไฟล์ `.sql` ของระบบเดิม:
   ```powershell
   mysql -h 10.1.0.201 -P 3306 -u procurement_app -p --default-character-set=utf8mb4 samchuk_procurement < samchuk_procurement_old.sql
   ```
3. รันเครื่องมือตรวจสอบความเข้ากันได้ของโครงสร้างตาราง (Read-Only):
   ```powershell
   cd D:\WebApps\Procurement\App
   npm run db:audit
   ```
   - หากมีตารางใหม่ที่ยังไม่ได้สร้าง ให้รัน `npm run db:migrate -- --approve-migrations` (สร้างเฉพาะตารางที่ยังไม่มีด้วย `CREATE TABLE IF NOT EXISTS` โดยไม่ลบข้อมูลเดิม)

---

## 4. การตรวจสอบความถูกต้องของลำดับเลขทะเบียน (`document_sequences`)

หลังนำเข้าข้อมูลแล้ว ให้ตรวจสอบว่าลำดับเลขรันนิ่งล่าสุดในตาราง `document_sequences` ตรงกับเลขสูงสุดใน `procurement_records`:

```sql
SELECT fiscal_year, seq_type, sub_department_id, current_seq, updated_at
FROM document_sequences
ORDER BY fiscal_year DESC, seq_type ASC;
```

- `MASTER_SEQ`: ต้องมีค่า `current_seq` ไม่ต่ำกว่าลำดับเลขคำขอสูงสุดในปีงบประมาณนั้น
- `OFFICIAL_PO`, `OFFICIAL_HO`, `OFFICIAL_OTHER`: ต้องมีค่า `current_seq` ไม่ต่ำกว่าเลขที่ใบสั่งซื้อ/สั่งจ้าง/ทะเบียนอื่นของแต่ละฝ่าย/งาน (`sub_department_id`)

---

## 5. การเปิดใช้งานและตรวจสอบหลังย้ายระบบ

1. เริ่มบริการ `ProcurementStandalone`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-service.ps1
   ```
2. รันสคริปต์ตรวจสอบความพร้อม:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\check-health.ps1
   ```
3. เข้าใช้งานผ่านเบราว์เซอร์ที่ `https://10.2.0.23:4102/Procurement/` และตรวจสอบยอดรวมบน Dashboard เปรียบเทียบกับระบบเดิม
