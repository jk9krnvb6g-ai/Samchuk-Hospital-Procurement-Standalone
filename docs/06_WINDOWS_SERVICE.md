# 06. การจัดการ Windows Service (Windows Service Management)

## 1. ข้อมูลจำเพาะของ Windows Service

- **Service ID / Name**: `ProcurementStandalone`
- **Display Name**: `Samchuk Hospital Procurement Standalone`
- **Startup Type**: `Automatic (Delayed Start)`
- **Working Directory**: `D:\WebApps\Procurement\App`
- **Configuration File**: `D:\WebApps\Procurement\App\service\ProcurementStandalone.xml`
- **Service Recovery Policy**:
  - ล้มเหลวครั้งที่ 1: รีสตาร์ทอัตโนมัติภายใน 5 วินาที
  - ล้มเหลวครั้งที่ 2: รีสตาร์ทอัตโนมัติภายใน 30 วินาที
  - ล้มเหลวครั้งถัดไป: รีสตาร์ทอัตโนมัติภายใน 60 วินาที (รีเซ็ตตัวนับทุก 24 ชั่วโมง)

---

## 2. กฎความปลอดภัยสำคัญในการจัดการ Service บนเครื่อง `10.2.0.23`

> **ข้อห้ามเด็ดขาด**: ห้ามรันคำสั่ง `taskkill /IM node.exe /F` หรือ `Stop-Process -Name node -Force` บนเครื่องแม่ข่าย `10.2.0.23` เนื่องจากจะทำให้ระบบอื่นของโรงพยาบาลที่รันบน Node.js (เช่น `Sam_Att-V2-Standalone`) หยุดทำงานไปด้วย ให้ใช้สคริปต์ควบคุมเฉพาะชื่อ Service `ProcurementStandalone` เท่านั้น

---

## 3. คำสั่งจัดการบริการมาตรฐาน

ให้เปิด **PowerShell (Run as Administrator)** ที่โฟลเดอร์ `D:\WebApps\Procurement\App`:

### 3.1 ติดตั้งบริการ (Install Service)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-service.ps1
```
*(หากมีไฟล์ `WinSW-x64.exe` หรือ `ProcurementStandalone.exe` อยู่ใน `D:\WebApps\Procurement\Service\` ระบบจะใช้ WinSW Wrapper พร้อม XML Config โดยอัตโนมัติ หรือใช้ `sc.exe` ตั้งค่า Recovery Policy ให้ครบถ้วน)*

### 3.2 เริ่มต้นบริการ (Start Service)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-service.ps1
```

### 3.3 หยุดบริการ (Stop Service)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\stop-service.ps1
```

### 3.4 รีสตาร์ทบริการ (Restart Service)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\restart-service.ps1
```

### 3.5 ตรวจสอบสถานะบริการและพอร์ต 4102 (Service Status)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\status-service.ps1
```

### 3.6 ถอนการติดตั้งบริการ (Uninstall Service)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows-service.ps1
```
*(ต้องหยุดบริการก่อนถอนการติดตั้งเสมอ)*
