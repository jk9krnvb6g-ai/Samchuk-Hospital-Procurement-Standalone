/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [SHARED TYPES] โครงสร้างชนิดข้อมูลกลางของระบบ (TypeScript Domain Models & Interfaces)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้กำหนดโครงสร้างข้อมูล (Data Contracts) ที่ใช้สื่อสารกันระหว่างฝั่ง Backend (`/backend`)
 * และฝั่ง Frontend (`/src`) เพื่อให้ TypeScript ตรวจสอบความถูกต้องของข้อมูลได้ครบทุกจุด
 */

/**
 * บทบาทของผู้ใช้งานในระบบ (Role-Based Access Control — RBAC)
 * - ADMIN     : ผู้ดูแลระบบสูงสุด (เข้าถึงได้ครบทั้ง 10 เมนู, อนุมัติผู้ใช้, ปลดล็อกเอกสาร, กู้คืนถังขยะ, สำรองข้อมูล)
 * - USER      : เจ้าหน้าที่พัสดุ/เจ้าหน้าที่ประจำฝ่าย (บันทึก/แก้ไขทะเบียนคุม PO, HO, OTHER ในหน่วยงานตนเอง)
 * - EXECUTIVE : ผู้บริหารโรงพยาบาล (ดู Dashboard ภาพรวม, Executive Dashboard 4 ไตรมาส และรายงานสรุปแบบ Read-Only)
 */
export type UserRole = 'ADMIN' | 'USER' | 'EXECUTIVE';

/**
 * สถานะบัญชีผู้ใช้งาน
 * - ACTIVE    : อนุมัติแล้ว สามารถเข้าสู่ระบบได้ตามปกติ
 * - PENDING   : ลงทะเบียนใหม่ อยู่ระหว่างรอผู้ดูแลระบบ (ADMIN) ตรวจสอบและอนุมัติสิทธิ์
 * - SUSPENDED : ถูกระงับสิทธิ์การใช้งานชั่วคราวหรือไม่อนุมัติคำขอ
 */
export type UserStatus = 'ACTIVE' | 'PENDING' | 'SUSPENDED';

/**
 * ประเภทสมุดทะเบียนคุมพัสดุทั้ง 3 หมวดหลัก
 * - PURCHASE : ทะเบียนคุมจัดซื้อ (Purchase Orders — PO)
 * - HIRING   : ทะเบียนคุมจัดจ้าง (Hiring Orders — HO)
 * - OTHER    : ทะเบียนคุมอื่นๆ / คำสั่งแต่งตั้ง / หนังสืออ้างอิงภายใน (OTHER)
 */
export enum RecordType {
  PURCHASE = 'PURCHASE',
  HIRING = 'HIRING',
  OTHER = 'OTHER',
}

/**
 * สถานะความคืบหน้าของเอกสารจัดซื้อจัดจ้าง 3 ขั้นตอน (3-Step Workflow State)
 * - PENDING_CONSIDERATION : ขั้นที่ 1 — ออกเลขคำขอแล้ว รอรายงานขอซื้อ/ขอจ้าง (ผลพิจารณา)
 * - PENDING_RECEIVING     : ขั้นที่ 2 — บันทึกรายงานขอซื้อ/ขอจ้างแล้ว รอตรวจรับพัสดุ
 * - RECEIVED              : ขั้นที่ 3 — ตรวจรับพัสดุครบถ้วนสมบูรณ์แล้ว (ครบ 3 ขั้นตอน)
 * - LOCKED                : เอกสารถูกล็อกหลังตรวจสอบความถูกต้องเรียบร้อยแล้ว
 * - DELETED               : เอกสารถูกย้ายเข้าถังขยะกู้คืนข้อมูล (Soft Delete)
 */
export type ProcurementState =
  | 'REQUESTED'
  | 'PO_ISSUED'
  | 'CONSIDERED'
  | 'PENDING_CONSIDERATION'
  | 'PENDING_RECEIVING'
  | 'PENDING_RECEIPT'
  | 'RECEIVED'
  | 'LOCKED'
  | 'DELETED'
  | 'DELETED_RECYCLED';

/**
 * โครงสร้างข้อมูลกลุ่มงานของโรงพยาบาล (ตาราง `work_groups`)
 */
export interface WorkGroup {
  id: string;
  name: string;
  prefix: string; // ตัวย่อสำหรับออกเลข PO/HO/OTHER เช่น "บท" หรือ "พด."
  isActive: boolean;
  referenceCount?: number; // จำนวนฝ่าย/งานที่สังกัดอยู่ภายใต้กลุ่มงานนี้
}

/**
 * โครงสร้างข้อมูลฝ่าย/งาน (ตาราง `departments`)
 */
export interface Department {
  id: string;
  name: string;
  prefix: string; // ตัวย่อของฝ่าย/งาน เช่น "พด", "กง", "ซบ"
  requestPrefix: string; // คำนำหน้าเลขที่หนังสือคำขอ เช่น "สพ ๐๐๓๓.๐๖/๑/๒/"
  workGroupId: string; // รหัสกลุ่มงานต้นสังกัด
  workGroupName?: string;
  isActive: boolean;
  referenceCount?: number;
}

/**
 * โครงสร้างข้อมูลหมวดพัสดุ (ตาราง `procurement_categories`)
 */
export interface ProcurementCategory {
  id: string;
  name: string;
  departmentId: string;
  isActive: boolean;
  referenceCount?: number;
}

/**
 * โครงสร้างข้อมูลผู้ใช้งานระบบ (ตาราง `users`)
 */
export interface User {
  id: string;
  username: string;
  name: string;
  email: string;
  role: UserRole;
  departmentId: string;
  departmentName?: string;
  workGroupId?: string;
  workGroupName?: string;
  status: UserStatus;
  providerId?: string | null;
  position?: string | null;
  licenseNo?: string | null;
  approvedBy?: string | null;
  approvedAt?: number | null;
  createdAt: number;
  updatedAt?: number;
}

/**
 * ข้อมูลเอกสารเชื่อมโยงขั้นตอนที่ 2: รายงานขอซื้อ/ขอจ้าง (ตาราง `considerations`)
 */
export interface ConsiderationInfo {
  id?: string;
  procurementId?: string;
  requestId: string;
  considerationNumber: string;
  considerationDate: string;
  createdBy?: string;
  updatedAt?: number;
}

/**
 * ข้อมูลเอกสารเชื่อมโยงขั้นตอนที่ 3: การตรวจรับพัสดุ/ใบส่งของ (ตาราง `receivings`)
 */
export interface ReceivingInfo {
  id?: string;
  procurementId?: string;
  requestId: string;
  deliveryNoteNo: string;
  receiveDate: string;
  createdBy?: string;
  updatedAt?: number;
}

/**
 * โครงสร้างข้อมูลรายการทะเบียนคุมพัสดุหลัก (ตาราง `procurements` พร้อมผสานข้อมูลที่เกี่ยวข้อง)
 *
 * หมายเหตุสำคัญเกี่ยวกับฟิลด์ `amount`:
 *   - `amount === null` : หมายถึง "ไม่ระบุจำนวนเงิน" (เว้นว่างไว้ เช่น คำสั่งแต่งตั้งคณะกรรมการ)
 *   - `amount === 0`    : หมายถึง "จำนวนเงิน 0.00 บาท" (ศูนย์บาทถ้วน เช่น รับบริจาค)
 *   - `amount >= 1`     : หมายถึง มีจำนวนเงินตั้งแต่ 1 บาทขึ้นไป (ออกเลข PO/HO อัตโนมัติ)
 */
export interface ProcurementRecord {
  id: string;
  requestId: string;
  requestDate: string;
  fiscalYear: number;
  category: string;
  itemCount: number;
  amount: number | null;
  company: string;
  remarks: string;
  officialNumber?: string | null;
  type: RecordType;
  departmentId?: string;
  departmentName?: string;
  workGroupId?: string;
  workGroupName?: string;
  workGroupPrefix?: string;
  createdBy: string;
  createdByName?: string;
  createdAt: number;
  updatedAt?: number;
  isDeleted?: boolean;
  deletedAt?: number | null;
  deletedBy?: string | null;
  deleteReason?: string | null;
  isLocked?: boolean;
  lockedAt?: number | null;
  lockedBy?: string | null;
  lockReason?: string | null;
  state: ProcurementState;
  hasChronologyWarning?: boolean;
  consideration?: ConsiderationInfo | null;
  receiving?: ReceivingInfo | null;
}

/**
 * รายละเอียดประกอบการยืนยันบันทึกข้อมูลลงวันที่ย้อนหลัง (Soft Chronology Warning)
 */
export interface BackdateWarningDetails {
  step: 'PROCUREMENT_CREATE' | 'PROCUREMENT_EDIT' | 'CONSIDERATION' | 'RECEIVING';
  requestedDate: string;
  latestDate: string;
  latestNumber?: string | null;
  latestRequestId?: string | null;
  expectedRequestId?: string | null;
  expectedOfficialNumber?: string | null;
  expectedDocumentNumber?: string | null;
  fiscalYear: number;
  issuesNumber: boolean;
  recordType?: RecordType | string;
}

/**
 * ประเภทเหตุการณ์ที่บันทึกในประวัติการใช้งานระบบ (ตาราง `audit_logs`)
 */
export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'SOFT_DELETE'
  | 'RESTORE'
  | 'PERMANENT_DELETE'
  | 'LOCK'
  | 'UNLOCK'
  | 'LOGIN'
  | 'LOGOUT'
  | 'REGISTER'
  | 'USER_APPROVE'
  | 'USER_REJECT'
  | 'USER_UPDATE'
  | 'MASTER_DATA_UPDATE'
  | 'BACKUP_CREATE'
  | 'BACKUP_RESTORE'
  | 'SECURITY_ALERT';

/**
 * รายละเอียดการแก้ไขข้อมูลรายฟิลด์ (Field-Level Diff)
 */
export interface AuditFieldChange {
  field: string;
  label: string;
  oldValue: any;
  newValue: any;
}

/**
 * โครงสร้างข้อมูลประวัติการใช้งานระบบ (Audit Log Entry)
 */
export interface AuditLog {
  id: string;
  timestamp: number;
  userId: string;
  userName: string;
  action: AuditAction;
  recordId?: string | null;
  requestId?: string | null;
  details: string;
  changes?: AuditFieldChange[];
}

/**
 * โครงสร้างข้อมูลประวัติการสำรองข้อมูลฝั่งเซิร์ฟเวอร์ (ตาราง `backup_history`)
 */
export interface BackupHistoryItem {
  id: string;
  filename: string;
  createdAt: number;
  createdBy: string;
  checksumSha256: string;
  sizeBytes: number;
  recordCounts: {
    workGroups: number;
    departments: number;
    categories: number;
    users: number;
    procurements: number;
    considerations: number;
    receivings: number;
    auditLogs: number;
    sequences: number;
  };
  notes?: string | null;
}

/**
 * ชื่อเทียบเท่าสำหรับข้อมูลประวัติไฟล์สำรองข้อมูล (BackupMetadata)
 */
export type BackupMetadata = BackupHistoryItem;

/**
 * โครงสร้างข้อมูลสรุปสำหรับหน้า Dashboard ภาพรวมระบบ (`/api/Procurement/dashboard/summary`)
 */
export interface DashboardSummaryResponse {
  fiscalYear: number;
  availableFiscalYears: number[];
  byType: {
    [key in RecordType]: {
      totalCount: number;
      knownAmountTotal: string;
      unvaluedCount: number;
      zeroAmountCount: number;
      pendingConsiderationCount: number;
      pendingReceivingCount: number;
      receivedCount: number;
    };
  };
  totals: {
    allCount: number;
    knownAmountTotal: string;
    unvaluedCount: number;
    zeroAmountCount: number;
    committedAmountTotal: string;
    receivedAmountTotal: string;
    pendingConsiderationCount: number;
    pendingReceivingCount: number;
    receivedCount: number;
    lockedCount: number;
  };
  recentRecords: ProcurementRecord[];
}

/**
 * โครงสร้างข้อมูลวิเคราะห์เชิงลึกสำหรับหน้า Executive Dashboard (`/api/Procurement/dashboard/executive`)
 */
export interface ExecutiveAnalyticsResponse {
  fiscalYear: number;
  quarter: 'ALL' | 'Q1' | 'Q2' | 'Q3' | 'Q4';
  allocatedBudget: string | null;
  kpis: {
    totalRecords: number;
    poCount: number;
    poAmount: string;
    hoCount: number;
    hoAmount: string;
    otherCount: number;
    otherAmount: string;
    totalCommittedAmount: string;
    totalReceivedAmount: string;
    unvaluedRecordsCount: number;
    zeroAmountRecordsCount: number;
    highValueCount: number;
    highValueAmount: string;
    pendingConsiderationCount: number;
    pendingReceivingCount: number;
  };
  quarterlyMatrix: Array<{
    quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
    label: string;
    months: string;
    count: number;
    poAmount: string;
    hoAmount: string;
    totalAmount: string;
    receivedAmount: string;
    unvaluedCount: number;
    completedCount: number;
  }>;
  monthlySeries: Array<{
    monthKey: string;
    monthLabel: string;
    poAmount: number;
    hoAmount: number;
    otherAmount: number;
    totalCount: number;
  }>;
  topCategories: Array<{
    category: string;
    count: number;
    totalAmount: number;
    unvaluedCount: number;
  }>;
  byWorkGroup: Array<{
    workGroupId: string;
    workGroupName: string;
    prefix: string;
    count: number;
    totalAmount: number;
    receivedAmount: number;
    unvaluedCount: number;
  }>;
  highValueItems: ProcurementRecord[];
  pendingItems: ProcurementRecord[];
}

/**
 * ชื่อเทียบเท่าสำหรับข้อมูลตอบกลับของหน้า Executive Dashboard
 */
export type ExecutiveDashboardResponse = ExecutiveAnalyticsResponse;
