# 11. การติดตามสถานะและตรวจสอบสุขภาพระบบ (Application Monitoring & Logging)

## 1. Health Check Endpoints มาตรฐาน

ระบบมี Endpoint สำหรับตรวจสอบสถานะการทำงาน 3 รายการภายใต้ `/api/Procurement/health/*`:

### 1.1 Liveness Probe (`GET /api/Procurement/health/live`)
- **วัตถุประสงค์**: ตรวจสอบว่าโปรเซส Node.js ยังทำงานอยู่และพร้อมรับคำขอ
- **ผลลัพธ์ปกติ (`HTTP 200 OK`)**:
  ```json
  {
    "status": "UP",
    "service": "Samchuk-Hospital-Procurement-Standalone",
    "timestamp": "2026-11-28T06:00:00.000Z",
    "uptimeSeconds": 3600
  }
  ```

### 1.2 Readiness Probe (`GET /api/Procurement/health/ready`)
- **วัตถุประสงค์**: ตรวจสอบว่าฐานข้อมูลเชื่อมต่อได้จริง (`SELECT 1`) และตารางทั้ง 12 ตารางพร้อมใช้งาน (`validateDatabaseCompatibility()`)
- **ผลลัพธ์ปกติ (`HTTP 200 OK`)**:
  ```json
  {
    "status": "READY",
    "database": {
      "connected": true,
      "engine": "mysql",
      "schemaCompatible": true,
      "checkedTablesCount": 12
    },
    "httpsEnabled": true,
    "timestamp": "2026-11-28T06:00:00.000Z"
  }
  ```
- **ผลลัพธ์เมื่อฐานข้อมูลมีปัญหา (`HTTP 503 Service Unavailable`)**: แจ้งสถานะ `"NOT_READY"` โดยไม่เปิดเผยรหัสผ่านหรือ Stack Trace ภายใน

### 1.3 Version Probe (`GET /api/Procurement/health/version`)
- **วัตถุประสงค์**: ตรวจสอบเวอร์ชันของระบบ โหมดสภาพแวดล้อม และ Base Path ที่ใช้งานอยู่

---

## 2. การใช้สคริปต์ตรวจสอบสุขภาพระบบ (`check-health.ps1`)

รันคำสั่งจาก PowerShell บนเครื่อง `10.2.0.23`:

```powershell
cd D:\WebApps\Procurement\App
powershell -ExecutionPolicy Bypass -File .\scripts\check-health.ps1
```

สคริปต์จะตรวจสอบทั้ง 4 จุด (`/health/live`, `/health/ready`, `/health/version` และหน้าเว็บ `/Procurement/`) และคืนค่า Exit Code `0` เมื่อผ่านทั้งหมด หรือ `1` เมื่อพบข้อผิดพลาด

---

## 3. ระบบไฟล์บันทึกเหตุการณ์และการหมุนเวียนไฟล์ (Structured Rotating Logs)

ไฟล์ Log ทั้งหมดถูกจัดเก็บไว้ที่ `D:\WebApps\Procurement\Logs\`:

| ชื่อไฟล์ | รายละเอียดข้อมูลที่บันทึก |
| :--- | :--- |
| `application.log` | เหตุการณ์การเริ่มต้นระบบ การเชื่อมต่อฐานข้อมูล และการทำงานทั่วไป |
| `error.log` | ข้อผิดพลาดระดับแอปพลิเคชันและฐานข้อมูล |
| `access.log` | บันทึกคำขอ HTTP/HTTPS (Method, Path, Status Code, เวลาประมวลผล ms, User ID) |
| `security.log` | บันทึกการเข้าสู่ระบบไม่สำเร็จ การทำผิดกฎ RBAC และการบล็อกการเข้าถึงพาธต้องห้าม (`403`) |

ระบบจะหมุนเวียนไฟล์อัตโนมัติเมื่อขนาดไฟล์เกิน `LOG_MAX_SIZE_MB` (ค่าเริ่มต้น 20 MB) และเก็บประวัติย้อนหลังตามค่า `LOG_RETENTION_FILES` (ค่าเริ่มต้น 30 ไฟล์)
