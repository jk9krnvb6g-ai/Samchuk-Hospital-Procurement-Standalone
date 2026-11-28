# 09. คู่มือการแก้ไขปัญหา (Troubleshooting Guide)

## 1. บริการ `ProcurementStandalone` ไม่ยอมเริ่มต้น (Service Fails to Start)

### สาเหตุที่พบบ่อยและการแก้ไข
1. **ตรวจสอบไฟล์บันทึกข้อผิดพลาด**:
   ```powershell
   Get-Content -Tail 50 "D:\WebApps\Procurement\Logs\error.log"
   Get-Content -Tail 50 "D:\WebApps\Procurement\Logs\winsw.err.log"
   ```
2. **กฎ Fail-Closed บล็อกการเริ่มระบบ**:
   - หากพบข้อความ `[FATAL-CONFIG] Production requires PROCUREMENT_DB_ENGINE=mysql` หรือ `ALLOW_SQLITE_FALLBACK=false`: ให้ตรวจสอบไฟล์ `D:\WebApps\Procurement\Config\.env.production`
   - หากพบข้อความ `[FATAL-HTTPS] SSL Certificate file not found`: ให้รัน `powershell -ExecutionPolicy Bypass -File .\scripts\check-certificate.ps1` เพื่อตรวจสอบพาธของ `.crt` และ `.key`

---

## 2. ไม่สามารถเชื่อมต่อฐานข้อมูล MySQL (`10.1.0.201:3306`)

1. ทดสอบการเชื่อมต่อเครือข่ายจากเครื่อง `10.2.0.23` ไปยัง `10.1.0.201`:
   ```powershell
   Test-NetConnection -ComputerName 10.1.0.201 -Port 3306
   ```
2. รันสคริปต์ตรวจสอบฐานข้อมูล:
   ```powershell
   cd D:\WebApps\Procurement\App
   npm run db:audit
   ```
3. หากขึ้น `Access denied for user`: ให้ตรวจสอบ `PROCUREMENT_DB_USER` และ `PROCUREMENT_DB_PASSWORD` ใน `D:\WebApps\Procurement\Config\.env.production` และตรวจสอบสิทธิ์ของผู้ใช้ใน MySQL ว่าได้รับอนุญาตจาก IP `10.2.0.23` หรือไม่

---

## 3. โครงสร้างตารางฐานข้อมูลไม่ตรงกัน (Schema Compatibility Failure)

หากระบบแจ้ง `Database schema compatibility check failed`:
1. รัน `npm run db:audit` เพื่อดูรายชื่อตารางหรือคอลัมน์ที่ขาดหาย
2. รัน `npm run db:migrate` (โหมด Dry-Run) เพื่อดูคำสั่ง SQL ที่ต้องใช้
3. เมื่อตรวจสอบแล้ว ให้รัน `npm run db:migrate -- --approve-migrations`

---

## 4. พอร์ต `4102` ถูกใช้งานอยู่แล้ว (Port 4102 Already in Use)

1. ตรวจสอบว่าโปรเซสใดกำลังใช้พอร์ต `4102`:
   ```powershell
   Get-NetTCPConnection -LocalPort 4102 | Select-Object LocalAddress, LocalPort, State, OwningProcess
   ```
2. ตรวจสอบรายละเอียดของ PID นั้น:
   ```powershell
   Get-Process -Id <OwningProcess_PID>
   ```
3. **ห้ามรัน `taskkill /IM node.exe /F`** ให้ใช้สคริปต์ `.\scripts\stop-service.ps1` หรือหยุดเฉพาะ PID ของระบบพัสดุที่ค้างอยู่เท่านั้น

---

## 5. หน้าเว็บแสดงผลไม่ครบหรือ CSS/JS โหลดไม่ขึ้น (404 on `/Procurement/assets/*`)

1. ตรวจสอบว่าค่า `FRONTEND_BASE_PATH=/Procurement/` ใน `.env.production` ตรงกับตอนที่สั่ง `npm run build`
2. สั่ง Build ใหม่และรีสตาร์ทบริการ:
   ```powershell
   cd D:\WebApps\Procurement\App
   npm run build
   powershell -ExecutionPolicy Bypass -File .\scripts\restart-service.ps1
   ```
