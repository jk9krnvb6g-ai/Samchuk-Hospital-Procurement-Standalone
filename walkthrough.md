# Walkthrough — Samchuk Hospital Procurement Standalone (Production Hardening V1.0)

# Security Summary

## 1. Security Hardening & Vulnerability Remediation Overview
- **Fail-Closed Production Architecture (`backend/db.ts`, `backend/app.ts`)**:
  - Enforced strict production startup validation (`validateProductionDatabaseEnv` and `validateHttpsCredentials`): when `NODE_ENV=production`, the server refuses to boot unless `PROCUREMENT_DB_ENGINE=mysql`, `ALLOW_SQLITE_FALLBACK=false`, `USE_MOCK_DATA=false`, `SKIP_INITIAL_SEED=true`, `AUTO_MIGRATE=false`, `AUTO_BACKFILL=false`, and `HTTPS_ENABLED=true` with a cryptographically valid certificate/key pair (`tls.createSecureContext`).
- **Sensitive Path Blocking (`backend/app.ts`)**:
  - Added an early HTTP security guard middleware blocking requests to `/.env*`, `/*.sqlite*`, `/*.db`, `/*.key`, `/*.pem`, `/*.pfx`, `/*.crt`, `/data/*`, `/backups/*`, `/backend/*`, `/migrations/*`, `/scripts/*`, `/deployment/*`, and `/service/*` with `HTTP 403 Forbidden` and security event logging (`security.log`).
- **Path Traversal Prevention (`backend/routes.ts`)**:
  - Secured backup download, restore, and delete endpoints via `resolveSafeBackupFilePath()`, stripping directory components with `path.basename()`, enforcing `.json` extension validation, and verifying confinement inside `BACKUP_DIR` via `path.resolve()`.
- **Concurrency & Deadlock Prevention (`backend/db.ts`)**:
  - Hardened Thai Master Sequence (`MASTER_SEQ`) and Official Number (`OFFICIAL_PO`, `OFFICIAL_HO`, `OFFICIAL_OTHER`) generation using `INSERT IGNORE INTO document_sequences` followed by `SELECT current_seq ... FOR UPDATE` and automatic deadlock retry (`ER_LOCK_DEADLOCK` / `ER_LOCK_WAIT_TIMEOUT`) in `withTransaction()`.
- **Secret Redaction & Rotating Audit Logs (`backend/logger.ts`)**:
  - Implemented recursive key redaction (`redactSecrets`) across `application.log`, `error.log`, `access.log`, and `security.log`, automatically masking any field matching `password`, `secret`, `token`, `authorization`, `cookie`, `passphrase`, or `private_key`.

## PoC Verification

All security controls, fail-closed guards, RBAC boundaries, and concurrency locks are verified via automated tests in `tests/procurement.test.ts` (45 test cases across 13 suites):

1. **Fail-Closed Production Configuration PoC (`Suite 11`)**:
   - Verified `validateProductionDatabaseEnv()` throws fatal errors when `PROCUREMENT_DB_ENGINE !== 'mysql'`, `ALLOW_SQLITE_FALLBACK === 'true'`, `USE_MOCK_DATA === 'true'`, `AUTO_MIGRATE === 'true'`, `AUTO_BACKFILL === 'true'`, or `SKIP_INITIAL_SEED !== 'true'` under `NODE_ENV=production`.
   - Verified `validateHttpsCredentials()` blocks startup when `HTTPS_ENABLED !== 'true'` in production or when certificate/key pairs are missing or mismatched.
2. **Sensitive File Exposure & Path Traversal PoC (`Suite 10`)**:
   - Verified `GET /.env`, `GET /.env.production`, `GET /data/procurement_standalone.sqlite`, `GET /certs/server.key`, and `GET /backups/dump.json` return `HTTP 403 Forbidden`.
   - Verified backup download/delete requests with traversal payloads stay confined to `BACKUP_DIR` and never access arbitrary filesystem paths.
3. **RBAC & Cross-Department Isolation PoC (`Suite 4` & `Suite 5`)**:
   - Verified `USER` accounts cannot access `/api/Procurement/users`, `/api/Procurement/backups`, `/api/Procurement/records/trash`, or modify/delete records belonging to other departments (`HTTP 403`).
   - Verified `EXECUTIVE` accounts are strictly read-only (`HTTP 403` on all write endpoints).
4. **High-Concurrency Document Numbering PoC (`Suite 9`)**:
   - Executed 100 concurrent `POST /api/Procurement/records` requests and verified 100 unique Thai master sequence numbers (`๑`..`๑๐๐`) and unique official numbers with zero duplicates or gaps.
