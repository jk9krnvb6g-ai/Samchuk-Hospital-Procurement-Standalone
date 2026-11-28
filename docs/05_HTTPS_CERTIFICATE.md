# 05. การตั้งค่าใบรับรองความปลอดภัย HTTPS (HTTPS Certificate Guide)

## 1. ข้อกำหนด HTTPS ในโหมด Production

ระบบ **Samchuk Hospital Procurement Standalone** บังคับใช้ HTTPS บนพอร์ต `4102` (`https://10.2.0.23:4102/Procurement/`) ในโหมด Production เสมอ:
- หาก `HTTPS_ENABLED` ไม่ได้ตั้งเป็น `true` ระบบจะปฏิเสธการเริ่มต้นทำงาน (Fail-Closed)
- หากไฟล์ Certificate หรือ Private Key ไม่พบ อ่านไม่ได้ หรือคู่กุญแจไม่ตรงกัน ระบบจะหยุดทำงานทันทีและบันทึกสาเหตุลงใน `D:\WebApps\Procurement\Logs\error.log`

---

## 2. รูปแบบใบรับรองที่รองรับ

ระบบรองรับใบรับรอง 2 รูปแบบในโฟลเดอร์ `D:\WebApps\Procurement\Certs\`:

### รูปแบบที่ 1: PEM Certificate + Private Key (แนะนำ)
กำหนดค่าใน `D:\WebApps\Procurement\Config\.env.production`:
```dotenv
HTTPS_ENABLED=true
SSL_CERT_PATH=D:/WebApps/Procurement/Certs/procurement.crt
SSL_KEY_PATH=D:/WebApps/Procurement/Certs/procurement.key
SSL_CA_PATH=
```

### รูปแบบที่ 2: PKCS#12 (`.pfx` / `.p12`)
กำหนดค่าใน `D:\WebApps\Procurement\Config\.env.production`:
```dotenv
HTTPS_ENABLED=true
SSL_PFX_PATH=D:/WebApps/Procurement/Certs/procurement.pfx
SSL_PFX_PASSPHRASE=รหัสผ่านของไฟล์PFX
```

---

## 3. การสร้างใบรับรอง Internal Self-Signed Certificate สำหรับ IP `10.2.0.23` (กรณีใช้ภายใน LAN โรงพยาบาล)

หากโรงพยาบาลใช้ใบรับรองภายในสำหรับ IP `10.2.0.23` สามารถสร้างด้วย OpenSSL หรือ PowerShell บน Windows Server 2025 ดังนี้:

### วิธีสร้างด้วย OpenSSL (พร้อม Subject Alternative Name สำหรับ IP `10.2.0.23`)
```powershell
openssl req -x509 -nodes -days 825 -newkey rsa:2048 `
  -keyout "D:\WebApps\Procurement\Certs\procurement.key" `
  -out "D:\WebApps\Procurement\Certs\procurement.crt" `
  -subj "/C=TH/ST=Suphanburi/L=Samchuk/O=Samchuk Hospital/OU=Procurement/CN=10.2.0.23" `
  -addext "subjectAltName=IP:10.2.0.23,DNS:localhost"
```

---

## 4. การตรวจสอบความถูกต้องและวันหมดอายุของใบรับรอง

รันสคริปต์ตรวจสอบใบรับรอง:

```powershell
cd D:\WebApps\Procurement\App
powershell -ExecutionPolicy Bypass -File .\scripts\check-certificate.ps1
```

สคริปต์จะตรวจสอบ:
1. การมีอยู่ของไฟล์ตามที่ระบุใน `.env.production`
2. วันเริ่มต้นใช้งาน (`NotBefore`) และวันหมดอายุ (`NotAfter`)
3. แจ้งเตือนล่วงหน้าหากใบรับรองจะหมดอายุภายใน 30 วัน

---

## 5. การต่ออายุใบรับรอง (Certificate Renewal)

1. สำรองไฟล์ใบรับรองเดิมใน `D:\WebApps\Procurement\Certs\`
2. นำไฟล์ `procurement.crt` และ `procurement.key` ใหม่ไปวางแทนที่
3. รัน `powershell -ExecutionPolicy Bypass -File .\scripts\check-certificate.ps1` เพื่อยืนยันความถูกต้อง
4. รีสตาร์ทบริการเฉพาะระบบพัสดุ:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\restart-service.ps1
   ```
