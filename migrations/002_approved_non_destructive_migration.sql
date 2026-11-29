-- ============================================================================
-- SAMCHUK HOSPITAL PROCUREMENT STANDALONE — OPTIONAL NON-DESTRUCTIVE MIGRATION SQL
-- ============================================================================
-- หมายเหตุสำคัญ:
--   1. ระบบ Procurement Standalone (Legacy Compatibility Fix) สามารถ Startup และใช้งาน
--      กับฐานข้อมูล Legacy 8 ตารางเดิมได้ทันที โดยไม่ต้องรันไฟล์นี้
--   2. ไฟล์ SQL นี้เป็นทางเลือก (Optional) สำหรับ DBA ที่ต้องการสร้างตารางเสริม 4 ตาราง
--      (document_sequences, sessions, app_settings, backup_history) และเพิ่มคอลัมน์/Index
--      แบบ Non-Destructive (ไม่มี DROP, ไม่มี TRUNCATE, ไม่ลบข้อมูลเดิม)
--   3. ต้องสำรองฐานข้อมูล (Backup) และทดสอบใน procurement_db_test ก่อนรันใน procurement_db
-- ============================================================================

-- ส่วนที่ 1: สร้างตารางเสริม 4 ตาราง (หากยังไม่มี)
CREATE TABLE IF NOT EXISTS document_sequences (
  fiscal_year INT NOT NULL,
  scope_type VARCHAR(32) NOT NULL,
  scope_key VARCHAR(64) NOT NULL,
  prefix VARCHAR(128) NOT NULL,
  current_no INT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (fiscal_year, scope_type, scope_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  role VARCHAR(32) NOT NULL,
  department_id VARCHAR(64) NOT NULL,
  work_group_id VARCHAR(64) NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(128) PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by VARCHAR(64) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS backup_history (
  id VARCHAR(64) PRIMARY KEY,
  created_at BIGINT NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_by_name VARCHAR(255) NOT NULL,
  record_counts JSON NOT NULL,
  checksum_sha256 VARCHAR(128) NOT NULL,
  notes TEXT NULL,
  INDEX idx_backup_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ส่วนที่ 2: เพิ่มคอลัมน์เสริมแบบ Non-Destructive (MariaDB 10.11 รองรับ ADD COLUMN IF NOT EXISTS)
ALTER TABLE work_groups ADD COLUMN IF NOT EXISTS created_at BIGINT NULL;
ALTER TABLE work_groups ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

ALTER TABLE departments ADD COLUMN IF NOT EXISTS created_at BIGINT NULL;
ALTER TABLE departments ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

ALTER TABLE procurement_categories ADD COLUMN IF NOT EXISTS created_at BIGINT NULL;
ALTER TABLE procurement_categories ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS provider_id VARCHAR(128) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS position VARCHAR(128) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS license_no VARCHAR(128) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_by VARCHAR(64) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_at BIGINT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

ALTER TABLE procurements ADD COLUMN IF NOT EXISTS fiscal_year INT NULL;
ALTER TABLE procurements ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;
ALTER TABLE procurements ADD COLUMN IF NOT EXISTS delete_reason TEXT NULL;
ALTER TABLE procurements ADD COLUMN IF NOT EXISTS lock_reason TEXT NULL;

ALTER TABLE considerations ADD COLUMN IF NOT EXISTS procurement_id VARCHAR(64) NULL;
ALTER TABLE considerations ADD COLUMN IF NOT EXISTS created_by VARCHAR(64) NULL;
ALTER TABLE considerations ADD COLUMN IF NOT EXISTS created_at BIGINT NULL;
ALTER TABLE considerations ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

ALTER TABLE receivings ADD COLUMN IF NOT EXISTS procurement_id VARCHAR(64) NULL;
ALTER TABLE receivings ADD COLUMN IF NOT EXISTS created_by VARCHAR(64) NULL;
ALTER TABLE receivings ADD COLUMN IF NOT EXISTS created_at BIGINT NULL;
ALTER TABLE receivings ADD COLUMN IF NOT EXISTS updated_at BIGINT NULL;

-- ส่วนที่ 3: เชื่อมโยง procurement_id ใน considerations และ receivings จาก request_id เดิม (เฉพาะแถวที่ยังเป็น NULL)
UPDATE considerations c
INNER JOIN procurements p ON c.request_id = p.request_id
SET c.procurement_id = p.id
WHERE c.procurement_id IS NULL;

UPDATE receivings r
INNER JOIN procurements p ON r.request_id = p.request_id
SET r.procurement_id = p.id
WHERE r.procurement_id IS NULL;

-- ส่วนที่ 4: สร้าง Secondary Indexes เพื่อเพิ่มประสิทธิภาพการค้นหา (MariaDB 10.11 รองรับ IF NOT EXISTS)
CREATE INDEX IF NOT EXISTS idx_departments_wg ON departments(work_group_id);
CREATE INDEX IF NOT EXISTS idx_users_dept ON users(department_id);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_proc_req_id ON procurements(request_id);
CREATE INDEX IF NOT EXISTS idx_proc_dept_date ON procurements(department_id, request_date);
CREATE INDEX IF NOT EXISTS idx_proc_deleted ON procurements(is_deleted);
CREATE INDEX IF NOT EXISTS idx_cons_req_id ON considerations(request_id);
CREATE INDEX IF NOT EXISTS idx_recv_req_id ON receivings(request_id);
CREATE INDEX IF NOT EXISTS idx_audit_record_id ON audit_logs(record_id);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp);
