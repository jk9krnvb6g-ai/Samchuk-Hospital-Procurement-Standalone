# คู่มือการใช้งานระบบติดตั้งอัตโนมัติ (One-Click Deployment Pipeline)
**ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Samchuk Hospital Procurement Standalone)**

โฟลเดอร์ `deployment/` นี้บรรจุสคริปต์ติดตั้ง อัปเดต ตรวจสอบความพร้อม และย้อนกลับเวอร์ชันอัตโนมัติ (Automatic Application Rollback) สำหรับเซิร์ฟเวอร์ **Windows Server 2025 Standard (`10.2.0.23:4102`)**

---

## คำสั่งใช้งานหลัก

1. **ตรวจสอบความพร้อมก่อนติดตั้ง (Preflight & Schema Compatibility Check Only — ไม่แก้ระบบ)**
   ```powershell
   .\Deploy_Procurement.bat -CheckOnly
   ```
2. **จำลองการติดตั้งและทดสอบ Build (Dry Run)**
   ```powershell
   .\Deploy_Procurement.bat -DryRun
   ```
3. **ติดตั้งระบบและลงทะเบียน Windows Service ครั้งแรก (`ProcurementStandalone`)**
   ```powershell
   .\Deploy_Procurement.bat -Install
   ```
4. **อัปเดตเวอร์ชันใหม่พร้อมสำรอง Release เดิมและตรวจสอบ Health Check อัตโนมัติ**
   ```powershell
   .\Deploy_Procurement.bat -Update
   ```
5. **ย้อนกลับไปใช้เวอร์ชันก่อนหน้าทันที (Application Rollback — ไม่กระทบข้อมูลในฐานข้อมูล Production)**
   ```powershell
   .\Deploy_Procurement.bat -Rollback
   ```
