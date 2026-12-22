/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Menus 3, 4, 5: Core Procurement Registry View (PO / HO / OTHER — Enterprise Design System)
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  DollarSign,
  Download,
  Edit2,
  Eye,
  FileCheck,
  FileText,
  History,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import {
  getFiscalYear,
  parseMasterSequenceNumber,
  thaiBahtText,
} from '../shared/numbering';
import {
  BackdateWarningDetails,
  Department,
  ProcurementCategory,
  ProcurementRecord,
  RecordType,
  User,
  WorkGroup,
} from '../types';
import {
  EnterpriseAlert,
  EnterprisePageHeader,
  SortableHeaderCell,
  WorkflowStatusIndicator,
} from './ui/EnterpriseUI';

export interface ProcurementCategoryOption {
  key: string;
  value: string;
  label: string;
  isHistorical: boolean;
}

export function buildProcurementCategoryOptions(
  categories: ProcurementCategory[],
  editingCategory?: string | null
): {
  options: ProcurementCategoryOption[];
  hasActiveCategories: boolean;
} {
  const seen = new Set<string>();
  const activeOptions: ProcurementCategoryOption[] = [];

  for (const c of categories) {
    if (!c.isActive) continue;
    const trimmed = (c.name || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    activeOptions.push({
      key: c.id,
      value: c.name,
      label: c.name,
      isHistorical: false,
    });
  }

  const options = [...activeOptions];
  const saved = editingCategory ?? '';
  if (saved.trim() !== '' && !activeOptions.some((opt) => opt.value === saved)) {
    const knownInactive = categories.some(
      (c) => !c.isActive && (c.name || '').trim() === saved.trim()
    );
    options.unshift({
      key: `historical-${saved}`,
      value: saved,
      label: knownInactive
        ? `${saved} (ปิดใช้งานแล้ว)`
        : `${saved} (หมวดเดิม)`,
      isHistorical: true,
    });
  }

  return {
    options,
    hasActiveCategories: activeOptions.length > 0,
  };
}

interface Props {
  type: RecordType;
  currentUser: User;
  workGroups: WorkGroup[];
  departments: Department[];
  categories: ProcurementCategory[];
  initialFilterState?: string;
  initialFiscalYear?: number;
  onInspectHistory: (record: ProcurementRecord) => void;
  onDataChanged?: () => void;
}

type AmountMode = 'VALUED' | 'UNVALUED_NULL' | 'ZERO_BAHT';

export const ProcurementRegistryView: React.FC<Props> = ({
  type,
  currentUser,
  workGroups,
  departments,
  categories,
  initialFilterState = 'ALL',
  initialFiscalYear,
  onInspectHistory,
  onDataChanged,
}) => {
  const [records, setRecords] = useState<ProcurementRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filters, Sorting & Table UX State
  const [fiscalYear, setFiscalYear] = useState<string>(
    initialFiscalYear ? String(initialFiscalYear) : String(getFiscalYear())
  );
  const [workGroupFilter, setWorkGroupFilter] = useState<string>('ALL');
  const [departmentFilter, setDepartmentFilter] = useState<string>('ALL');
  const [stateFilter, setStateFilter] = useState<string>(initialFilterState);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [sortField, setSortField] = useState<string>('requestId');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [density, setDensity] = useState<'comfortable' | 'compact'>(
    'comfortable'
  );
  const [mobileViewMode, setMobileViewMode] = useState<'CARDS' | 'TABLE'>(
    'CARDS'
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [drawerRecord, setDrawerRecord] = useState<ProcurementRecord | null>(
    null
  );
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(15);

  // Column visibility
  const [showColMenu, setShowColMenu] = useState(false);
  const [cols, setCols] = useState({
    requestDate: true,
    requestId: true,
    officialNumber: true,
    consideration: true,
    receiving: true,
    category: true,
    itemCount: true,
    amount: true,
    company: true,
    remarks: true,
    department: true,
    createdByName: true,
  });

  // Create / Edit Modal State
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isFormDirty, setIsFormDirty] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [editingRecord, setEditingRecord] =
    useState<ProcurementRecord | null>(null);
  const [amountMode, setAmountMode] = useState<AmountMode>('VALUED');
  const [showConfirmSave, setShowConfirmSave] = useState<boolean>(false);
  const [formData, setFormData] = useState({
    requestDate: new Date().toISOString().split('T')[0],
    category: '',
    itemCount: 1,
    amountInput: '',
    company: '',
    remarks: '',
    departmentId: currentUser.departmentId || 'dept_1',
    considerationDate: '',
    considerationNumber: '',
    receiveDate: '',
    deliveryNoteNo: '',
  });
  const [numberPreview, setNumberPreview] = useState<{
    fiscalYear: number;
    previewRequestId: string;
    previewOfficialNumber: string | null;
  } | null>(null);
  const [chronologyWarningModal, setChronologyWarningModal] = useState<{
    target: 'MAIN_FORM' | 'LINKED_DOC';
    message: string;
    details?: BackdateWarningDetails;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [docModalError, setDocModalError] = useState<string | null>(null);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);

  const fiscalYearOptions = useMemo(() => {
    const currentFy = getFiscalYear();
    const yearSet = new Set<number>([
      currentFy + 1,
      currentFy,
      currentFy - 1,
      currentFy - 2,
      currentFy - 3,
    ]);
    if (initialFiscalYear) yearSet.add(initialFiscalYear);
    if (fiscalYear !== 'ALL' && /^\d{4}$/.test(fiscalYear)) {
      yearSet.add(Number(fiscalYear));
    }
    return Array.from(yearSet).sort((a, b) => b - a);
  }, [initialFiscalYear, fiscalYear]);

  const categoryDropdown = useMemo(
    () => buildProcurementCategoryOptions(categories, editingRecord?.category),
    [categories, editingRecord]
  );

  // Quick Linked Document Modal (Consideration / Receiving)
  const [docModal, setDocModal] = useState<{
    mode: 'CONSIDERATION' | 'RECEIVING';
    record: ProcurementRecord;
    date: string;
    number: string;
  } | null>(null);

  const openLinkedDocModal = (
    mode: 'CONSIDERATION' | 'RECEIVING',
    record: ProcurementRecord
  ) => {
    setDocModalError(null);
    setChronologyWarningModal(null);
    if (mode === 'CONSIDERATION') {
      setDocModal({
        mode,
        record,
        date:
          record.consideration?.considerationDate ||
          new Date().toISOString().split('T')[0],
        number: record.consideration?.considerationNumber || '',
      });
    } else {
      setDocModal({
        mode,
        record,
        date:
          record.receiving?.receiveDate ||
          new Date().toISOString().split('T')[0],
        number: record.receiving?.deliveryNoteNo || '',
      });
    }
  };

  // Lock / Unlock Modal
  const [lockModal, setLockModal] = useState<{
    record: ProcurementRecord;
    targetLock: boolean;
    reason: string;
  } | null>(null);

  // Soft Delete Modal
  const [deleteModal, setDeleteModal] = useState<{
    record: ProcurementRecord;
    reason: string;
  } | null>(null);

  // Official Voucher Print Modal
  const [voucherRecord, setVoucherRecord] =
    useState<ProcurementRecord | null>(null);

  const canWrite = currentUser.role === 'ADMIN' || currentUser.role === 'USER';
  const isAdminOrExec =
    currentUser.role === 'ADMIN' || currentUser.role === 'EXECUTIVE';

  useEffect(() => {
    setStateFilter(initialFilterState || 'ALL');
    setSelectedIds(new Set());
    setDrawerRecord(null);
  }, [initialFilterState, type]);

  useEffect(() => {
    if (initialFiscalYear) {
      setFiscalYear(String(initialFiscalYear));
    }
  }, [initialFiscalYear]);

  const labels = useMemo(() => {
    if (type === RecordType.HIRING) {
      return {
        title: 'ทะเบียนคุมจัดจ้าง (Hiring Orders)',
        subtitle:
          'บริหารจัดการเลขที่คำขอจ้าง เลขสั่งจ้าง รายงานขอจ้าง และผลพิจารณาขอจ้าง',
        requestIdLabel: 'กำหนดขอบเขตงานขอจ้าง / วันที่',
        officialLabel: 'เลขสั่งจ้าง',
        considerationLabel: 'รายงานขอจ้าง / วันที่',
        receivingLabel: 'ผลพิจารณาขอจ้าง / วันที่',
        vendorLabel: 'ผู้รับจ้าง / บริษัท',
        createBtn: 'บันทึกใหม่',
        createBtnClass: 'bg-[#0F172A] hover:bg-slate-800 text-white shadow-sm',
        officialBadgeClass: 'text-slate-900 font-bold',
      };
    }
    if (type === RecordType.OTHER) {
      return {
        title: 'ทะเบียนคุมอื่นๆ (Other Registry)',
        subtitle:
          'ควบคุมเลขที่เอกสารงานพัสดุทั่วไป คำสั่งแต่งตั้ง และออกเลขที่อ้างอิงทันทีเมื่อขอเลข',
        requestIdLabel: 'กำหนดขอบเขตงาน / วันที่',
        officialLabel: 'เลขสั่งซื้อ/จ้าง/อ้างอิง',
        considerationLabel: 'รายงานขอ / วันที่',
        receivingLabel: 'ผลพิจารณา / วันที่',
        vendorLabel: 'ผู้เกี่ยวข้อง / หน่วยงาน',
        createBtn: 'บันทึกใหม่',
        createBtnClass: 'bg-amber-600 hover:bg-amber-700 text-white shadow-sm',
        officialBadgeClass: 'text-amber-700 font-bold',
      };
    }
    return {
      title: 'ทะเบียนคุมจัดซื้อ (Purchase Orders)',
      subtitle:
        'บริหารจัดการเลขที่คำขอซื้อ เลขสั่งซื้อ รายงานขอซื้อ และผลพิจารณาขอซื้อ',
      requestIdLabel: 'กำหนดขอบเขตงานขอซื้อ / วันที่',
      officialLabel: 'เลขสั่งซื้อ',
      considerationLabel: 'รายงานขอซื้อ / วันที่',
      receivingLabel: 'ผลพิจารณาขอซื้อ / วันที่',
      vendorLabel: 'บริษัท / ร้านค้า',
      createBtn: 'บันทึกใหม่',
      createBtnClass: 'bg-teal-600 hover:bg-teal-700 text-white shadow-sm',
      officialBadgeClass: 'text-teal-700 font-bold',
    };
  }, [type]);

  const fetchRecords = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        type,
        fiscalYear,
        workGroupId: workGroupFilter,
        departmentId: departmentFilter,
      });
      const res = await apiRequest<{
        success: boolean;
        total: number;
        items: ProcurementRecord[];
      }>(`/procurements?${params.toString()}`);
      const list = res.items || [];
      setRecords(list);
      if (drawerRecord) {
        const updated = list.find((r) => r.id === drawerRecord.id);
        setDrawerRecord(updated || null);
      }
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถโหลดข้อมูลทะเบียนได้');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRecords();
    setPage(1);
  }, [type, fiscalYear, workGroupFilter, departmentFilter]);

  // Live preview of next numbers when creating a new record
  useEffect(() => {
    if (!isFormOpen || editingRecord || !canWrite) {
      setNumberPreview(null);
      return;
    }
    const resolvedAmount =
      amountMode === 'UNVALUED_NULL'
        ? null
        : amountMode === 'ZERO_BAHT'
        ? 0
        : formData.amountInput.trim() === ''
        ? null
        : Number(formData.amountInput);

    apiRequest<{
      success: boolean;
      fiscalYear: number;
      previewRequestId: string;
      previewOfficialNumber: string | null;
    }>('/procurements/preview-numbers', {
      method: 'POST',
      body: JSON.stringify({
        type,
        amount: resolvedAmount,
        requestDate: formData.requestDate,
        departmentId: formData.departmentId,
      }),
    })
      .then((res) => setNumberPreview(res))
      .catch(() => setNumberPreview(null));
  }, [
    isFormOpen,
    editingRecord,
    type,
    amountMode,
    formData.amountInput,
    formData.requestDate,
    formData.departmentId,
    canWrite,
  ]);

  // Counts for Status Filter Tabs
  const counts = useMemo(() => {
    let pendingCons = 0;
    let pendingRecv = 0;
    let received = 0;
    let unvalued = 0;
    let highValue = 0;
    let myItems = 0;

    for (const r of records) {
      if (!r.consideration?.considerationNumber) pendingCons++;
      else if (!r.receiving?.deliveryNoteNo) pendingRecv++;
      else received++;

      if (r.amount === null) unvalued++;
      if (r.amount !== null && Number(r.amount) >= 500_000) highValue++;
      if (r.createdBy === currentUser.id) myItems++;
    }
    return {
      all: records.length,
      pendingCons,
      pendingRecv,
      received,
      unvalued,
      highValue,
      myItems,
    };
  }, [records, currentUser.id]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const filteredRecords = useMemo(() => {
    let list = [...records];
    if (
      stateFilter === 'PENDING_CONSIDERATION' ||
      stateFilter === 'WAITING_CONSIDERATION'
    ) {
      list = list.filter((r) => !r.consideration?.considerationNumber);
    } else if (
      stateFilter === 'PENDING_RECEIVING' ||
      stateFilter === 'WAITING_RECEIVING'
    ) {
      list = list.filter(
        (r) =>
          Boolean(r.consideration?.considerationNumber) &&
          !r.receiving?.deliveryNoteNo
      );
    } else if (stateFilter === 'RECEIVED' || stateFilter === 'COMPLETED') {
      list = list.filter((r) => Boolean(r.receiving?.deliveryNoteNo));
    } else if (stateFilter === 'UNVALUED') {
      list = list.filter((r) => r.amount === null);
    } else if (stateFilter === 'HIGH_VALUE') {
      list = list.filter(
        (r) => r.amount !== null && Number(r.amount) >= 500_000
      );
    } else if (stateFilter === 'MY_ITEMS') {
      list = list.filter((r) => r.createdBy === currentUser.id);
    }

    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      list = list.filter(
        (r) =>
          r.requestId.toLowerCase().includes(q) ||
          r.requestDate.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.company.toLowerCase().includes(q) ||
          r.remarks.toLowerCase().includes(q) ||
          (r.officialNumber && r.officialNumber.toLowerCase().includes(q)) ||
          (r.consideration?.considerationNumber &&
            r.consideration.considerationNumber.toLowerCase().includes(q)) ||
          (r.receiving?.deliveryNoteNo &&
            r.receiving.deliveryNoteNo.toLowerCase().includes(q)) ||
          (r.createdByName && r.createdByName.toLowerCase().includes(q))
      );
    }

    // Apply Column Sorting
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'requestDate') {
        cmp = a.requestDate.localeCompare(b.requestDate);
      } else if (sortField === 'requestId') {
        const seqA = parseMasterSequenceNumber(a.requestId);
        const seqB = parseMasterSequenceNumber(b.requestId);
        cmp = seqA !== seqB ? seqA - seqB : a.requestId.localeCompare(b.requestId);
      } else if (sortField === 'officialNumber') {
        cmp = (a.officialNumber || '').localeCompare(b.officialNumber || '', 'th');
      } else if (sortField === 'category') {
        cmp = (a.category || '').localeCompare(b.category || '', 'th');
      } else if (sortField === 'itemCount') {
        cmp = Number(a.itemCount || 0) - Number(b.itemCount || 0);
      } else if (sortField === 'amount') {
        const valA = a.amount === null || a.amount === undefined ? -1 : Number(a.amount);
        const valB = b.amount === null || b.amount === undefined ? -1 : Number(b.amount);
        cmp = valA - valB;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return list;
  }, [records, stateFilter, searchTerm, currentUser.id, sortField, sortDir]);

  // Financial Summary (strictly distinguishing NULL vs 0 vs >0)
  const financialTotals = useMemo(() => {
    let knownCents = 0;
    let unvaluedCount = 0;
    let zeroCount = 0;
    for (const r of filteredRecords) {
      if (r.amount === null || r.amount === undefined) {
        unvaluedCount++;
      } else if (Number(r.amount) === 0) {
        zeroCount++;
      } else {
        knownCents += Math.round(Number(r.amount) * 100);
      }
    }
    return {
      knownTotal: (knownCents / 100).toFixed(2),
      unvaluedCount,
      zeroCount,
    };
  }, [filteredRecords]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const paginatedRecords = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRecords.slice(start, start + pageSize);
  }, [filteredRecords, page, pageSize]);

  // Multi-select helpers
  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllPage = () => {
    const pageIds = paginatedRecords.map((r) => r.id);
    const allSelected =
      pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageIds.forEach((id) => next.delete(id));
      } else {
        pageIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const openCreateModal = () => {
    setEditingRecord(null);
    setAmountMode(type === RecordType.OTHER ? 'UNVALUED_NULL' : 'VALUED');
    setFormData({
      requestDate: new Date().toISOString().split('T')[0],
      category: '',
      itemCount: 1,
      amountInput: '',
      company: '',
      remarks: '',
      departmentId:
        currentUser.departmentId || departments[0]?.id || 'dept_1',
      considerationDate: '',
      considerationNumber: '',
      receiveDate: '',
      deliveryNoteNo: '',
    });
    setCategoryError(null);
    setFormError(null);
    setShowConfirmSave(false);
    setChronologyWarningModal(null);
    setIsFormDirty(false);
    setShowDiscardConfirm(false);
    setIsFormOpen(true);
  };

  const openEditModal = (rec: ProcurementRecord) => {
    setEditingRecord(rec);
    if (rec.amount === null || rec.amount === undefined) {
      setAmountMode('UNVALUED_NULL');
    } else if (Number(rec.amount) === 0) {
      setAmountMode('ZERO_BAHT');
    } else {
      setAmountMode('VALUED');
    }
    setFormData({
      requestDate: rec.requestDate,
      category: rec.category || '',
      itemCount: rec.itemCount,
      amountInput:
        rec.amount !== null &&
        rec.amount !== undefined &&
        Number(rec.amount) > 0
          ? String(rec.amount)
          : '',
      company: rec.company || '',
      remarks: rec.remarks || '',
      departmentId:
        rec.departmentId || currentUser.departmentId || 'dept_1',
      considerationDate: rec.consideration?.considerationDate || '',
      considerationNumber: rec.consideration?.considerationNumber || '',
      receiveDate: rec.receiving?.receiveDate || '',
      deliveryNoteNo: rec.receiving?.deliveryNoteNo || '',
    });
    setCategoryError(null);
    setFormError(null);
    setShowConfirmSave(false);
    setChronologyWarningModal(null);
    setIsFormDirty(false);
    setShowDiscardConfirm(false);
    setIsFormOpen(true);
  };

  const handleRequestCloseForm = () => {
    if (isFormDirty) {
      setShowDiscardConfirm(true);
    } else {
      setIsFormOpen(false);
    }
  };

  const submitForm = async (forceSave = false) => {
    if (submitLockRef.current) return;

    if (!formData.requestDate || !formData.requestDate.trim()) {
      setShowConfirmSave(false);
      setFormError('กรุณาระบุวันที่คำขอ');
      return;
    }

    if (!formData.category || !formData.category.trim()) {
      setShowConfirmSave(false);
      setCategoryError('กรุณาเลือกหมวดพัสดุ');
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    setError(null);
    setFormError(null);
    setCategoryError(null);

    let finalAmount: number | null = null;
    if (amountMode === 'UNVALUED_NULL') {
      finalAmount = null;
    } else if (amountMode === 'ZERO_BAHT') {
      finalAmount = 0;
    } else {
      if (formData.amountInput.trim() === '') {
        finalAmount = null;
      } else {
        finalAmount = Number(formData.amountInput);
      }
    }

    try {
      let savedFiscalYear: number | undefined;
      if (editingRecord) {
        const res = await apiRequest<{
          success: boolean;
          fiscalYear?: number;
        }>(`/procurements/${editingRecord.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            requestDate: formData.requestDate,
            category: formData.category,
            itemCount: Number(formData.itemCount || 1),
            amount: finalAmount,
            company: formData.company,
            remarks: formData.remarks,
            departmentId: formData.departmentId,
            force: forceSave,
          }),
        });
        savedFiscalYear = res.fiscalYear;
      } else {
        const res = await apiRequest<{
          success: boolean;
          fiscalYear?: number;
        }>('/procurements', {
          method: 'POST',
          body: JSON.stringify({
            requestDate: formData.requestDate,
            category: formData.category,
            itemCount: Number(formData.itemCount || 1),
            amount: finalAmount,
            company: formData.company,
            remarks: formData.remarks,
            type,
            departmentId: formData.departmentId,
            considerationDate: formData.considerationDate || undefined,
            considerationNumber: formData.considerationNumber || undefined,
            receiveDate: formData.receiveDate || undefined,
            deliveryNoteNo: formData.deliveryNoteNo || undefined,
            force: forceSave,
          }),
        });
        savedFiscalYear = res.fiscalYear;
      }

      setIsFormOpen(false);
      setShowConfirmSave(false);
      setChronologyWarningModal(null);
      setFormError(null);
      if (
        savedFiscalYear &&
        fiscalYear !== 'ALL' &&
        String(savedFiscalYear) !== fiscalYear
      ) {
        setFiscalYear(String(savedFiscalYear));
      } else {
        await fetchRecords();
      }
      onDataChanged?.();
    } catch (err: any) {
      const payload = err?.data || err;
      if (payload?.isWarning && !forceSave) {
        setShowConfirmSave(false);
        setChronologyWarningModal({
          target: 'MAIN_FORM',
          message: payload.message || err.message || 'แจ้งเตือนการลงวันที่ย้อนหลัง',
          details: payload.warningDetails,
        });
      } else {
        setShowConfirmSave(false);
        setChronologyWarningModal(null);
        setFormError(payload?.message || err.message || 'ไม่สามารถบันทึกข้อมูลได้');
      }
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  const saveLinkedDoc = async (forceSave = false) => {
    if (!docModal || submitLockRef.current) return;
    if (!docModal.date || !docModal.date.trim()) {
      setDocModalError('กรุณาระบุวันที่เอกสาร');
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    setDocModalError(null);
    setError(null);
    try {
      if (docModal.mode === 'CONSIDERATION') {
        await apiRequest(`/procurements/${docModal.record.id}/consideration`, {
          method: 'PUT',
          body: JSON.stringify({
            considerationDate: docModal.date,
            considerationNumber: docModal.number,
            force: forceSave,
          }),
        });
      } else {
        await apiRequest(`/procurements/${docModal.record.id}/receiving`, {
          method: 'PUT',
          body: JSON.stringify({
            receiveDate: docModal.date,
            deliveryNoteNo: docModal.number,
            force: forceSave,
          }),
        });
      }
      setDocModal(null);
      setChronologyWarningModal(null);
      setDocModalError(null);
      await fetchRecords();
      onDataChanged?.();
    } catch (err: any) {
      const payload = err?.data || err;
      if (payload?.isWarning && !forceSave) {
        setChronologyWarningModal({
          target: 'LINKED_DOC',
          message: payload.message || err.message || 'แจ้งเตือนการลงวันที่ย้อนหลัง',
          details: payload.warningDetails,
        });
      } else {
        setChronologyWarningModal(null);
        setDocModalError(
          payload?.message || err.message || 'บันทึกเอกสารเชื่อมโยงไม่สำเร็จ'
        );
      }
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  const handleSaveLinkedDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveLinkedDoc(false);
  };

  const handleConfirmLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lockModal) return;
    setSaving(true);
    try {
      await apiRequest(`/procurements/${lockModal.record.id}/lock`, {
        method: 'POST',
        body: JSON.stringify({
          isLocked: lockModal.targetLock,
          reason: lockModal.reason,
        }),
      });
      setLockModal(null);
      await fetchRecords();
      onDataChanged?.();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถเปลี่ยนสถานะการล็อกได้');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSoftDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteModal) return;
    setSaving(true);
    try {
      await apiRequest(`/procurements/${deleteModal.record.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: deleteModal.reason }),
      });
      setDeleteModal(null);
      await fetchRecords();
      onDataChanged?.();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถย้ายรายการเข้าถังขยะได้');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = (onlySelected = false) => {
    const sourceList =
      onlySelected && selectedIds.size > 0
        ? filteredRecords.filter((r) => selectedIds.has(r.id))
        : filteredRecords;

    const headers = [
      'ปีงบประมาณ',
      labels.requestIdLabel,
      'วันที่คำขอ',
      labels.officialLabel,
      labels.considerationLabel,
      'วันที่รายงานขอ',
      labels.receivingLabel,
      'วันที่ตรวจรับ',
      'หมวดพัสดุ',
      'จำนวนรายการ',
      'จำนวนเงิน (บาท)',
      'จำนวนเงิน (ตัวอักษร)',
      labels.vendorLabel,
      'หมายเหตุ',
      'ฝ่าย/งาน',
      'กลุ่มงาน',
      'ผู้บันทึก',
    ];

    const rows = sourceList.map((r) => [
      r.fiscalYear,
      `"${(r.requestId || '').replace(/"/g, '""')}"`,
      r.requestDate,
      `"${(r.officialNumber || '-').replace(/"/g, '""')}"`,
      `"${(r.consideration?.considerationNumber || '-').replace(/"/g, '""')}"`,
      r.consideration?.considerationDate || '-',
      `"${(r.receiving?.deliveryNoteNo || '-').replace(/"/g, '""')}"`,
      r.receiving?.receiveDate || '-',
      `"${(r.category || '').replace(/"/g, '""')}"`,
      r.itemCount,
      r.amount === null ? 'ไม่ระบุจำนวนเงิน' : Number(r.amount).toFixed(2),
      `"${thaiBahtText(r.amount)}"`,
      `"${(r.company || '').replace(/"/g, '""')}"`,
      `"${(r.remarks || '').replace(/"/g, '""')}"`,
      `"${(r.departmentName || '').replace(/"/g, '""')}"`,
      `"${(r.workGroupName || '').replace(/"/g, '""')}"`,
      `"${(r.createdByName || '').replace(/"/g, '""')}"`,
    ]);

    const csv =
      '\uFEFF' +
      [headers.join(','), ...rows.map((row) => row.join(','))].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${labels.title}_ปีงบ_${fiscalYear}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const cellPad = density === 'compact' ? 'py-2 px-3' : 'py-3.5 px-3.5';

  return (
    <div className="space-y-4 pb-10 print-container">
      {/* Main Container Card matching reference UI */}
      <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/90 p-3.5 sm:p-6 shadow-xs space-y-4 sm:space-y-5">
        {/* Top Title Bar & Action Controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 no-print">
          <div className="flex items-center justify-between sm:justify-start gap-2.5 flex-wrap">
            <h1 className="text-lg sm:text-2xl font-extrabold text-slate-900 tracking-tight">
              {labels.title}
            </h1>
            <span className="px-2.5 sm:px-3 py-1 rounded-full bg-slate-100 border border-slate-200 text-[11px] sm:text-xs font-bold text-slate-600">
              {fiscalYear === 'ALL' ? 'ทุกปีงบประมาณ' : `ปีงบประมาณ ${fiscalYear}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mobile View Switcher (การ์ดมือถือ | ตาราง) */}
            <div className="flex md:hidden items-center bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setMobileViewMode('CARDS')}
                className={`px-2.5 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                  mobileViewMode === 'CARDS'
                    ? 'bg-white text-teal-700 shadow-2xs'
                    : 'text-slate-500'
                }`}
              >
                การ์ดมือถือ
              </button>
              <button
                type="button"
                onClick={() => setMobileViewMode('TABLE')}
                className={`px-2.5 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                  mobileViewMode === 'TABLE'
                    ? 'bg-white text-teal-700 shadow-2xs'
                    : 'text-slate-500'
                }`}
              >
                ตาราง
              </button>
            </div>

            {/* Desktop Density Toggle */}
            <div className="hidden md:flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setDensity('comfortable')}
                className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                  density === 'comfortable'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                โปร่งตา
              </button>
              <button
                type="button"
                onClick={() => setDensity('compact')}
                className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                  density === 'compact'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                กะทัดรัด
              </button>
            </div>

            {/* Column Visibility Menu */}
            <div className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setShowColMenu(!showColMenu)}
                className="h-9 px-3.5 text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-2xs"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-teal-600" />
                <span>คอลัมน์</span>
              </button>

              {showColMenu && (
                <div className="absolute right-0 mt-1.5 w-56 bg-white border border-slate-200 rounded-2xl shadow-xl p-3.5 z-30 space-y-1.5 text-xs">
                  <div className="font-bold text-slate-800 pb-1.5 border-b border-slate-100">
                    แสดง / ซ่อนคอลัมน์ตาราง
                  </div>
                  {(
                    [
                      ['category', 'หมวดพัสดุ'],
                      ['requestId', labels.requestIdLabel],
                      ['officialNumber', labels.officialLabel],
                      ['consideration', labels.considerationLabel],
                      ['receiving', labels.receivingLabel],
                      ['itemCount', 'รายการ (จำนวน)'],
                      ['amount', 'จำนวนเงิน (บาท)'],
                      ['company', 'หมายเหตุ / คู่สัญญา'],
                      ['createdByName', 'ผู้บันทึก'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <label
                      key={k}
                      className="flex items-center gap-2 text-slate-700 cursor-pointer py-1 hover:bg-slate-50 px-1.5 rounded-lg"
                    >
                      <input
                        type="checkbox"
                        checked={cols[k]}
                        onChange={() =>
                          setCols((prev) => ({ ...prev, [k]: !prev[k] }))
                        }
                        className="rounded border-slate-300 text-teal-600"
                      />
                      <span>{lbl}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Export Excel / CSV Button */}
            <button
              type="button"
              onClick={() => handleExportCsv(false)}
              className="h-9 px-3 sm:px-3.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-xs transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>

            {/* Print PDF Button */}
            <button
              type="button"
              onClick={() => window.print()}
              className="h-9 px-3 sm:px-3.5 text-xs font-bold text-white bg-[#1E293B] hover:bg-slate-900 rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-xs transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden xs:inline sm:inline">พิมพ์ PDF</span>
            </button>

            {/* Primary Add New Record Button */}
            {canWrite && (
              <button
                type="button"
                onClick={openCreateModal}
                className={`h-9 px-3.5 sm:px-4 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap flex-1 sm:flex-initial justify-center ${labels.createBtnClass}`}
              >
                <Plus className="w-4 h-4" />
                <span>{labels.createBtn}</span>
              </button>
            )}
          </div>
        </div>

        {/* 4 Summary KPI Cards Row (2x2 on mobile, 4 cols on desktop) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5 no-print">
          {/* Card 1: Total Records in View */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3.5 shadow-2xs">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-teal-50 border border-teal-100 text-teal-600 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                จำนวนเรื่องในมุมมองนี้
              </div>
              <div className="text-base sm:text-lg font-extrabold font-mono text-slate-900 tabular-nums mt-0.5">
                {filteredRecords.length}{' '}
                <span className="text-[11px] sm:text-xs font-sans font-normal text-slate-500">
                  เรื่อง
                </span>
              </div>
            </div>
          </div>

          {/* Card 2: Total Known Budget */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3.5 shadow-2xs">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0">
              <DollarSign className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                วงเงินรวม
              </div>
              <div className="text-sm sm:text-lg font-extrabold font-mono text-slate-900 tabular-nums truncate mt-0.5">
                {Number(financialTotals.knownTotal).toLocaleString('th-TH', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                <span className="text-[11px] sm:text-xs font-sans font-normal text-slate-500">
                  บ.
                </span>
              </div>
            </div>
          </div>

          {/* Card 3: Completed 3 Steps */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3.5 shadow-2xs">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                ดำเนินการครบถ้วน
              </div>
              <div className="text-base sm:text-lg font-extrabold font-mono text-emerald-600 tabular-nums mt-0.5">
                {counts.received}{' '}
                <span className="text-[11px] sm:text-xs font-sans font-normal text-slate-500">
                  เรื่อง
                </span>
              </div>
            </div>
          </div>

          {/* Card 4: Pending Next Step */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3.5 shadow-2xs">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-amber-50 border border-amber-100 text-amber-600 flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                รอดำเนินการต่อ
              </div>
              <div className="text-base sm:text-lg font-extrabold font-mono text-amber-600 tabular-nums mt-0.5">
                {counts.pendingCons + counts.pendingRecv}{' '}
                <span className="text-[11px] sm:text-xs font-sans font-normal text-slate-500">
                  เรื่อง
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Filter Pills Row (ตัวกรองด่วน) */}
        <div className="flex flex-wrap items-center justify-between gap-3 no-print">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-500 flex items-center gap-1 mr-1">
              <span>ตัวกรองด่วน:</span>
            </span>

            {/* ALL */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('ALL');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                stateFilter === 'ALL'
                  ? 'bg-[#0F172A] text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <span>ทั้งหมด</span>
              <span
                className={`px-1.5 py-0.2 rounded-full font-mono text-[11px] ${
                  stateFilter === 'ALL'
                    ? 'bg-white/20 text-white'
                    : 'bg-white text-slate-700'
                }`}
              >
                {counts.all}
              </span>
            </button>

            {/* PENDING_CONSIDERATION (รอรายงานขอ) */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('PENDING_CONSIDERATION');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                stateFilter === 'PENDING_CONSIDERATION' ||
                stateFilter === 'WAITING_CONSIDERATION'
                  ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                  : 'bg-amber-50/70 text-amber-800 border-amber-200 hover:bg-amber-100/80'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>รอรายงานขอ</span>
              <span
                className={`px-1.5 rounded-full font-mono text-[11px] ${
                  stateFilter === 'PENDING_CONSIDERATION' ||
                  stateFilter === 'WAITING_CONSIDERATION'
                    ? 'bg-white/25 text-white'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {counts.pendingCons}
              </span>
            </button>

            {/* PENDING_RECEIVING (รอผลพิจารณา) */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('PENDING_RECEIVING');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                stateFilter === 'PENDING_RECEIVING' ||
                stateFilter === 'WAITING_RECEIVING'
                  ? 'bg-teal-600 text-white border-teal-700 shadow-xs'
                  : 'bg-teal-50/70 text-teal-800 border-teal-200 hover:bg-teal-100/80'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>รอผลพิจารณา</span>
              <span
                className={`px-1.5 rounded-full font-mono text-[11px] ${
                  stateFilter === 'PENDING_RECEIVING' ||
                  stateFilter === 'WAITING_RECEIVING'
                    ? 'bg-white/25 text-white'
                    : 'bg-teal-100 text-teal-900'
                }`}
              >
                {counts.pendingRecv}
              </span>
            </button>

            {/* RECEIVED (เสร็จสมบูรณ์) */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('RECEIVED');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                stateFilter === 'RECEIVED' || stateFilter === 'COMPLETED'
                  ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                  : 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-100/80'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>เสร็จสมบูรณ์</span>
              <span
                className={`px-1.5 rounded-full font-mono text-[11px] ${
                  stateFilter === 'RECEIVED' || stateFilter === 'COMPLETED'
                    ? 'bg-white/25 text-white'
                    : 'bg-emerald-100 text-emerald-900'
                }`}
              >
                {counts.received}
              </span>
            </button>

            {/* MY_ITEMS (เฉพาะของฉัน) */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('MY_ITEMS');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                stateFilter === 'MY_ITEMS'
                  ? 'bg-indigo-600 text-white border-indigo-700 shadow-xs'
                  : 'bg-indigo-50/60 text-indigo-800 border-indigo-200 hover:bg-indigo-100/80'
              }`}
            >
              <span>เฉพาะของฉัน</span>
              <span
                className={`px-1.5 rounded-full font-mono text-[11px] ${
                  stateFilter === 'MY_ITEMS'
                    ? 'bg-white/25 text-white'
                    : 'bg-indigo-100 text-indigo-900'
                }`}
              >
                {counts.myItems}
              </span>
            </button>

            {/* HIGH_VALUE (เกิน 5 แสน) */}
            <button
              type="button"
              onClick={() => {
                setStateFilter('HIGH_VALUE');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                stateFilter === 'HIGH_VALUE'
                  ? 'bg-purple-600 text-white border-purple-700 shadow-xs'
                  : 'bg-purple-50/60 text-purple-800 border-purple-200 hover:bg-purple-100/80'
              }`}
            >
              <span>เกิน 5 แสน</span>
              <span
                className={`px-1.5 rounded-full font-mono text-[11px] ${
                  stateFilter === 'HIGH_VALUE'
                    ? 'bg-white/25 text-white'
                    : 'bg-purple-100 text-purple-900'
                }`}
              >
                {counts.highValue}
              </span>
            </button>

            {/* UNVALUED (ไม่ระบุเงิน NULL) */}
            {counts.unvalued > 0 && (
              <button
                type="button"
                onClick={() => {
                  setStateFilter('UNVALUED');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                  stateFilter === 'UNVALUED'
                    ? 'bg-slate-700 text-white border-slate-800 shadow-xs'
                    : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                }`}
              >
                <span>ไม่ระบุเงิน</span>
                <span className="px-1.5 rounded-full font-mono text-[11px] bg-white/80 text-slate-800">
                  {counts.unvalued}
                </span>
              </button>
            )}
          </div>

          {selectedIds.size > 0 && (
            <div className="flex items-center gap-2 bg-teal-50 border border-teal-200 px-3 py-1.5 rounded-xl text-xs">
              <span className="font-bold text-teal-900">
                เลือกแล้ว {selectedIds.size} รายการ
              </span>
              <button
                type="button"
                onClick={() => handleExportCsv(true)}
                className="px-2.5 py-1 bg-teal-600 text-white font-bold rounded-lg hover:bg-teal-700 cursor-pointer"
              >
                ส่งออกที่เลือก
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                ยกเลิก
              </button>
            </div>
          )}
        </div>

        {/* Filter & Search Bar Card */}
        <div className="bg-slate-50/70 rounded-2xl p-3 sm:p-3.5 border border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3 no-print">
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:flex lg:flex-wrap items-center gap-2.5 sm:gap-3">
            {/* Fiscal Year Dropdown */}
            <div className="flex items-center gap-2">
              <Calendar size={15} className="text-teal-600 shrink-0" />
              <span className="text-xs font-bold text-slate-700 whitespace-nowrap">
                ปีงบ:
              </span>
              <select
                value={fiscalYear}
                onChange={(e) => setFiscalYear(e.target.value)}
                className="flex-1 sm:flex-initial h-9 px-3 text-xs font-bold text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-teal-600 cursor-pointer shadow-2xs"
              >
                {fiscalYearOptions.map((fyOpt) => (
                  <option key={fyOpt} value={String(fyOpt)}>
                    ปีงบ {fyOpt}
                    {fyOpt === getFiscalYear() ? ' (ปัจจุบัน)' : ''}
                  </option>
                ))}
                <option value="ALL">ทุกปีงบประมาณ</option>
              </select>
            </div>

            {/* WorkGroup Dropdown */}
            {isAdminOrExec && (
              <div className="flex items-center gap-2">
                <Building size={15} className="text-teal-600 shrink-0" />
                <span className="text-xs font-bold text-slate-700 whitespace-nowrap">
                  กลุ่มงาน:
                </span>
                <select
                  value={workGroupFilter}
                  onChange={(e) => {
                    setWorkGroupFilter(e.target.value);
                    setDepartmentFilter('ALL');
                  }}
                  className="flex-1 sm:flex-initial h-9 px-3 text-xs font-bold text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-teal-600 cursor-pointer shadow-2xs truncate max-w-full"
                >
                  <option value="ALL">ทุกกลุ่มงานใน รพ.</option>
                  {workGroups.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.prefix})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Department Dropdown */}
            <div className="flex items-center gap-2">
              <select
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="w-full sm:w-auto h-9 px-3 text-xs font-bold text-slate-800 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-teal-600 cursor-pointer shadow-2xs"
              >
                <option value="ALL">ทุกฝ่าย/งาน</option>
                {departments
                  .filter(
                    (d) =>
                      workGroupFilter === 'ALL' ||
                      d.workGroupId === workGroupFilter
                  )
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* Right Search Input */}
          <div className="flex items-center gap-2 w-full lg:w-auto">
            <div className="relative flex-1 lg:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setPage(1);
                }}
                placeholder="ค้นหาเลขที่, หมวด, บริษัท..."
                className="w-full h-9 pl-9 pr-8 text-xs border border-slate-200 rounded-xl bg-white focus:border-teal-600 shadow-2xs"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                  aria-label="ล้างคำค้นหา"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={fetchRecords}
              className="h-9 px-2.5 text-slate-600 hover:text-teal-700 border border-slate-200 rounded-xl bg-white hover:bg-slate-50 cursor-pointer shadow-2xs shrink-0"
              title="รีเฟรชข้อมูล"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Official Print Header (Only visible when printing) */}
        <div className="hidden print-only mb-4 pb-3 border-b border-slate-800">
          <h1 className="text-lg font-bold text-center">
            {labels.title} — โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี
          </h1>
          <p className="text-xs text-center mt-1">
            ประจำปีงบประมาณ พ.ศ. {fiscalYear} · จำนวนทั้งหมด{' '}
            {filteredRecords.length} รายการ · มูลค่าที่ระบุรวม ฿
            {Number(financialTotals.knownTotal).toLocaleString('th-TH', {
              minimumFractionDigits: 2,
            })}{' '}
            (ไม่ระบุจำนวนเงิน {financialTotals.unvaluedCount} รายการ · จำนวนเงิน 0
            บาท {financialTotals.zeroCount} รายการ)
          </p>
        </div>

        {error && (
          <EnterpriseAlert
            type="error"
            message={error}
            onDismiss={() => setError(null)}
          />
        )}

        {/* ================================================================ */}
        {/* Mobile Touch-First Card View (< md when mobileViewMode === 'CARDS') */}
        {/* ================================================================ */}
        {mobileViewMode === 'CARDS' && (
          <div className="md:hidden space-y-3 no-print">
            {loading ? (
              <div className="py-12 text-center text-xs text-slate-500 border border-slate-200 rounded-2xl">
                กำลังโหลดข้อมูลทะเบียน...
              </div>
            ) : paginatedRecords.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500 border border-slate-200 rounded-2xl space-y-2 p-4">
                <div>ไม่พบรายการทะเบียนที่ตรงกับเงื่อนไขการค้นหา</div>
                {canWrite && (
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-xl cursor-pointer"
                  >
                    <Plus size={14} />
                    <span>{labels.createBtn}</span>
                  </button>
                )}
              </div>
            ) : (
              paginatedRecords.map((rec) => {
                const hasCons = Boolean(
                  rec.consideration?.considerationNumber
                );
                const hasRecv = Boolean(rec.receiving?.deliveryNoteNo);
                const isSelected = selectedIds.has(rec.id);

                return (
                  <div
                    key={rec.id}
                    onClick={() => setDrawerRecord(rec)}
                    className={`rounded-2xl border p-3.5 space-y-3 transition-all shadow-2xs ${
                      isSelected
                        ? 'bg-teal-50/40 border-teal-300'
                        : 'bg-white border-slate-200/90 active:bg-slate-50'
                    }`}
                  >
                    {/* Card Header: Request ID + Official Number + 3-Dot Status */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectRow(rec.id);
                          }}
                          className="mt-0.5 text-slate-400 hover:text-teal-600 p-1 -m-1 shrink-0"
                          aria-label={`เลือกรายการ ${rec.requestId}`}
                        >
                          {isSelected ? (
                            <CheckSquare size={17} className="text-teal-600" />
                          ) : (
                            <Square size={17} />
                          )}
                        </button>
                        <div className="min-w-0">
                          <div className="font-mono font-extrabold text-sm text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{rec.requestId}</span>
                            {rec.isLocked && (
                              <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5 flex-wrap">
                            <span className="font-mono flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {rec.requestDate}
                            </span>
                            {rec.officialNumber && (
                              <>
                                <span>·</span>
                                <span
                                  className={`font-mono ${labels.officialBadgeClass}`}
                                >
                                  {rec.officialNumber}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        <WorkflowStatusIndicator
                          hasConsideration={hasCons}
                          hasReceiving={hasRecv}
                        />
                      </div>
                    </div>

                    {/* Category & Amount Strip */}
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 block">
                          หมวดพัสดุ ({rec.itemCount} รายการ)
                        </span>
                        <span className="font-bold text-slate-800 truncate block">
                          {rec.category || '-'}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[10px] text-slate-400 block">
                          จำนวนเงิน (บาท)
                        </span>
                        {rec.amount === null || rec.amount === undefined ? (
                          <span className="text-xs font-semibold text-slate-500">
                            ไม่ระบุจำนวนเงิน
                          </span>
                        ) : Number(rec.amount) === 0 ? (
                          <span className="font-mono font-bold text-slate-700">
                            0.00 บาท
                          </span>
                        ) : (
                          <span className="font-mono font-extrabold text-sm text-slate-900 tabular-nums">
                            ฿
                            {Number(rec.amount).toLocaleString('th-TH', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Vendor & Remarks */}
                    {(rec.company || rec.remarks) && (
                      <div className="text-xs space-y-0.5">
                        {rec.company && (
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <Building className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                            <span className="truncate">{rec.company}</span>
                          </div>
                        )}
                        {rec.remarks && (
                          <p className="text-slate-600 text-[11px] line-clamp-2 leading-relaxed">
                            {rec.remarks}
                          </p>
                        )}
                      </div>
                    )}

                    {/* 2-Column Inline Workflow Step Cards (Step 2 & Step 3) */}
                    <div
                      className="grid grid-cols-2 gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* Step 2: Consideration */}
                      <div>
                        <span className="text-[10px] font-bold text-amber-800 block mb-1">
                          2. {labels.considerationLabel}
                        </span>
                        {hasCons ? (
                          <div
                            onClick={() => {
                              if (
                                canWrite &&
                                (!rec.isLocked || currentUser.role === 'ADMIN')
                              ) {
                                openLinkedDocModal('CONSIDERATION', rec);
                              }
                            }}
                            className="bg-amber-50/90 border border-amber-200 rounded-xl p-2 text-[11px]"
                          >
                            <div className="font-mono font-bold text-slate-900 truncate">
                              {rec.consideration!.considerationNumber}
                            </div>
                            <div className="text-[10px] font-mono text-amber-700 mt-0.5">
                              {rec.consideration!.considerationDate}
                            </div>
                          </div>
                        ) : canWrite ? (
                          <button
                            type="button"
                            disabled={
                              rec.isLocked && currentUser.role !== 'ADMIN'
                            }
                            onClick={() =>
                              openLinkedDocModal('CONSIDERATION', rec)
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-bold bg-amber-50/90 text-amber-800 hover:bg-amber-100 border border-amber-200 flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-amber-600" />
                            <span>เพิ่มข้อมูล</span>
                          </button>
                        ) : (
                          <div className="text-[11px] text-slate-400 py-1.5">
                            รอรายงานขอ
                          </div>
                        )}
                      </div>

                      {/* Step 3: Receiving */}
                      <div>
                        <span className="text-[10px] font-bold text-teal-800 block mb-1">
                          3. {labels.receivingLabel}
                        </span>
                        {hasRecv ? (
                          <div
                            onClick={() => {
                              if (
                                canWrite &&
                                (!rec.isLocked || currentUser.role === 'ADMIN')
                              ) {
                                openLinkedDocModal('RECEIVING', rec);
                              }
                            }}
                            className="bg-teal-50/90 border border-teal-200 rounded-xl p-2 text-[11px]"
                          >
                            <div className="font-mono font-bold text-slate-900 truncate">
                              {rec.receiving!.deliveryNoteNo}
                            </div>
                            <div className="text-[10px] font-mono text-teal-700 mt-0.5">
                              {rec.receiving!.receiveDate}
                            </div>
                          </div>
                        ) : canWrite ? (
                          <button
                            type="button"
                            disabled={
                              rec.isLocked && currentUser.role !== 'ADMIN'
                            }
                            onClick={() => openLinkedDocModal('RECEIVING', rec)}
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-bold bg-teal-50/90 text-teal-800 hover:bg-teal-100 border border-teal-200 flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-teal-600" />
                            <span>เพิ่มข้อมูล</span>
                          </button>
                        ) : (
                          <div className="text-[11px] text-slate-400 py-1.5">
                            รอผลพิจารณา
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Card Footer: Recorder & Quick Actions */}
                    <div
                      className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="text-slate-500 truncate">
                        <span className="font-bold text-slate-700">
                          {rec.createdByName || '-'}
                        </span>{' '}
                        · {rec.departmentName || '-'}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setDrawerRecord(rec)}
                          className="p-2 text-slate-500 hover:text-teal-600 bg-slate-50 hover:bg-slate-100 rounded-lg cursor-pointer"
                          title="เปิดดูรายละเอียด"
                        >
                          <Eye size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onInspectHistory(rec)}
                          className="p-2 text-slate-500 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 rounded-lg cursor-pointer"
                          title="ดูประวัติการแก้ไข"
                        >
                          <History size={15} />
                        </button>
                        {canWrite && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setLockModal({
                                  record: rec,
                                  targetLock: !rec.isLocked,
                                  reason: '',
                                })
                              }
                              className="p-2 text-slate-500 hover:text-amber-600 bg-slate-50 hover:bg-amber-50 rounded-lg cursor-pointer"
                              title={rec.isLocked ? 'ปลดล็อก' : 'ล็อก'}
                            >
                              {rec.isLocked ? (
                                <Unlock size={15} className="text-amber-600" />
                              ) : (
                                <Lock size={15} />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(rec)}
                              disabled={
                                rec.isLocked && currentUser.role !== 'ADMIN'
                              }
                              className="p-2 text-slate-500 hover:text-teal-600 bg-slate-50 hover:bg-teal-50 disabled:opacity-30 rounded-lg cursor-pointer"
                              title="แก้ไขข้อมูล"
                            >
                              <Edit2 size={15} />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteModal({
                                  record: rec,
                                  reason: '',
                                })
                              }
                              disabled={
                                rec.isLocked && currentUser.role !== 'ADMIN'
                              }
                              className="p-2 text-slate-500 hover:text-rose-600 bg-slate-50 hover:bg-rose-50 disabled:opacity-30 rounded-lg cursor-pointer"
                              title="ย้ายลงถังขยะ"
                            >
                              <Trash2 size={15} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Main Enterprise Registry Data Table matching Screenshots 4, 5, 6 */}
        <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
          <div
            className={`overflow-x-auto ${
              mobileViewMode === 'CARDS' ? 'hidden md:block' : 'block'
            }`}
          >
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-slate-600 font-bold">
                  <th className="py-3 px-3 w-9 no-print">
                    <button
                      type="button"
                      onClick={toggleSelectAllPage}
                      className="text-slate-400 hover:text-slate-700 cursor-pointer flex items-center"
                      aria-label="เลือกทั้งหมดในหน้านี้"
                    >
                      {paginatedRecords.length > 0 &&
                      paginatedRecords.every((r) => selectedIds.has(r.id)) ? (
                        <CheckSquare size={15} className="text-teal-600" />
                      ) : (
                        <Square size={15} />
                      )}
                    </button>
                  </th>
                  <th className="py-3 px-2.5 whitespace-nowrap">ปีงบฯ</th>
                  {cols.category && (
                    <SortableHeaderCell
                      label="หมวดพัสดุ"
                      field="category"
                      currentSortField={sortField}
                      currentSortDir={sortDir}
                      onSort={handleSort}
                    />
                  )}
                  {cols.requestId && (
                    <SortableHeaderCell
                      label={labels.requestIdLabel}
                      field="requestId"
                      currentSortField={sortField}
                      currentSortDir={sortDir}
                      onSort={handleSort}
                    />
                  )}
                  {cols.officialNumber && (
                    <SortableHeaderCell
                      label={labels.officialLabel}
                      field="officialNumber"
                      currentSortField={sortField}
                      currentSortDir={sortDir}
                      onSort={handleSort}
                    />
                  )}
                  {cols.consideration && (
                    <th className="py-3 px-3.5 whitespace-nowrap text-amber-700 bg-amber-50/40">
                      {labels.considerationLabel}
                    </th>
                  )}
                  {cols.receiving && (
                    <th className="py-3 px-3.5 whitespace-nowrap text-teal-700 bg-teal-50/40">
                      {labels.receivingLabel}
                    </th>
                  )}
                  <th className="py-3 px-3 whitespace-nowrap text-center">
                    สถานะงาน
                  </th>
                  {cols.itemCount && (
                    <SortableHeaderCell
                      label="รายการ"
                      field="itemCount"
                      currentSortField={sortField}
                      currentSortDir={sortDir}
                      onSort={handleSort}
                      align="center"
                    />
                  )}
                  {cols.amount && (
                    <SortableHeaderCell
                      label="จำนวนเงิน (บาท)"
                      field="amount"
                      currentSortField={sortField}
                      currentSortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                  )}
                  {cols.company && (
                    <th className="py-3 px-3.5 whitespace-nowrap">
                      หมายเหตุ / คู่สัญญา
                    </th>
                  )}
                  {cols.createdByName && (
                    <th className="py-3 px-3.5 whitespace-nowrap">ผู้บันทึก</th>
                  )}
                  <th className="py-3 px-3.5 text-center whitespace-nowrap no-print">
                    จัดการ
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td
                      colSpan={13}
                      className="py-14 text-center text-slate-500 font-medium"
                    >
                      กำลังโหลดข้อมูลทะเบียน...
                    </td>
                  </tr>
                ) : paginatedRecords.length === 0 ? (
                  <tr>
                    <td
                      colSpan={13}
                      className="py-14 text-center text-slate-500 space-y-2"
                    >
                      <div>ไม่พบรายการทะเบียนที่ตรงกับเงื่อนไขการค้นหา</div>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={openCreateModal}
                          className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-xl cursor-pointer"
                        >
                          <Plus size={14} />
                          <span>{labels.createBtn}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  paginatedRecords.map((rec) => {
                    const hasCons = Boolean(
                      rec.consideration?.considerationNumber
                    );
                    const hasRecv = Boolean(rec.receiving?.deliveryNoteNo);
                    const isSelected = selectedIds.has(rec.id);

                    return (
                      <tr
                        key={rec.id}
                        onClick={() => setDrawerRecord(rec)}
                        className={`transition-colors cursor-pointer align-top ${
                          isSelected
                            ? 'bg-teal-50/40'
                            : drawerRecord?.id === rec.id
                            ? 'bg-slate-50'
                            : 'hover:bg-slate-50/70'
                        }`}
                      >
                        {/* Checkbox */}
                        <td
                          className={`${cellPad} no-print`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectRow(rec.id);
                          }}
                        >
                          <button
                            type="button"
                            className="text-slate-400 hover:text-slate-700 flex items-center mt-0.5"
                            aria-label={`เลือกรายการ ${rec.requestId}`}
                          >
                            {isSelected ? (
                              <CheckSquare size={15} className="text-teal-600" />
                            ) : (
                              <Square size={15} />
                            )}
                          </button>
                        </td>

                        {/* Fiscal Year */}
                        <td
                          className={`${cellPad} font-mono font-bold text-slate-600 whitespace-nowrap`}
                        >
                          {rec.fiscalYear}
                        </td>

                        {/* Category */}
                        {cols.category && (
                          <td
                            className={`${cellPad} font-bold text-slate-800 max-w-[130px]`}
                          >
                            {rec.category || '-'}
                          </td>
                        )}

                        {/* Request ID & Request Date */}
                        {cols.requestId && (
                          <td className={`${cellPad} whitespace-nowrap`}>
                            <div className="font-mono font-extrabold text-slate-900 flex items-center gap-1.5">
                              <span>{rec.requestId}</span>
                              {rec.isLocked && (
                                <span
                                  className="inline-flex items-center text-amber-600"
                                  title={
                                    rec.lockReason ||
                                    'ล็อกข้อมูลเนื่องจากตรวจรับเสร็จสิ้น'
                                  }
                                >
                                  <Lock className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                              <Calendar className="w-3 h-3" />
                              <span>{rec.requestDate}</span>
                            </div>
                          </td>
                        )}

                        {/* Official Number */}
                        {cols.officialNumber && (
                          <td
                            className={`${cellPad} font-mono whitespace-nowrap`}
                          >
                            {rec.officialNumber ? (
                              <span className={labels.officialBadgeClass}>
                                {rec.officialNumber}
                              </span>
                            ) : (
                              <span className="text-slate-400 font-sans">
                                -
                              </span>
                            )}
                          </td>
                        )}

                        {/* Step 2: Consideration Inline Card */}
                        {cols.consideration && (
                          <td
                            className={`${cellPad} bg-amber-50/20 whitespace-nowrap`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {hasCons ? (
                              <div
                                onClick={() => {
                                  if (
                                    canWrite &&
                                    (!rec.isLocked ||
                                      currentUser.role === 'ADMIN')
                                  ) {
                                    openLinkedDocModal('CONSIDERATION', rec);
                                  }
                                }}
                                className="bg-amber-50/90 hover:bg-amber-100/80 border border-amber-200 rounded-xl px-3 py-2 transition-colors max-w-[195px]"
                              >
                                <div className="font-mono font-bold text-slate-900 text-[11px] leading-snug break-all whitespace-normal">
                                  {rec.consideration!.considerationNumber}
                                </div>
                                <div className="text-[10px] font-mono text-amber-700 flex items-center gap-1 mt-1">
                                  <Calendar className="w-2.5 h-2.5 shrink-0" />
                                  <span>
                                    {rec.consideration!.considerationDate}
                                  </span>
                                </div>
                              </div>
                            ) : canWrite ? (
                              <button
                                type="button"
                                disabled={
                                  rec.isLocked && currentUser.role !== 'ADMIN'
                                }
                                onClick={() =>
                                  openLinkedDocModal('CONSIDERATION', rec)
                                }
                                className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-amber-50/80 text-amber-800 hover:bg-amber-100 border border-amber-200 transition-colors no-print cursor-pointer inline-flex items-center gap-1"
                              >
                                <Plus className="w-3 h-3 text-amber-600" />
                                <span>เพิ่มข้อมูล</span>
                              </button>
                            ) : (
                              <span className="text-slate-400 text-[11px]">
                                รอรายงานขอ
                              </span>
                            )}
                          </td>
                        )}

                        {/* Step 3: Receiving / Consideration Result Inline Card */}
                        {cols.receiving && (
                          <td
                            className={`${cellPad} bg-teal-50/20 whitespace-nowrap`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {hasRecv ? (
                              <div
                                onClick={() => {
                                  if (
                                    canWrite &&
                                    (!rec.isLocked ||
                                      currentUser.role === 'ADMIN')
                                  ) {
                                    openLinkedDocModal('RECEIVING', rec);
                                  }
                                }}
                                className="bg-teal-50/90 hover:bg-teal-100/80 border border-teal-200 rounded-xl px-3 py-2 transition-colors max-w-[195px]"
                              >
                                <div className="font-mono font-bold text-slate-900 text-[11px] leading-snug break-all whitespace-normal">
                                  {rec.receiving!.deliveryNoteNo}
                                </div>
                                <div className="text-[10px] font-mono text-teal-700 flex items-center gap-1 mt-1">
                                  <Calendar className="w-2.5 h-2.5 shrink-0" />
                                  <span>{rec.receiving!.receiveDate}</span>
                                </div>
                              </div>
                            ) : canWrite ? (
                              <button
                                type="button"
                                disabled={
                                  rec.isLocked && currentUser.role !== 'ADMIN'
                                }
                                onClick={() =>
                                  openLinkedDocModal('RECEIVING', rec)
                                }
                                className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-teal-50/80 text-teal-800 hover:bg-teal-100 border border-teal-200 transition-colors no-print cursor-pointer inline-flex items-center gap-1"
                              >
                                <Plus className="w-3 h-3 text-teal-600" />
                                <span>เพิ่มข้อมูล</span>
                              </button>
                            ) : (
                              <span className="text-slate-400 text-[11px]">
                                รอผลพิจารณา
                              </span>
                            )}
                          </td>
                        )}

                        {/* 3-Dot Workflow Status Column */}
                        <td className={`${cellPad} text-center whitespace-nowrap`}>
                          <div className="inline-flex justify-center">
                            <WorkflowStatusIndicator
                              hasConsideration={hasCons}
                              hasReceiving={hasRecv}
                            />
                          </div>
                        </td>

                        {/* Item Count */}
                        {cols.itemCount && (
                          <td
                            className={`${cellPad} text-center font-mono font-bold tabular-nums text-slate-800`}
                          >
                            {rec.itemCount}
                          </td>
                        )}

                        {/* Amount (Baht) */}
                        {cols.amount && (
                          <td
                            className={`${cellPad} text-right font-mono tabular-nums whitespace-nowrap`}
                          >
                            {rec.amount === null || rec.amount === undefined ? (
                              <span className="font-sans text-[11px] text-slate-400">
                                ไม่ระบุจำนวนเงิน
                              </span>
                            ) : Number(rec.amount) === 0 ? (
                              <span className="font-bold text-slate-700">
                                0.00
                              </span>
                            ) : (
                              <span className="font-extrabold text-slate-900">
                                {Number(rec.amount).toLocaleString('th-TH', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </span>
                            )}
                          </td>
                        )}

                        {/* Remarks & Vendor */}
                        {cols.company && (
                          <td className={`${cellPad} max-w-[220px]`}>
                            {rec.company && (
                              <div className="font-bold text-slate-900 flex items-center gap-1 mb-0.5">
                                <Building className="w-3 h-3 text-teal-600 shrink-0" />
                                <span className="truncate">{rec.company}</span>
                              </div>
                            )}
                            <div className="text-slate-600 text-[11px] leading-relaxed line-clamp-3">
                              {rec.remarks || '-'}
                            </div>
                          </td>
                        )}

                        {/* Created By & WorkGroup/Department */}
                        {cols.createdByName && (
                          <td className={`${cellPad} whitespace-nowrap`}>
                            <div className="font-bold text-slate-800 text-[11px]">
                              {rec.createdByName || '-'}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {rec.workGroupName || 'กลุ่มงานบริหารทั่วไป'}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {rec.departmentName || '-'}
                            </div>
                          </td>
                        )}

                        {/* Actions */}
                        <td
                          className={`${cellPad} text-right whitespace-nowrap no-print`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-end gap-0.5">
                            <button
                              type="button"
                              onClick={() => setDrawerRecord(rec)}
                              className="p-1.5 text-slate-400 hover:text-teal-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                              title="เปิดดูรายละเอียด"
                            >
                              <Eye size={14} />
                            </button>

                            <button
                              type="button"
                              onClick={() => onInspectHistory(rec)}
                              className="p-1.5 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
                              title="ดูประวัติการแก้ไข"
                            >
                              <History size={14} />
                            </button>

                            {canWrite && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLockModal({
                                      record: rec,
                                      targetLock: !rec.isLocked,
                                      reason: '',
                                    })
                                  }
                                  className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                                  title={
                                    rec.isLocked
                                      ? 'ปลดล็อกรายการ (ADMIN)'
                                      : 'ล็อกรายการ'
                                  }
                                >
                                  {rec.isLocked ? (
                                    <Unlock
                                      size={14}
                                      className="text-amber-600"
                                    />
                                  ) : (
                                    <Lock size={14} />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(rec)}
                                  disabled={
                                    rec.isLocked && currentUser.role !== 'ADMIN'
                                  }
                                  className="p-1.5 text-slate-400 hover:text-teal-600 hover:bg-teal-50 disabled:opacity-30 rounded-lg cursor-pointer"
                                  title="แก้ไขข้อมูล"
                                >
                                  <Edit2 size={14} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteModal({
                                      record: rec,
                                      reason: '',
                                    })
                                  }
                                  disabled={
                                    rec.isLocked && currentUser.role !== 'ADMIN'
                                  }
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30 rounded-lg cursor-pointer"
                                  title="ย้ายลงถังขยะ"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 no-print">
            <div>
              แสดง <strong>{paginatedRecords.length}</strong> จากทั้งหมด{' '}
              <strong>{filteredRecords.length}</strong> รายการ
              {financialTotals.unvaluedCount > 0 && (
                <span className="ml-2 text-slate-400">
                  (ไม่ระบุจำนวนเงิน {financialTotals.unvaluedCount} รายการ · 0.00
                  บาท {financialTotals.zeroCount} รายการ)
                </span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="h-8 px-2.5 border border-slate-200 rounded-xl bg-white font-semibold cursor-pointer"
              >
                <option value={15}>15 แถว/หน้า</option>
                <option value={30}>30 แถว/หน้า</option>
                <option value={100}>100 แถว/หน้า</option>
              </select>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="h-8 px-3 border border-slate-200 rounded-xl bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold cursor-pointer"
                >
                  ก่อนหน้า
                </button>
                <span className="px-3 font-mono font-bold tabular-nums">
                  หน้า {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="h-8 px-3 border border-slate-200 rounded-xl bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold cursor-pointer"
                >
                  ถัดไป
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* Slide-Over Record Detail Drawer (Enterprise Side Panel)               */}
      {/* ==================================================================== */}
      {drawerRecord && (
        <div className="fixed inset-0 z-[120] flex justify-end bg-slate-950/50 no-print">
          <div className="bg-white w-full max-w-lg h-full shadow-xl border-l border-slate-200 flex flex-col justify-between overflow-hidden">
            {/* Drawer Header */}
            <div className="px-6 py-4 bg-[#0F172A] text-white flex justify-between items-start border-b border-slate-800">
              <div>
                <div className="text-xs text-teal-400 font-semibold">
                  {labels.title} · ปีงบประมาณ พ.ศ. {drawerRecord.fiscalYear}
                </div>
                <h3 className="text-lg font-bold mt-1 font-mono">
                  {drawerRecord.requestId}
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  วันที่ออกเลขคำขอ: {drawerRecord.requestDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerRecord(null)}
                className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                aria-label="ปิดหน้าต่างรายละเอียด"
              >
                <X size={18} />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* Official Number & Amount Summary */}
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 grid grid-cols-2 gap-4">
                <div>
                  <span className="text-xs font-medium text-slate-500 block">
                    {labels.officialLabel}
                  </span>
                  <span className="text-base font-bold text-teal-700 font-mono mt-1 block">
                    {drawerRecord.officialNumber || 'ไม่ออกเลขสั่งซื้อ/จ้าง'}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-xs font-medium text-slate-500 block">
                    จำนวนเงินรวม
                  </span>
                  <span className="text-base font-bold text-slate-900 font-mono tabular-nums mt-1 block">
                    {drawerRecord.amount === null
                      ? 'ไม่ระบุจำนวนเงิน'
                      : `฿${Number(drawerRecord.amount).toLocaleString(
                          'th-TH',
                          {
                            minimumFractionDigits: 2,
                          }
                        )}`}
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    ({thaiBahtText(drawerRecord.amount)})
                  </span>
                </div>
              </div>

              {/* 3-Step Workflow Timeline */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold text-slate-700">
                  สถานะการดำเนินงาน 3 ขั้นตอน (Unified Master Sequence)
                </h4>

                {/* Step 1: Request */}
                <div className="p-3 rounded-md border border-emerald-200 bg-emerald-50/50 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="font-semibold text-slate-900">
                        1. {labels.requestIdLabel}
                      </div>
                      <div className="text-slate-600 font-mono">
                        {drawerRecord.requestId} · วันที่{' '}
                        {drawerRecord.requestDate}
                      </div>
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700">
                    ออกเลขแล้ว
                  </span>
                </div>

                {/* Step 2: Consideration */}
                <div
                  className={`p-3 rounded-md border flex items-center justify-between text-xs ${
                    drawerRecord.consideration?.considerationNumber
                      ? 'border-emerald-200 bg-emerald-50/50'
                      : 'border-amber-200 bg-amber-50/50'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    {drawerRecord.consideration?.considerationNumber ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <div>
                      <div className="font-semibold text-slate-900">
                        2. {labels.considerationLabel}
                      </div>
                      {drawerRecord.consideration?.considerationNumber ? (
                        <div className="text-slate-600 font-mono">
                          {drawerRecord.consideration.considerationNumber} ·
                          วันที่ {drawerRecord.consideration.considerationDate}
                        </div>
                      ) : (
                        <div className="text-amber-800">
                          ยังไม่ออกเลขรายงานขออนุมัติ
                        </div>
                      )}
                    </div>
                  </div>
                  {canWrite &&
                    (!drawerRecord.isLocked ||
                      currentUser.role === 'ADMIN') && (
                      <button
                        type="button"
                        onClick={() =>
                          openLinkedDocModal('CONSIDERATION', drawerRecord)
                        }
                        className="px-2.5 py-1 rounded-md bg-white border border-slate-300 font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                      >
                        {drawerRecord.consideration?.considerationNumber
                          ? 'แก้ไข'
                          : 'ออกเลข'}
                      </button>
                    )}
                </div>

                {/* Step 3: Receiving */}
                <div
                  className={`p-3 rounded-md border flex items-center justify-between text-xs ${
                    drawerRecord.receiving?.deliveryNoteNo
                      ? 'border-emerald-200 bg-emerald-50/50'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    {drawerRecord.receiving?.deliveryNoteNo ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <FileCheck className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div>
                      <div className="font-semibold text-slate-900">
                        3. {labels.receivingLabel}
                      </div>
                      {drawerRecord.receiving?.deliveryNoteNo ? (
                        <div className="text-slate-600 font-mono">
                          {drawerRecord.receiving.deliveryNoteNo} · วันที่{' '}
                          {drawerRecord.receiving.receiveDate}
                        </div>
                      ) : (
                        <div className="text-slate-500">
                          รอการส่งมอบและตรวจรับพัสดุ
                        </div>
                      )}
                    </div>
                  </div>
                  {canWrite &&
                    (!drawerRecord.isLocked ||
                      currentUser.role === 'ADMIN') && (
                      <button
                        type="button"
                        onClick={() =>
                          openLinkedDocModal('RECEIVING', drawerRecord)
                        }
                        className="px-2.5 py-1 rounded-md bg-white border border-slate-300 font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                      >
                        {drawerRecord.receiving?.deliveryNoteNo
                          ? 'แก้ไข'
                          : 'บันทึกตรวจรับ'}
                      </button>
                    )}
                </div>
              </div>

              {/* Metadata Details */}
              <div className="p-4 rounded-lg border border-slate-200 space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">หมวดพัสดุ:</span>
                  <span className="font-semibold text-slate-900">
                    {drawerRecord.category} ({drawerRecord.itemCount} รายการ)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{labels.vendorLabel}:</span>
                  <span className="font-semibold text-slate-800">
                    {drawerRecord.company || '-'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">หน่วยงานเจ้าของเรื่อง:</span>
                  <span className="font-semibold text-slate-800">
                    {drawerRecord.departmentName} ({drawerRecord.workGroupName})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">ผู้บันทึกรายการ:</span>
                  <span className="font-semibold text-slate-800">
                    {drawerRecord.createdByName}
                  </span>
                </div>
                {drawerRecord.remarks && (
                  <div className="pt-2 border-t border-slate-100">
                    <span className="text-slate-500 block mb-1">
                      หมายเหตุ / รายละเอียดเพิ่มเติม:
                    </span>
                    <p className="text-slate-800 bg-slate-50 p-2.5 rounded-md border border-slate-200/70">
                      {drawerRecord.remarks}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onInspectHistory(drawerRecord)}
                className="h-9 px-3.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md flex items-center gap-1.5 cursor-pointer"
              >
                <History size={14} />
                <span>ประวัติการแก้ไข</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setVoucherRecord(drawerRecord)}
                  className="h-9 px-3.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer size={14} />
                  <span>พิมพ์ใบสรุป</span>
                </button>
                {canWrite &&
                  (!drawerRecord.isLocked ||
                    currentUser.role === 'ADMIN') && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = drawerRecord;
                        setDrawerRecord(null);
                        openEditModal(target);
                      }}
                      className="h-9 px-4 text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer bg-teal-700 hover:bg-teal-800 text-white"
                    >
                      <Edit2 size={14} />
                      <span>แก้ไขรายการ</span>
                    </button>
                  )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 1: Create / Edit Procurement Record with Live Number Preview   */}
      {/* ==================================================================== */}
      {isFormOpen && (
        <div className="fixed inset-0 z-[150] bg-slate-950/50 flex items-end sm:items-center justify-center p-0 sm:p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-t-3xl sm:rounded-2xl max-w-2xl w-full max-h-[92vh] flex flex-col shadow-xl overflow-hidden">
            <div className="px-5 sm:px-6 py-4 bg-[#0F172A] text-white flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">
                  {editingRecord
                    ? `แก้ไขรายการ: ${editingRecord.requestId}`
                    : labels.createBtn}
                </h3>
                <p className="text-xs text-teal-300 mt-0.5">
                  ออกเลขลำดับหลักอัตโนมัติตามปีงบประมาณราชการ (Transaction
                  ปลอดภัย 100%)
                </p>
              </div>
              <button
                type="button"
                onClick={handleRequestCloseForm}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
                aria-label="ปิดหน้าต่างแบบฟอร์ม"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onChange={() => setIsFormDirty(true)}
              onSubmit={(e) => {
                e.preventDefault();
                setFormError(null);
                if (!formData.requestDate || !formData.requestDate.trim()) {
                  setFormError('กรุณาระบุวันที่คำขอ');
                  return;
                }
                if (!formData.category || !formData.category.trim()) {
                  setCategoryError('กรุณาเลือกหมวดพัสดุ');
                  return;
                }
                setCategoryError(null);
                setShowConfirmSave(true);
              }}
              className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1"
            >
              {formError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700 flex items-start justify-between gap-2"
                >
                  <span>{formError}</span>
                  <button
                    type="button"
                    onClick={() => setFormError(null)}
                    className="text-red-500 hover:text-red-700 shrink-0 cursor-pointer"
                    aria-label="ปิดข้อความแจ้งเตือน"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Live Number Preview Banner */}
              {!editingRecord && numberPreview && (
                <div className="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                  <div>
                    <span className="text-slate-600 block">
                      ปีงบประมาณ (ตามวันคำขอ):
                    </span>
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      พ.ศ. {numberPreview.fiscalYear}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-600 block">
                      เลขที่คำขอที่จะได้รับ:
                    </span>
                    <span className="font-mono font-bold text-teal-700 text-sm">
                      {numberPreview.previewRequestId}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-600 block">
                      {labels.officialLabel} ที่จะได้รับ:
                    </span>
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      {numberPreview.previewOfficialNumber ||
                        'ไม่ออกเลข (< 1 บ. / ไม่ระบุเงิน)'}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    วันที่คำขอ / กำหนดขอบเขตงาน{' '}
                    <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={formData.requestDate}
                    onChange={(e) =>
                      setFormData({ ...formData, requestDate: e.target.value })
                    }
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-xl focus:border-teal-700"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    ฝ่าย / งานเจ้าของเรื่อง{' '}
                    <span className="text-red-600">*</span>
                  </label>
                  <select
                    required
                    disabled={
                      currentUser.role !== 'ADMIN' && Boolean(editingRecord)
                    }
                    value={formData.departmentId}
                    onChange={(e) =>
                      setFormData({ ...formData, departmentId: e.target.value })
                    }
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-700"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.requestPrefix})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="procurement-category-select"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    หมวดพัสดุ <span className="text-red-600">*</span>
                  </label>
                  <select
                    id="procurement-category-select"
                    required
                    value={formData.category}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setFormData({ ...formData, category: nextVal });
                      if (nextVal.trim()) {
                        setCategoryError(null);
                      }
                    }}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-700 cursor-pointer appearance-auto"
                  >
                    <option value="">-- เลือกหมวดพัสดุ --</option>
                    {categoryDropdown.options.map((opt) => (
                      <option key={opt.key} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {!categoryDropdown.hasActiveCategories && (
                    <p
                      role="status"
                      className="mt-1.5 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5"
                    >
                      {editingRecord && formData.category
                        ? 'ไม่พบหมวดพัสดุที่เปิดใช้งานในระบบ (กำลังใช้หมวดพัสดุเดิมของรายการนี้)'
                        : 'ไม่พบข้อมูลหมวดพัสดุที่เปิดใช้งานในระบบ กรุณาติดต่อผู้ดูแลระบบเพื่อเพิ่มหรือเปิดใช้งานหมวดพัสดุ'}
                    </p>
                  )}
                  {categoryError && (
                    <p
                      role="alert"
                      className="mt-1 text-xs font-medium text-red-600"
                    >
                      {categoryError}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    จำนวนรายการ <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={formData.itemCount}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        itemCount: Math.max(1, Number(e.target.value)),
                      })
                    }
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-xl focus:border-teal-700"
                  />
                </div>
              </div>

              {/* 3-Mode Amount Selector (Explicitly separates NULL vs 0 vs >=1) */}
              <div className="p-3.5 sm:p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                    <DollarSign size={14} className="text-teal-700" />
                    <span>การระบุจำนวนเงิน (แยกความหมายชัดเจน)</span>
                  </label>
                  <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-slate-200/80 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setAmountMode('VALUED')}
                      className={`px-2 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-colors cursor-pointer text-center ${
                        amountMode === 'VALUED'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600'
                      }`}
                    >
                      ระบุจำนวนเงิน
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAmountMode('UNVALUED_NULL');
                        setFormData((prev) => ({ ...prev, amountInput: '' }));
                      }}
                      className={`px-2 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-colors cursor-pointer text-center ${
                        amountMode === 'UNVALUED_NULL'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600'
                      }`}
                    >
                      ไม่ระบุเงิน
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAmountMode('ZERO_BAHT');
                        setFormData((prev) => ({ ...prev, amountInput: '0' }));
                      }}
                      className={`px-2 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-colors cursor-pointer text-center ${
                        amountMode === 'ZERO_BAHT'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600'
                      }`}
                    >
                      0.00 บาท
                    </button>
                  </div>
                </div>

                {amountMode === 'VALUED' ? (
                  <div>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={formData.amountInput}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          amountInput: e.target.value,
                        })
                      }
                      placeholder="กรอกจำนวนเงิน เช่น 24500.00 (หรือเว้นว่างหากไม่ระบุจำนวนเงิน)"
                      className="w-full h-9 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white focus:border-teal-700"
                    />
                    <p className="text-xs text-slate-500 mt-1.5">
                      ตัวอักษร:{' '}
                      <strong className="text-slate-800">
                        {formData.amountInput.trim() === ''
                          ? 'ไม่ระบุจำนวนเงิน'
                          : thaiBahtText(Number(formData.amountInput))}
                      </strong>
                    </p>
                  </div>
                ) : amountMode === 'UNVALUED_NULL' ? (
                  <p className="text-xs text-slate-600">
                    ระบบจะบันทึกค่าเป็น{' '}
                    <code className="font-mono font-bold">NULL</code>{' '}
                    (ไม่ระบุจำนวนเงิน) โดยไม่นับเป็น 0 บาท{' '}
                    {type === RecordType.OTHER
                      ? 'แต่จะออกเลขที่อ้างอิงให้ทันทีสำหรับทะเบียนคุมอื่นๆ'
                      : 'และไม่ออกเลขสั่งซื้อ/จ้าง'}
                  </p>
                ) : (
                  <p className="text-xs text-slate-600">
                    ระบบจะบันทึกค่าเป็น{' '}
                    <code className="font-mono font-bold">0.00 บาท</code>{' '}
                    (ศูนย์บาทถ้วน) แยกจากรายการที่ไม่ระบุจำนวนเงิน{' '}
                    {type === RecordType.OTHER
                      ? '(ออกเลขที่อ้างอิงให้ทันทีสำหรับทะเบียนคุมอื่นๆ)'
                      : '(ไม่ออกเลขสั่งซื้อ/จ้าง)'}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {labels.vendorLabel}
                </label>
                <input
                  type="text"
                  value={formData.company}
                  onChange={(e) =>
                    setFormData({ ...formData, company: e.target.value })
                  }
                  placeholder="ระบุชื่อบริษัท ห้างหุ้นส่วน หรือผู้รับจ้าง"
                  className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  รายละเอียด / หมายเหตุ
                </label>
                <textarea
                  rows={2}
                  value={formData.remarks}
                  onChange={(e) =>
                    setFormData({ ...formData, remarks: e.target.value })
                  }
                  placeholder="รายละเอียดพัสดุ งานจ้าง หรือหมายเหตุเพิ่มเติม"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-teal-700"
                />
              </div>

              <div className="pt-3 border-t border-[#E6E2EF] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleRequestCloseForm}
                  className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-5 text-xs font-semibold rounded-md cursor-pointer bg-teal-700 hover:bg-teal-800 text-white"
                >
                  {saving ? 'กำลังบันทึก...' : 'ตรวจสอบและบันทึกรายการ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unsaved Form Changes Confirmation Dialog */}
      {showDiscardConfirm && (
        <div className="fixed inset-0 z-[175] bg-[#25213E]/60 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-[#E6E2EF] rounded-xl max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-[#1F2937]">
              ยืนยันการออกจากแบบฟอร์มที่แก้ไขแล้ว
            </h3>
            <p className="text-sm text-[#667085] leading-relaxed">
              ท่านได้เปลี่ยนแปลงข้อมูลในแบบฟอร์มแล้วแต่ยังไม่ได้บันทึก
              ต้องการยกเลิกการแก้ไขและปิดหน้าต่างนี้ใช่หรือไม่?
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowDiscardConfirm(false)}
                className="h-9 px-4 text-xs font-semibold text-[#1F2937] bg-white hover:bg-[#F8F7FC] border border-[#E6E2EF] rounded-lg cursor-pointer"
              >
                ทำรายการต่อ
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDiscardConfirm(false);
                  setIsFormDirty(false);
                  setIsFormOpen(false);
                }}
                className="h-9 px-4 text-xs font-semibold text-white bg-[#E44A55] hover:bg-red-700 rounded-lg cursor-pointer"
              >
                ละทิ้งการแก้ไข
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 1B: Confirm Save Dialog                                        */}
      {/* ==================================================================== */}
      {showConfirmSave && (
        <div className="fixed inset-0 z-[170] bg-slate-950/60 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              ยืนยันการบันทึกข้อมูลทะเบียน
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {editingRecord
                ? `ต้องการบันทึกการแก้ไขรายการเลขที่คำขอ ${editingRecord.requestId} ใช่หรือไม่?`
                : `ระบบจะออกเลขลำดับหลัก (${
                    numberPreview?.previewRequestId || 'อัตโนมัติ'
                  })${
                    numberPreview?.previewOfficialNumber
                      ? ` และ${labels.officialLabel} (${numberPreview.previewOfficialNumber})`
                      : ''
                  } ทันที`}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowConfirmSave(false)}
                className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
              >
                กลับไปแก้ไข
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => submitForm(false)}
                className="h-9 px-5 text-xs font-semibold rounded-md cursor-pointer bg-teal-700 hover:bg-teal-800 text-white"
              >
                {saving ? 'กำลังบันทึก...' : 'ยืนยันการบันทึก'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 2: Linked Consideration / Receiving Document Modal             */}
      {/* ==================================================================== */}
      {docModal && (
        <div className="fixed inset-0 z-[150] bg-slate-950/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {docModal.mode === 'CONSIDERATION'
                    ? `บันทึก${labels.considerationLabel}`
                    : `บันทึก${labels.receivingLabel}`}
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  อ้างอิงเลขที่คำขอ: {docModal.record.requestId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDocModal(null);
                  setDocModalError(null);
                }}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveLinkedDoc} className="space-y-4">
              {docModalError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-red-700 flex items-start justify-between gap-2"
                >
                  <span>{docModalError}</span>
                  <button
                    type="button"
                    onClick={() => setDocModalError(null)}
                    className="text-red-500 hover:text-red-700 shrink-0 cursor-pointer"
                    aria-label="ปิดข้อความแจ้งเตือน"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {docModal.mode === 'CONSIDERATION'
                    ? 'วันที่รายงานขอซื้อ/ขอจ้าง *'
                    : 'วันที่ตรวจรับพัสดุ *'}
                </label>
                <input
                  type="date"
                  required
                  value={docModal.date}
                  onChange={(e) => {
                    setDocModalError(null);
                    setDocModal({ ...docModal, date: e.target.value });
                  }}
                  className="w-full h-9 px-3 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {docModal.mode === 'CONSIDERATION'
                    ? 'เลขที่รายงานขอซื้อ/จ้าง (เว้นว่างเพื่อรันเลขไทยอัตโนมัติ)'
                    : 'เลขที่ใบส่งของ / เลขตรวจรับ (เว้นว่างเพื่อรันเลขไทยอัตโนมัติ)'}
                </label>
                <input
                  type="text"
                  value={docModal.number}
                  onChange={(e) => {
                    setDocModalError(null);
                    setDocModal({ ...docModal, number: e.target.value });
                  }}
                  placeholder="เว้นว่างเพื่อให้ระบบออกเลขต่อจากลำดับหลักอัตโนมัติ"
                  className="w-full h-9 px-3 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>

              {docModal.mode === 'RECEIVING' && (
                <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                  เมื่อบันทึกผลตรวจรับพัสดุเรียบร้อยแล้ว ระบบจะทำการ{' '}
                  <strong>ตรวจสอบความถูกต้องของลำดับวัน</strong>{' '}
                  และบันทึกประวัติในระบบ Audit Log
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setDocModal(null);
                    setDocModalError(null);
                  }}
                  className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-5 text-xs font-semibold rounded-md cursor-pointer bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-60"
                >
                  {saving ? 'กำลังบันทึก...' : 'บันทึกข้อมูล'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Reusable Modal: Global Backdated Chronology Confirmation Dialog      */}
      {/* (z-[190] overlays both Main Form z-[140] & Linked Doc Modal z-[150])*/}
      {/* ==================================================================== */}
      {chronologyWarningModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="backdated-confirm-title"
          className="fixed inset-0 z-[190] bg-slate-950/65 flex items-center justify-center p-4 no-print"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3
                  id="backdated-confirm-title"
                  className="text-base font-bold text-slate-900"
                >
                  ยืนยันการบันทึกข้อมูลลงวันที่ย้อนหลัง
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {chronologyWarningModal.message}
                </p>
              </div>
            </div>

            {chronologyWarningModal.details && (
              <div className="rounded-lg bg-amber-50/80 border border-amber-200 p-3.5 text-xs space-y-1.5 text-slate-700">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">วันที่ต้องการบันทึก:</span>
                  <span className="font-mono font-bold text-slate-900">
                    {chronologyWarningModal.details.requestedDate}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">วันที่รายการล่าสุดในระบบ:</span>
                  <span className="font-mono font-bold text-amber-800">
                    {chronologyWarningModal.details.latestDate}
                  </span>
                </div>
                {(chronologyWarningModal.details.latestNumber ||
                  chronologyWarningModal.details.latestRequestId) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">เลขที่รายการล่าสุด:</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {chronologyWarningModal.details.latestNumber ||
                        chronologyWarningModal.details.latestRequestId}
                    </span>
                  </div>
                )}
                {chronologyWarningModal.details.issuesNumber ? (
                  <>
                    {chronologyWarningModal.details.expectedRequestId && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">
                          เลขที่คำขอที่จะได้รับ:
                        </span>
                        <span className="font-mono font-bold text-teal-700">
                          {chronologyWarningModal.details.expectedRequestId}
                        </span>
                      </div>
                    )}
                    {chronologyWarningModal.details.expectedOfficialNumber && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">
                          {labels.officialLabel}ที่จะได้รับ:
                        </span>
                        <span className="font-mono font-bold text-teal-700">
                          {chronologyWarningModal.details.expectedOfficialNumber}
                        </span>
                      </div>
                    )}
                    {chronologyWarningModal.details.expectedDocumentNumber && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">
                          เลขที่เอกสารที่จะได้รับ:
                        </span>
                        <span className="font-mono font-bold text-teal-700">
                          {chronologyWarningModal.details.expectedDocumentNumber}
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">สถานะเลขทะเบียน:</span>
                    <span className="font-medium text-slate-800">
                      คงเลขทะเบียนเดิม (ไม่ออกเลขใหม่ซ้ำ)
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2 pt-1 border-t border-amber-200/70">
                  <span className="text-slate-500">ปีงบประมาณ:</span>
                  <span className="font-mono font-semibold text-slate-800">
                    พ.ศ. {chronologyWarningModal.details.fiscalYear}
                  </span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                disabled={saving}
                onClick={() => setChronologyWarningModal(null)}
                className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer disabled:opacity-50"
              >
                กลับไปแก้ไข
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  if (chronologyWarningModal.target === 'MAIN_FORM') {
                    void submitForm(true);
                  } else {
                    void saveLinkedDoc(true);
                  }
                }}
                className="h-9 px-4 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md cursor-pointer disabled:opacity-60"
              >
                {saving ? 'กำลังบันทึก...' : 'ยืนยันบันทึกย้อนหลัง'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 3: Lock / Unlock Record Modal                                  */}
      {/* ==================================================================== */}
      {lockModal && (
        <div className="fixed inset-0 z-[150] bg-slate-950/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {lockModal.targetLock
                ? `ยืนยันการล็อกข้อมูล (${lockModal.record.requestId})`
                : `ปลดล็อกข้อมูลโดยผู้ดูแลระบบ (${lockModal.record.requestId})`}
            </h3>
            <form onSubmit={handleConfirmLock} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ระบุเหตุผลประกอบการบันทึก Audit Log{' '}
                  <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={lockModal.reason}
                  onChange={(e) =>
                    setLockModal({ ...lockModal, reason: e.target.value })
                  }
                  placeholder={
                    lockModal.targetLock
                      ? 'เช่น ตรวจรับและส่งเบิกการเงินเรียบร้อยแล้ว'
                      : 'ระบุเหตุผลในการปลดล็อกเพื่อแก้ไขข้อมูล'
                  }
                  className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setLockModal(null)}
                  className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md cursor-pointer"
                >
                  ยืนยัน
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 4: Soft Delete (Move to Recycle Bin)                           */}
      {/* ==================================================================== */}
      {deleteModal && (
        <div className="fixed inset-0 z-[150] bg-slate-950/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-red-700">
              ย้ายรายการลงถังขยะ ({deleteModal.record.requestId})
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              ระบบจะย้ายรายการนี้เข้าสู่ถังขยะ (Soft Delete)
              โดยไม่นำเลขทะเบียนกลับมาใช้ซ้ำ และผู้ดูแลระบบสามารถกู้คืนภายหลังได้
            </p>
            <form onSubmit={handleConfirmSoftDelete} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ระบุเหตุผลในการลบรายการ <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={deleteModal.reason}
                  onChange={(e) =>
                    setDeleteModal({ ...deleteModal, reason: e.target.value })
                  }
                  placeholder="เช่น ออกเลขซ้ำ หรือยกเลิกการจัดซื้อ"
                  className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteModal(null)}
                  className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer"
                >
                  ยืนยันย้ายลงถังขยะ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Modal 5: Official Printable Procurement Summary Voucher              */}
      {/* ==================================================================== */}
      {voucherRecord && (
        <div className="fixed inset-0 z-[160] bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-8 shadow-xl space-y-6">
            <div className="flex items-start justify-between border-b border-slate-300 pb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  ใบสรุปทะเบียนคุมพัสดุ — โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {labels.title} · ประจำปีงบประมาณ พ.ศ.{' '}
                  {voucherRecord.fiscalYear}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVoucherRecord(null)}
                className="text-slate-400 hover:text-slate-600 no-print cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs border border-slate-200 rounded-md p-4 bg-slate-50">
              <div>
                <span className="text-slate-500 block">
                  {labels.requestIdLabel}:
                </span>
                <strong className="font-mono text-sm text-slate-900">
                  {voucherRecord.requestId}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 block">วันที่คำขอ:</span>
                <strong className="font-mono text-sm text-slate-900">
                  {voucherRecord.requestDate}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 block">
                  {labels.officialLabel}:
                </span>
                <strong className="font-mono text-sm text-teal-700">
                  {voucherRecord.officialNumber || '- (ไม่ออกเลขสั่งซื้อ/จ้าง)'}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 block">ฝ่าย / กลุ่มงาน:</span>
                <strong className="text-slate-900">
                  {voucherRecord.departmentName} ({voucherRecord.workGroupName})
                </strong>
              </div>
              <div>
                <span className="text-slate-500 block">
                  {labels.considerationLabel}:
                </span>
                <strong className="font-mono text-slate-900">
                  {voucherRecord.consideration?.considerationNumber
                    ? `${voucherRecord.consideration.considerationNumber} (${voucherRecord.consideration.considerationDate})`
                    : 'รอรายงานขอ'}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 block">
                  {labels.receivingLabel}:
                </span>
                <strong className="font-mono text-slate-900">
                  {voucherRecord.receiving?.deliveryNoteNo
                    ? `${voucherRecord.receiving.deliveryNoteNo} (${voucherRecord.receiving.receiveDate})`
                    : 'รอตรวจรับพัสดุ'}
                </strong>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-2 border-b border-slate-200">
                <span className="text-slate-600">หมวดพัสดุ:</span>
                <strong className="text-slate-900">
                  {voucherRecord.category} ({voucherRecord.itemCount} รายการ)
                </strong>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-200">
                <span className="text-slate-600">{labels.vendorLabel}:</span>
                <strong className="text-slate-900">
                  {voucherRecord.company || '-'}
                </strong>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-200">
                <span className="text-slate-600">จำนวนเงินทั้งสิ้น:</span>
                <strong className="font-mono text-sm text-slate-900 tabular-nums">
                  {voucherRecord.amount === null
                    ? 'ไม่ระบุจำนวนเงิน'
                    : `${Number(voucherRecord.amount).toLocaleString('th-TH', {
                        minimumFractionDigits: 2,
                      })} บาท (${thaiBahtText(voucherRecord.amount)})`}
                </strong>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-200">
                <span className="text-slate-600">หมายเหตุ:</span>
                <span className="text-slate-900">
                  {voucherRecord.remarks || '-'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-8 pt-8 text-center text-xs text-slate-700">
              <div className="space-y-6">
                <div>
                  ลงชื่อ.......................................................เจ้าหน้าที่พัสดุ
                </div>
                <div>({voucherRecord.createdByName || 'เจ้าหน้าที่พัสดุ'})</div>
              </div>
              <div className="space-y-6">
                <div>
                  ลงชื่อ.......................................................หัวหน้าเจ้าหน้าที่
                </div>
                <div>
                  (.......................................................)
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-4 border-t border-slate-200 no-print">
              <button
                type="button"
                onClick={() => setVoucherRecord(null)}
                className="h-9 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
              >
                ปิดหน้าต่าง
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="h-9 px-4 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>สั่งพิมพ์ใบสรุป</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
