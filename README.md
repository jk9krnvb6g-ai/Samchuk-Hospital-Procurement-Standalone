# ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Registry System — Standalone Edition)

ระบบบริหารจัดการทะเบียนคุมการจัดซื้อ (PO), การจัดจ้าง (HO), ทะเบียนคุมอื่นๆ (OTHER) และระบบสารสนเทศเพื่อผู้บริหาร (Executive Intelligence Suite) สำหรับโรงพยาบาลสามชุก จังหวัดสุพรรณบุรี

ระบบนี้ได้รับการจัดระเบียบโครงสร้างซอร์สโค้ดโดย **แยกส่วน Backend (`/backend`) และ Frontend (`/src`) ออกจากกันอย่างชัดเจน** พร้อมเพิ่ม **คำอธิบายประกอบในโค้ด (Comments) เป็นภาษาไทยอย่างละเอียด** เพื่อให้บุคลากรด้านเทคโนโลยีสารสนเทศและนักพัฒนาสามารถศึกษาต่อยอดและดูแลรักษาได้อย่างสะดวก

---

## สารบัญเอกสารคู่มือระบบ (Documentation Index — 5 ไฟล์แยกหมวดหมู่)

เอกสารคู่มือการใช้งานและการดูแลรักษาระบบถูกแยกออกเป็น 5 ไฟล์หลักในโฟลเดอร์ `/docs` ดังนี้:

1. **[1. เกี่ยวกับการติดตั้งระบบ (`docs/01_INSTALLATION.md`)](./docs/01_INSTALLATION.md)**
   - ความต้องการของระบบ (System Requirements)
   - แผนผังโครงสร้างโฟลเดอร์ที่แยก Backend และ Frontend
   - ขั้นตอนการติดตั้งและการตั้งค่า `.env` (รองรับทั้ง SQLite ในตัวและ MySQL)
2. **[2. ความสามารถของระบบและกฎทางธุรกิจ (`docs/02_SYSTEM_CAPABILITIES.md`)](./docs/02_SYSTEM_CAPABILITIES.md)**
   - ภาพรวมการทำงานทั้ง 10 เมนูหลัก
   - กฎการออกเลขทะเบียนราชการอัตโนมัติ (Unified Master Sequence เลขไทย และ Official PO/HO/OTHER เลขอารบิก)
   - การแยกความหมายระหว่าง `NULL` ("ไม่ระบุจำนวนเงิน") และ `0.00` ("ศูนย์บาทถ้วน")
   - ตารางสิทธิ์การใช้งานตามบทบาท (RBAC: `ADMIN`, `USER`, `EXECUTIVE`)
3. **[3. โครงสร้างฐานข้อมูล (`docs/03_DATABASE_SCHEMA.md`)](./docs/03_DATABASE_SCHEMA.md)**
   - สถาปัตยกรรมฐานข้อมูล Dual-Engine (SQLite WAL Mode & MySQL Pool)
   - รายละเอียดโครงสร้างตารางทั้ง 12 ตารางและคอลัมน์ทั้งหมด
   - กลไกป้องกันเลขซ้ำด้วย `AsyncMutex` Transaction และการสำรองข้อมูลด้วย `SHA-256 Checksum`
4. **[4. การอัพเดทระบบและการบำรุงรักษา (`docs/04_UPDATE_AND_MAINTENANCE.md`)](./docs/04_UPDATE_AND_MAINTENANCE.md)**
   - ขั้นตอนการสำรองข้อมูลก่อนอัพเดท (Pre-Update Backup)
   - ขั้นตอนการดึงโค้ดใหม่และระบบ Safe Schema Migration อัตโนมัติโดยข้อมูลเดิมไม่สูญหาย
   - วิธีเพิ่ม Migration ตารางใหม่ในอนาคต และการกู้คืนข้อมูลฉุกเฉิน
5. **[5. การใช้รันระบบใช้งานจริง (`docs/05_RUNNING_PRODUCTION.md`)](./docs/05_RUNNING_PRODUCTION.md)**
   - คำสั่งสำหรับรันในโหมดพัฒนา (`npm run dev`) และโหมดใช้งานจริง (`npm run build && npm start`)
   - การตั้งค่า PM2 เพื่อให้ระบบทำงานอัตโนมัติตลอด 24 ชั่วโมงบนเซิร์ฟเวอร์โรงพยาบาล
   - รายชื่อบัญชีผู้ใช้งานเริ่มต้น (`admin`, `kewalee`, `sippapas`, `executive`)

---

## โครงสร้างระบบแยกส่วน Backend และ Frontend (Architecture Overview)

```text
/
├── backend/                        # [ส่วน BACKEND — เซิร์ฟเวอร์, ฐานข้อมูล และ REST API]
│   ├── app.ts                      # ตั้งค่า Express Server, Security Headers และการเชื่อมต่อ Frontend
│   ├── db.ts                       # เอนจินฐานข้อมูล 12 ตาราง, Migration, Mutex Transaction และระบบออกเลขทะเบียน
│   └── routes.ts                   # REST API Endpoints ทั้งหมด (/api/Procurement/*), RBAC และระบบ Backup/Restore
│
├── src/                            # [ส่วน FRONTEND — หน้าจอผู้ใช้งาน React + TypeScript + Tailwind CSS]
│   ├── main.tsx                    # จุดเริ่มต้นของฝั่ง Frontend (React DOM Root)
│   ├── App.tsx                     # โครงสร้างหลักของแอป (Sidebar, Mobile Drawer, Topbar, Idle Screen Lock)
│   ├── types.ts                    # โครงสร้างข้อมูล TypeScript Interfaces & Enums
│   ├── shared/
│   │   └── numbering.ts            # กฎการคำนวณปีงบประมาณ พ.ศ., แปลงเลขไทย-อารบิก, แปลงจำนวนเงินเป็นตัวอักษรไทย
│   ├── services/
│   │   └── api.ts                  # ตัวเชื่อมต่อ HTTP API ไปยัง Backend พร้อมจัดการ Session Token
│   └── components/                 # คอมโพเนนต์หน้าจอการทำงานทั้ง 10 เมนู (รองรับทั้ง Desktop และ Mobile)
│       ├── GeneralDashboardView.tsx
│       ├── ExecutiveDashboardView.tsx
│       ├── ProcurementRegistryView.tsx
│       ├── GovernanceAdminViews.tsx
│       ├── LoginRegisterView.tsx
│       ├── RecordHistoryModal.tsx
│       └── ScreenLockModal.tsx
│
├── docs/                           # เอกสารคู่มือภาษาไทยทั้ง 5 หมวดหมู่ (.md)
├── tests/                          # ชุดทดสอบอัตโนมัติ (Automated Regression Tests)
└── server.ts                       # Entry Point หลักสำหรับสั่งรันระบบบนพอร์ต 3000
```

---

## เริ่มต้นใช้งานอย่างรวดเร็ว (Quick Start)

```bash
# 1. ติดตั้งแพ็กเกจทั้งหมด
npm install

# 2. รันระบบในโหมดพัฒนา (พอร์ต 3000)
npm run dev

# 3. ทดสอบความถูกต้องของระบบและกฎการออกเลขทะเบียน
npm test
```
