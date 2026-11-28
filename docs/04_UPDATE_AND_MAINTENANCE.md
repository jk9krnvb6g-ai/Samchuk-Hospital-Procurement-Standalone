# 4. คู่มือการอัพเดทระบบและการบำรุงรักษา (System Update & Maintenance Guide)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Samchuk Hospital Procurement Registry System — Standalone Edition)**

เอกสารฉบับนี้อธิบายขั้นตอนการอัพเดทซอร์สโค้ดเมื่อมีการปรับปรุงฟีเจอร์ใหม่ การทำงานของระบบปรับปรุงโครงสร้างฐานข้อมูลอัตโนมัติ (Safe Schema Migration) โดยไม่กระทบข้อมูลเดิม และแนวทางการสำรองข้อมูลก่อนการอัพเดททุกครั้ง

---

## 4.1 หลักการอัพเดทอย่างปลอดภัย (Zero-Data-Loss Upgrade Policy)

ระบบถูกออกแบบให้ **แยกโค้ดโปรแกรม (`backend/`, `src/`) ออกจากข้อมูลจริง (`data/`) อย่างเด็ดขาด**:
1. ไฟล์ฐานข้อมูล SQLite (`data/procurement_standalone_test.sqlite`) และโฟลเดอร์สำรองข้อมูล (`data/backups/`) จะไม่ถูกเขียนทับเวลาดึงโค้ดใหม่ (`git pull`)
2. เมื่อระบบเริ่มต้นทำงาน (`initDatabase()` ใน `backend/db.ts`) ระบบจะเรียกฟังก์ชัน `runSafeMigrations()` ซึ่งใช้คำสั่ง `CREATE TABLE IF NOT EXISTS` และตรวจสอบตาราง `schema_migrations` ก่อนเสมอ ทำให้ข้อมูลเดิมของโรงพยาบาลอยู่ครบ 100%

---

## 4.2 ขั้นตอนการอัพเดทระบบ (Step-by-Step Upgrade Procedure)

### ขั้นตอนที่ 1: สำรองข้อมูลก่อนอัพเดท (Pre-Update Backup — สำคัญมาก)
ก่อนทำการอัพเดททุกครั้ง ให้ผู้ดูแลระบบ (`ADMIN`) ดำเนินการสำรองข้อมูลทั้ง 2 ช่องทางดังนี้:

1. **สำรองข้อมูลผ่านหน้าเว็บของระบบ**:
   - เข้าสู่ระบบด้วยสิทธิ์ `ADMIN` -> ไปที่เมนู **"ตั้งค่าระบบ & สำรองข้อมูล"** -> แท็บ **"สำรองและกู้คืนข้อมูล"**
   - กดปุ่ม **"สร้างไฟล์สำรองข้อมูลใหม่"** และกด **"ดาวน์โหลด JSON"** เก็บไว้ที่เครื่องคอมพิวเตอร์ของผู้ดูแลระบบ
2. **สำรองไฟล์ฐานข้อมูล SQLite บนเครื่องเซิร์ฟเวอร์โดยตรง**:
   ```bash
   cp data/procurement_standalone_test.sqlite data/procurement_backup_before_update_$(date +%Y%m%d_%H%M%S).sqlite
   ```

---

### ขั้นตอนที่ 2: ดึงซอร์สโค้ดเวอร์ชันใหม่ (Pull Latest Code)
เข้าไปยังโฟลเดอร์ติดตั้งระบบบนเซิร์ฟเวอร์ แล้วดึงโค้ดเวอร์ชันล่าสุด:

```bash
# กรณีใช้ Git
git pull origin main

# ติดตั้งไลบรารีที่อาจมีการเพิ่มเติมในเวอร์ชันใหม่
npm install
```

---

### ขั้นตอนที่ 3: ตรวจสอบความถูกต้องและคอมไพล์ Frontend ใหม่ (Verify & Build)
รันคำสั่งตรวจสอบ TypeScript, ทดสอบระบบ และสร้างไฟล์ Production Build ชุดใหม่:

```bash
# 1. ตรวจสอบว่าไม่มีข้อผิดพลาดทางไวยากรณ์
npm run lint

# 2. รันชุดทดสอบอัตโนมัติ (ใช้ฐานข้อมูลจำลองแยกต่างหาก ไม่กระทบข้อมูลจริง)
npm test

# 3. สร้างไฟล์ Frontend ชุดใหม่ลงในโฟลเดอร์ dist/
npm run build
```

---

### ขั้นตอนที่ 4: รีสตาร์ทบริการเซิร์ฟเวอร์ (Restart Service)
เมื่อ Build สำเร็จแล้ว ให้รีสตาร์ทเซอร์วิสตามวิธีที่ใช้รันระบบ:

```bash
# กรณีรันด้วย PM2
pm2 restart samchuk-procurement

# หรือกรณีรันด้วย systemd บน Linux
sudo systemctl restart samchuk-procurement
```

---

## 4.3 วิธีเพิ่มการปรับปรุงโครงสร้างฐานข้อมูลในอนาคต (How to Add New Schema Migrations)

หากทีมนักพัฒนาของโรงพยาบาลต้องการเพิ่มคอลัมน์หรือตารางใหม่ในอนาคต ให้แก้ไขที่ไฟล์ **`/backend/db.ts`** ภายในฟังก์ชัน `runSafeMigrations()` โดยเพิ่มหมายเลขเวอร์ชันใหม่ต่อท้าย เช่น:

```typescript
// ตัวอย่างการเพิ่ม Migration เวอร์ชัน 002 ในไฟล์ /backend/db.ts
const migration002 = '002_add_contract_guarantee_column';
const applied002 = await dbQuery(
  `SELECT version FROM schema_migrations WHERE version = ?`,
  [migration002]
);

if (applied002.length === 0) {
  // รันคำสั่งเพิ่มคอลัมน์อย่างปลอดภัย
  await ensureColumnExists('procurements', 'guarantee_amount', 'DECIMAL(15, 2) NULL');
  await dbExecute(
    `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
    [migration002, Date.now()]
  );
}
```
ด้วยวิธีนี้ เมื่อเซิร์ฟเวอร์เริ่มทำงาน ระบบจะอัปเกรดตารางให้อัตโนมัติเพียงครั้งเดียวและบันทึกประวัติไว้ในตาราง `schema_migrations`

---

## 4.4 การกู้คืนข้อมูลกรณีฉุกเฉิน (Disaster Recovery & Rollback)

หากเกิดเหตุขัดข้องหลังการอัพเดทหรือต้องการย้อนกลับข้อมูล:
1. **กู้คืนผ่านหน้าเว็บ (Verified Checksum Restore)**:
   - ไปที่เมนู **"ตั้งค่าระบบ & สำรองข้อมูล"** -> แท็บ **"สำรองและกู้คืนข้อมูล"**
   - เลือกไฟล์ `.json` ที่สำรองไว้ ระบบจะตรวจสอบค่า `SHA-256 Checksum` ก่อนว่าไฟล์ไม่ถูกแก้ไขหรือเสียหาย แล้วทำการผสานข้อมูลพร้อมปรับค่าลำดับเลข (`document_sequences`) ให้เป็นค่าสูงสุดโดยอัตโนมัติ
2. **กู้คืนจากไฟล์ `.sqlite` บนเซิร์ฟเวอร์**:
   - หยุดการทำงานของเซิร์ฟเวอร์ชั่วคราว -> คัดลอกไฟล์ `.sqlite` ที่สำรองไว้กลับมาทับที่ `data/procurement_standalone_test.sqlite` -> เปิดเซิร์ฟเวอร์ใหม่อีกครั้ง
