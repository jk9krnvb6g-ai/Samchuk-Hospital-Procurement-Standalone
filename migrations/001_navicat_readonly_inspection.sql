-- ============================================================================
-- SAMCHUK HOSPITAL PROCUREMENT STANDALONE — NAVICAT READ-ONLY INSPECTION SQL
-- ============================================================================
-- วัตถุประสงค์: ใช้ตรวจสอบโครงสร้างตารางและข้อมูลปัจจุบันใน MariaDB 10.11 (10.1.0.201)
--             ผ่านโปรแกรม Navicat แบบ Read-Only 100% (ไม่มีการแก้ไขหรือลบข้อมูล)
-- ฐานข้อมูลเป้าหมาย: procurement_db_test หรือ procurement_db
-- ============================================================================

-- 1. ตรวจสอบรายชื่อตารางทั้งหมด, Storage Engine (ต้องเป็น InnoDB) และจำนวนแถวโดยประมาณ
SELECT
  TABLE_NAME,
  ENGINE,
  TABLE_ROWS,
  TABLE_COLLATION
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = DATABASE()
ORDER BY TABLE_NAME;

-- 2. ตรวจสอบโครงสร้างคอลัมน์ ชนิดข้อมูล (DATA_TYPE) และสถานะ IS_NULLABLE ของตารางหลักทั้ง 8 ตาราง
SELECT
  TABLE_NAME,
  ORDINAL_POSITION,
  COLUMN_NAME,
  COLUMN_TYPE,
  DATA_TYPE,
  IS_NULLABLE,
  COLUMN_KEY,
  COLUMN_DEFAULT
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN (
    'work_groups',
    'departments',
    'procurement_categories',
    'users',
    'procurements',
    'considerations',
    'receivings',
    'audit_logs',
    'document_sequences',
    'sessions',
    'app_settings',
    'backup_history'
  )
ORDER BY TABLE_NAME, ORDINAL_POSITION;

-- 3. ตรวจสอบว่าคอลัมน์ที่จำเป็นต้องอนุญาตค่า NULL (amount และ official_number) ตั้งค่าถูกต้องหรือไม่
SELECT
  TABLE_NAME,
  COLUMN_NAME,
  COLUMN_TYPE,
  IS_NULLABLE,
  CASE
    WHEN IS_NULLABLE = 'YES' THEN 'PASS (Allows NULL)'
    ELSE 'CRITICAL BLOCKER (Must allow NULL)'
  END AS VALIDATION_STATUS
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'procurements'
  AND COLUMN_NAME IN ('amount', 'official_number');

-- 4. ตรวจสอบจำนวนข้อมูลปัจจุบันในตารางหลักทั้ง 8 ตาราง
SELECT 'work_groups' AS table_name, COUNT(*) AS total_rows FROM work_groups
UNION ALL
SELECT 'departments', COUNT(*) FROM departments
UNION ALL
SELECT 'procurement_categories', COUNT(*) FROM procurement_categories
UNION ALL
SELECT 'users', COUNT(*) FROM users
UNION ALL
SELECT 'procurements', COUNT(*) FROM procurements
UNION ALL
SELECT 'considerations', COUNT(*) FROM considerations
UNION ALL
SELECT 'receivings', COUNT(*) FROM receivings
UNION ALL
SELECT 'audit_logs', COUNT(*) FROM audit_logs;

-- 5. ตรวจสอบรายการ consideratons และ receivings เดิมที่เชื่อมด้วย request_id (กรณี procurement_id เป็น NULL)
SELECT
  'considerations_without_procurement_id' AS check_item,
  COUNT(*) AS record_count
FROM considerations
WHERE procurement_id IS NULL OR TRIM(procurement_id) = ''
UNION ALL
SELECT
  'receivings_without_procurement_id' AS check_item,
  COUNT(*) AS record_count
FROM receivings
WHERE procurement_id IS NULL OR TRIM(procurement_id) = '';

-- 6. ตรวจสอบ Indexes ปัจจุบันทั้งหมดในฐานข้อมูล
SELECT
  TABLE_NAME,
  INDEX_NAME,
  NON_UNIQUE,
  SEQ_IN_INDEX,
  COLUMN_NAME
FROM INFORMATION_SCHEMA.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;
