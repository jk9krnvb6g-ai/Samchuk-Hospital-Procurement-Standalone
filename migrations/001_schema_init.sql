-- =============================================================================
-- Samchuk Hospital Procurement Registry System — Standalone Rebuild
-- File: migrations/001_schema_init.sql
-- Safe, non-destructive schema initialization for MySQL 8.0+ / MariaDB 10.6+
-- IMPORTANT: Contains NO DROP DATABASE, NO TRUNCATE, and NO destructive commands.
-- =============================================================================

CREATE DATABASE IF NOT EXISTS `procurement_standalone_test`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `procurement_standalone_test`;

-- 1. Work Groups (กลุ่มงาน)
CREATE TABLE IF NOT EXISTS `work_groups` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `prefix` VARCHAR(30) NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Departments (ฝ่าย/งาน)
CREATE TABLE IF NOT EXISTS `departments` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `prefix` VARCHAR(50) NULL,
  `request_prefix` VARCHAR(100) NULL,
  `work_group_id` VARCHAR(50) NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  INDEX `idx_departments_work_group` (`work_group_id`),
  CONSTRAINT `fk_departments_work_group`
    FOREIGN KEY (`work_group_id`) REFERENCES `work_groups` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Procurement Categories (หมวดพัสดุ)
CREATE TABLE IF NOT EXISTS `procurement_categories` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `department_id` VARCHAR(50) NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  INDEX `idx_categories_department` (`department_id`),
  CONSTRAINT `fk_categories_department`
    FOREIGN KEY (`department_id`) REFERENCES `departments` (`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Users (ผู้ใช้งาน)
CREATE TABLE IF NOT EXISTS `users` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `username` VARCHAR(100) NOT NULL UNIQUE,
  `password` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `email` VARCHAR(255) NULL,
  `role` ENUM('ADMIN', 'USER', 'EXECUTIVE') NOT NULL DEFAULT 'USER',
  `department_id` VARCHAR(50) NULL,
  `status` ENUM('PENDING', 'ACTIVE', 'SUSPENDED') NOT NULL DEFAULT 'PENDING',
  `provider_id` VARCHAR(100) NULL,
  `position` VARCHAR(150) NULL,
  `license_no` VARCHAR(100) NULL,
  `approved_by` VARCHAR(50) NULL,
  `approved_at` BIGINT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  INDEX `idx_users_department` (`department_id`),
  INDEX `idx_users_status_role` (`status`, `role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Procurements (ทะเบียนหลัก PO / HO / OTHER)
-- Note: amount is DECIMAL(15,2) NULL to distinguish NULL ("ไม่ระบุจำนวนเงิน") from 0.00 ("0 บาท")
CREATE TABLE IF NOT EXISTS `procurements` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `request_id` VARCHAR(100) NOT NULL,
  `request_date` VARCHAR(20) NOT NULL,
  `fiscal_year` INT NOT NULL,
  `category` VARCHAR(255) NOT NULL,
  `item_count` INT NOT NULL DEFAULT 1,
  `amount` DECIMAL(15, 2) NULL DEFAULT NULL,
  `company` VARCHAR(255) NULL,
  `remarks` TEXT NULL,
  `official_number` VARCHAR(100) NULL,
  `type` ENUM('PURCHASE', 'HIRING', 'OTHER') NOT NULL DEFAULT 'PURCHASE',
  `department_id` VARCHAR(50) NULL,
  `created_by` VARCHAR(50) NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  `is_deleted` TINYINT(1) NOT NULL DEFAULT 0,
  `deleted_at` BIGINT NULL,
  `deleted_by` VARCHAR(100) NULL,
  `delete_reason` TEXT NULL,
  `is_locked` TINYINT(1) NOT NULL DEFAULT 0,
  `locked_at` BIGINT NULL,
  `locked_by` VARCHAR(100) NULL,
  `lock_reason` TEXT NULL,
  INDEX `idx_procurements_type_fy` (`type`, `fiscal_year`, `is_deleted`),
  INDEX `idx_procurements_req_date` (`request_date`),
  INDEX `idx_procurements_req_id` (`request_id`),
  INDEX `idx_procurements_dept` (`department_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Considerations (รายงานขอซื้อ/ขอจ้าง / ผลการพิจารณา)
CREATE TABLE IF NOT EXISTS `considerations` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `procurement_id` VARCHAR(50) NOT NULL UNIQUE,
  `request_id` VARCHAR(100) NOT NULL,
  `consideration_number` VARCHAR(100) NOT NULL,
  `consideration_date` VARCHAR(20) NOT NULL,
  `created_by` VARCHAR(50) NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  INDEX `idx_considerations_req_id` (`request_id`),
  INDEX `idx_considerations_date` (`consideration_date`),
  CONSTRAINT `fk_considerations_procurement`
    FOREIGN KEY (`procurement_id`) REFERENCES `procurements` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Receivings (ผลพิจารณา / การตรวจรับพัสดุ)
CREATE TABLE IF NOT EXISTS `receivings` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `procurement_id` VARCHAR(50) NOT NULL UNIQUE,
  `request_id` VARCHAR(100) NOT NULL,
  `delivery_note_no` VARCHAR(100) NOT NULL,
  `receive_date` VARCHAR(20) NOT NULL,
  `created_by` VARCHAR(50) NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  INDEX `idx_receivings_req_id` (`request_id`),
  INDEX `idx_receivings_date` (`receive_date`),
  CONSTRAINT `fk_receivings_procurement`
    FOREIGN KEY (`procurement_id`) REFERENCES `procurements` (`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Audit Logs (ประวัติการกระทำ — Append-Only)
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `timestamp` BIGINT NOT NULL,
  `user_id` VARCHAR(50) NOT NULL,
  `user_name` VARCHAR(255) NOT NULL,
  `action` VARCHAR(50) NOT NULL,
  `record_id` VARCHAR(50) NULL,
  `request_id` VARCHAR(100) NULL,
  `details` TEXT NOT NULL,
  `changes` JSON NULL,
  INDEX `idx_audit_timestamp` (`timestamp` DESC),
  INDEX `idx_audit_record_id` (`record_id`),
  INDEX `idx_audit_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Document Sequences (ควบคุมเลขรันแบบ Atomic Transaction ป้องกันเลขซ้ำและไม่นำเลขที่ลบกลับมาใช้ซ้ำ)
CREATE TABLE IF NOT EXISTS `document_sequences` (
  `scope_type` VARCHAR(50) NOT NULL,
  `fiscal_year` INT NOT NULL,
  `scope_key` VARCHAR(120) NOT NULL,
  `current_seq` INT NOT NULL DEFAULT 0,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`scope_type`, `fiscal_year`, `scope_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Sessions (จัดการ Session / Token Invalidation ฝั่ง Server)
CREATE TABLE IF NOT EXISTS `sessions` (
  `token_hash` VARCHAR(128) NOT NULL PRIMARY KEY,
  `user_id` VARCHAR(50) NOT NULL,
  `expires_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  `revoked_at` BIGINT NULL,
  `ip_address` VARCHAR(64) NULL,
  `user_agent` VARCHAR(255) NULL,
  INDEX `idx_sessions_user` (`user_id`),
  INDEX `idx_sessions_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. App Settings (การตั้งค่าธุรกิจและงบประมาณจัดสรรรายปี)
CREATE TABLE IF NOT EXISTS `app_settings` (
  `setting_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `setting_value` TEXT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  `updated_by` VARCHAR(50) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Backup History (ประวัติการสำรองและกู้คืนข้อมูลฝั่ง Server)
CREATE TABLE IF NOT EXISTS `backup_history` (
  `id` VARCHAR(50) NOT NULL PRIMARY KEY,
  `filename` VARCHAR(255) NOT NULL,
  `created_at` BIGINT NOT NULL,
  `created_by` VARCHAR(100) NOT NULL,
  `checksum_sha256` VARCHAR(64) NOT NULL,
  `size_bytes` BIGINT NOT NULL,
  `record_counts` JSON NOT NULL,
  `notes` TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Schema Migrations Tracking
CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `version` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` BIGINT NOT NULL,
  `checksum` VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
