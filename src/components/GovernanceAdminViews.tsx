/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Menus 6, 7, 8, 9, 10: Governance & Administration Views (ADMIN Only)
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  Briefcase,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Edit3,
  FileText,
  Filter,
  History,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sliders,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import {
  AuditLog,
  BackupMetadata,
  Department,
  ProcurementCategory,
  ProcurementRecord,
  User,
  UserRole,
  WorkGroup,
} from '../types';

// ============================================================================
// Menu 6: Pending User Registrations View (รอยืนยันการสมัครสมาชิก)
// ============================================================================

export const PendingUsersView: React.FC<{
  departments: Department[];
  workGroups: WorkGroup[];
  onUpdated: () => void;
}> = ({ departments, workGroups, onUpdated }) => {
  const [pending, setPending] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [roleSelections, setRoleSelections] = useState<Record<string, UserRole>>(
    {}
  );
  const [message, setMessage] = useState<string | null>(null);

  const loadPending = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<User[]>('/registrations/pending');
      setPending(res || []);
    } catch {
      setPending([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPending();
  }, []);

  const handleApprove = async (user: User) => {
    const selectedRole = roleSelections[user.id] || 'USER';
    await apiRequest(`/registrations/${user.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ role: selectedRole }),
    });
    setMessage(
      `อนุมัติสิทธิ์ของ ${user.name} (@${user.username}) เป็น ${selectedRole} เรียบร้อยแล้ว`
    );
    await loadPending();
    onUpdated();
  };

  const handleReject = async (user: User) => {
    await apiRequest(`/registrations/${user.id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'ไม่ผ่านการตรวจสอบสังกัดโดยผู้ดูแลระบบ' }),
    });
    setMessage(`ปฏิเสธคำขอของ ${user.name} (@${user.username}) เรียบร้อยแล้ว`);
    await loadPending();
    onUpdated();
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-extrabold text-slate-900 flex items-center gap-2.5">
              <UserCheck className="w-6 h-6 text-amber-500" />
              <span>รอยืนยันการสมัครสมาชิก</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              กรุณาตรวจสอบและอนุมัติสิทธิ์การเข้าใช้งานระบบสำหรับผู้ที่ลงทะเบียนใหม่
            </p>
          </div>
          <button
            type="button"
            onClick={loadPending}
            className="p-2.5 text-slate-600 hover:text-teal-700 border border-slate-200 rounded-xl bg-white hover:bg-slate-50 cursor-pointer shadow-2xs"
            title="รีเฟรชรายการ"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {message && (
          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between">
            <span>{message}</span>
            <button
              type="button"
              onClick={() => setMessage(null)}
              className="underline font-bold cursor-pointer"
            >
              ปิด
            </button>
          </div>
        )}

        {loading ? (
          <div className="border border-slate-200/80 rounded-2xl p-16 text-center text-sm text-slate-500">
            กำลังโหลดรายการผู้สมัคร...
          </div>
        ) : pending.length === 0 ? (
          <div className="border border-slate-200/80 rounded-2xl py-20 px-6 text-center space-y-3 bg-slate-50/30">
            <div className="w-14 h-14 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <Check className="w-7 h-7" />
            </div>
            <h3 className="text-base font-extrabold text-slate-800">
              ไม่มีรายการรอยืนยัน
            </h3>
            <p className="text-xs text-slate-400">
              ขณะนี้ยังไม่มีผู้ใช้งานใหม่ที่รอการอนุมัติสิทธิ์เข้าใช้งาน
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {pending.map((u) => {
              const dept = departments.find((d) => d.id === u.departmentId);
              const wg = workGroups.find((w) => w.id === dept?.workGroupId);
              return (
                <div
                  key={u.id}
                  className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between space-y-4 shadow-2xs"
                >
                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center uppercase">
                          {u.name.charAt(0)}
                        </div>
                        <div>
                          <div className="text-sm font-extrabold text-slate-900">
                            {u.name}
                          </div>
                          <div className="font-mono text-amber-600 font-semibold">
                            @{u.username}
                          </div>
                        </div>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-bold text-[11px]">
                        รออนุมัติ
                      </span>
                    </div>

                    <div className="text-slate-600 space-y-1.5 pt-2.5 border-t border-slate-100">
                      <div>
                        <span className="text-slate-400">กลุ่มงาน:</span>{' '}
                        <strong className="text-slate-800">
                          {wg?.name || 'ไม่ระบุ'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">ฝ่าย/งาน:</span>{' '}
                        <strong className="text-slate-800">
                          {dept?.name || 'ไม่ระบุ'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">ตำแหน่ง:</span>{' '}
                        <span>{u.position || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Provider ID:</span>{' '}
                        <span className="font-mono">{u.providerId || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">อีเมล:</span>{' '}
                        <span>{u.email || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">วันที่สมัคร:</span>{' '}
                        <span className="font-mono">
                          {new Date(u.createdAt).toLocaleString('th-TH')}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2">
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        กำหนดสิทธิ์การใช้งานเมื่ออนุมัติ:
                      </label>
                      <select
                        value={roleSelections[u.id] || 'USER'}
                        onChange={(e) =>
                          setRoleSelections({
                            ...roleSelections,
                            [u.id]: e.target.value as UserRole,
                          })
                        }
                        className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-slate-50/70"
                      >
                        <option value="USER">USER (เจ้าหน้าที่พัสดุ/ทั่วไป)</option>
                        <option value="EXECUTIVE">
                          EXECUTIVE (ผู้บริหาร — อ่านรายงาน)
                        </option>
                        <option value="ADMIN">ADMIN (ผู้ดูแลระบบ)</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => handleReject(u)}
                      className="flex-1 py-2 px-3 text-xs font-bold text-rose-600 border border-rose-200 hover:bg-rose-50 rounded-xl flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>ปฏิเสธ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApprove(u)}
                      className="flex-1 py-2 px-3 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl flex items-center justify-center gap-1 cursor-pointer shadow-2xs"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>อนุมัติสิทธิ์</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// Menu 7: User Management View (จัดการผู้ใช้งาน — 2-Column Layout matching image_a2c66d52.png)
// ============================================================================

export const UserManagementView: React.FC<{
  departments: Department[];
  workGroups?: WorkGroup[];
  onUpdated: () => void;
}> = ({ departments, workGroups = [], onUpdated }) => {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [selectedWgId, setSelectedWgId] = useState<string>('');
  const [pageSize, setPageSize] = useState<number>(10);

  const [form, setForm] = useState({
    username: '',
    password: '',
    name: '',
    email: '',
    role: 'USER' as UserRole,
    departmentId: departments[0]?.id || 'dept_1',
    status: 'ACTIVE',
    position: '',
    providerId: '',
  });

  const loadUsers = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<User[]>('/users');
      setUsers(res || []);
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถโหลดรายชื่อผู้ใช้งานได้');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const filtered = users.filter((u) => {
    if (!searchTerm.trim()) return true;
    const q = searchTerm.toLowerCase();
    return (
      u.name.toLowerCase().includes(q) ||
      u.username.toLowerCase().includes(q) ||
      u.role.toLowerCase().includes(q) ||
      (u.email && u.email.toLowerCase().includes(q))
    );
  });

  const resetForm = () => {
    setEditingUser(null);
    setSelectedWgId('');
    setForm({
      username: '',
      password: '',
      name: '',
      email: '',
      role: 'USER',
      departmentId: departments[0]?.id || 'dept_1',
      status: 'ACTIVE',
      position: '',
      providerId: '',
    });
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      if (editingUser) {
        await apiRequest(`/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name,
            email: form.email,
            role: form.role,
            departmentId: form.departmentId,
            status: form.status,
            position: form.position,
            providerId: form.providerId,
            newPassword: form.password.trim()
              ? form.password.trim()
              : undefined,
          }),
        });
        setSuccessMsg(`อัปเดตข้อมูลของ ${form.name} เรียบร้อยแล้ว`);
      } else {
        await apiRequest('/users', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        setSuccessMsg(`เพิ่มผู้ใช้งาน ${form.name} (@${form.username}) สำเร็จ`);
      }
      resetForm();
      await loadUsers();
      onUpdated();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถบันทึกข้อมูลผู้ใช้งานได้');
    }
  };

  const handleSuspendOrToggle = async (u: User) => {
    setError(null);
    setSuccessMsg(null);
    const nextStatus = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiRequest(`/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setSuccessMsg(
        nextStatus === 'SUSPENDED'
          ? `ระงับสิทธิ์ของ ${u.name} เรียบร้อยแล้ว`
          : `เปิดใช้งานบัญชี ${u.name} เรียบร้อยแล้ว`
      );
      await loadUsers();
      onUpdated();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถเปลี่ยนสถานะผู้ใช้งานได้');
    }
  };

  const availableDepts = selectedWgId
    ? departments.filter((d) => d.workGroupId === selectedWgId)
    : departments;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
          จัดการผู้ใช้งาน (User Management)
        </h1>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="underline cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex justify-between">
          <span>{successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="underline cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {/* 2-Column Layout matching image_a2c66d52.png */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 8 Columns: User List Card (Mobile Cards + Desktop Table) */}
        <div className="lg:col-span-8 bg-white border border-slate-200/90 rounded-3xl overflow-hidden shadow-xs">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Users className="w-4 h-4 text-blue-600" />
              <span>รายชื่อผู้ใช้งาน ({filtered.length})</span>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="ค้นหาชื่อ, username, email..."
                className="w-full h-9 pl-9 pr-3 text-xs border border-slate-200 rounded-full bg-slate-50/60 focus:bg-white focus:border-teal-600"
              />
            </div>
          </div>

          {/* Mobile User Cards (< md) */}
          <div className="md:hidden divide-y divide-slate-100">
            {loading ? (
              <div className="py-12 text-center text-xs text-slate-400">
                กำลังโหลดรายชื่อผู้ใช้งาน...
              </div>
            ) : (
              filtered.slice(0, pageSize).map((u) => {
                const dept = departments.find((d) => d.id === u.departmentId);
                const wg = workGroups.find((w) => w.id === dept?.workGroupId);
                const initial = (u.name || u.username || 'U')
                  .trim()
                  .charAt(0);
                return (
                  <div key={u.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-blue-50 border border-blue-100 text-blue-600 font-extrabold text-xs flex items-center justify-center shrink-0">
                          {initial}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 text-sm truncate">
                            {u.name}
                          </div>
                          <div className="text-xs text-slate-400 font-mono">
                            @{u.username}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold font-mono ${
                            u.role === 'ADMIN'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : u.role === 'EXECUTIVE'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          {u.role}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            u.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : u.status === 'PENDING'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {u.status === 'ACTIVE'
                            ? 'ปกติ'
                            : u.status === 'PENDING'
                            ? 'รออนุมัติ'
                            : 'ระงับ'}
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2 border border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5">
                        <Briefcase className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span>{wg?.name || 'กลุ่มงานบริหารทั่วไป'}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                        <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{dept?.name || '-'}</span>
                      </span>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingUser(u);
                          const userDept = departments.find(
                            (d) => d.id === u.departmentId
                          );
                          setSelectedWgId(userDept?.workGroupId || '');
                          setForm({
                            username: u.username,
                            password: '',
                            name: u.name,
                            email: u.email || '',
                            role: u.role,
                            departmentId: u.departmentId || 'dept_1',
                            status: u.status,
                            position: u.position || '',
                            providerId: u.providerId || '',
                          });
                          document
                            .getElementById('user-form-card')
                            ?.scrollIntoView({ behavior: 'smooth' });
                        }}
                        className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>แก้ไข / รีเซ็ตรหัส</span>
                      </button>
                      {u.role !== 'ADMIN' && (
                        <button
                          type="button"
                          onClick={() => handleSuspendOrToggle(u)}
                          className="px-3 py-1.5 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-xl inline-flex items-center gap-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>
                            {u.status === 'ACTIVE'
                              ? 'ระงับสิทธิ์'
                              : 'เปิดใช้งาน'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Table (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/70 border-b border-slate-100 text-slate-500 font-bold">
                  <th className="py-3 px-4">ชื่อ-นามสกุล</th>
                  <th className="py-3 px-3">กลุ่มงาน</th>
                  <th className="py-3 px-3">ฝ่าย/งาน</th>
                  <th className="py-3 px-3 text-center">สิทธิ์</th>
                  <th className="py-3 px-3 text-center">สถานะ</th>
                  <th className="py-3 px-4 text-center">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      กำลังโหลดรายชื่อผู้ใช้งาน...
                    </td>
                  </tr>
                ) : (
                  filtered.slice(0, pageSize).map((u) => {
                    const dept = departments.find(
                      (d) => d.id === u.departmentId
                    );
                    const wg = workGroups.find(
                      (w) => w.id === dept?.workGroupId
                    );
                    const initial = (u.name || u.username || 'U')
                      .trim()
                      .charAt(0);

                    return (
                      <tr key={u.id} className="hover:bg-slate-50/80">
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-blue-50 border border-blue-100 text-blue-600 font-extrabold text-xs flex items-center justify-center shrink-0">
                              {initial}
                            </div>
                            <div>
                              <div className="font-bold text-slate-900">
                                {u.name}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono">
                                {u.username}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-slate-600">
                          <div className="flex items-center gap-1.5">
                            <Briefcase className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span className="truncate max-w-[140px]">
                              {wg?.name || 'กลุ่มงานบริหารทั่วไป'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-slate-600">
                          <div className="flex items-center gap-1.5">
                            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate max-w-[120px]">
                              {dept?.name || '-'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-center">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold font-mono ${
                              u.role === 'ADMIN'
                                ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                : u.role === 'EXECUTIVE'
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 text-center">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                              u.status === 'ACTIVE'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : u.status === 'PENDING'
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {u.status === 'ACTIVE'
                              ? 'ใช้งานปกติ'
                              : u.status === 'PENDING'
                              ? 'รออนุมัติ'
                              : 'ระงับสิทธิ์'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUser(u);
                                const userDept = departments.find(
                                  (d) => d.id === u.departmentId
                                );
                                setSelectedWgId(userDept?.workGroupId || '');
                                setForm({
                                  username: u.username,
                                  password: '',
                                  name: u.name,
                                  email: u.email || '',
                                  role: u.role,
                                  departmentId: u.departmentId || 'dept_1',
                                  status: u.status,
                                  position: u.position || '',
                                  providerId: u.providerId || '',
                                });
                              }}
                              className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg cursor-pointer"
                              title="แก้ไขผู้ใช้งาน / รีเซ็ตรหัสผ่าน"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            {u.role !== 'ADMIN' && (
                              <button
                                type="button"
                                onClick={() => handleSuspendOrToggle(u)}
                                className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title={
                                  u.status === 'ACTIVE'
                                    ? 'ระงับสิทธิ์ผู้ใช้งาน'
                                    : 'เปิดใช้งานปกติ'
                                }
                              >
                                <X className="w-4 h-4" />
                              </button>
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

          <div className="px-4 sm:px-5 py-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <span>แสดง</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="h-7 px-2 border border-slate-200 rounded-lg bg-white text-slate-700 font-semibold"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
              <span>รายชื่อ (ทั้งหมด {filtered.length} รายชื่อ)</span>
            </div>
            <div className="font-mono text-slate-500">หน้า 1 / 1</div>
          </div>
        </div>

        {/* Right 4 Columns: Sticky Add / Edit User Card */}
        <div
          id="user-form-card"
          className="lg:col-span-4 bg-white border border-slate-200/90 rounded-3xl p-5 shadow-xs space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-emerald-600" />
                <span>
                  {editingUser
                    ? `แก้ไขผู้ใช้งาน @${editingUser.username}`
                    : 'เพิ่มผู้ใช้งานใหม่'}
                </span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {editingUser
                  ? 'แก้ไขสังกัด สิทธิ์การใช้งาน หรือตั้งรหัสผ่านใหม่'
                  : 'กรณีแอดมินสร้างให้เอง ระบบจะเปิดใช้งานให้อัตโนมัติ'}
              </p>
            </div>
            {editingUser && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs font-bold text-slate-500 hover:text-slate-800 underline cursor-pointer"
              >
                + โหมดสร้างใหม่
              </button>
            )}
          </div>

          <form onSubmit={handleSaveUser} className="space-y-3 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                ชื่อ-นามสกุล
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/40 focus:bg-white"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                อีเมล
              </label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/40 focus:bg-white"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Username
              </label>
              <input
                type="text"
                required
                disabled={Boolean(editingUser)}
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/40 focus:bg-white disabled:opacity-60 font-mono"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Password{' '}
                {editingUser && (
                  <span className="font-normal text-slate-400">
                    (เว้นว่างหากไม่เปลี่ยน)
                  </span>
                )}
              </label>
              <input
                type="password"
                required={!editingUser}
                minLength={6}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/40 focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  กลุ่มงาน
                </label>
                <select
                  value={selectedWgId}
                  onChange={(e) => {
                    const wgId = e.target.value;
                    setSelectedWgId(wgId);
                    const firstDept = departments.find(
                      (d) => !wgId || d.workGroupId === wgId
                    );
                    if (firstDept) {
                      setForm((prev) => ({
                        ...prev,
                        departmentId: firstDept.id,
                      }));
                    }
                  }}
                  className="w-full h-9 px-2.5 border border-slate-200 rounded-xl bg-white"
                >
                  <option value="">-- เลือก --</option>
                  {workGroups.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ฝ่าย/งาน
                </label>
                <select
                  value={form.departmentId}
                  onChange={(e) =>
                    setForm({ ...form, departmentId: e.target.value })
                  }
                  className="w-full h-9 px-2.5 border border-slate-200 rounded-xl bg-white"
                >
                  {availableDepts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                สิทธิ์การใช้งาน
              </label>
              <select
                value={form.role}
                onChange={(e) =>
                  setForm({ ...form, role: e.target.value as UserRole })
                }
                className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-white font-semibold"
              >
                <option value="USER">USER (ทั่วไป)</option>
                <option value="EXECUTIVE">EXECUTIVE (ผู้บริหาร)</option>
                <option value="ADMIN">ADMIN (ผู้ดูแลระบบ)</option>
              </select>
            </div>

            {editingUser && (
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  สถานะบัญชี
                </label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-white font-semibold"
                >
                  <option value="ACTIVE">ใช้งานปกติ (ACTIVE)</option>
                  <option value="PENDING">รออนุมัติ (PENDING)</option>
                  <option value="SUSPENDED">ระงับสิทธิ์ (SUSPENDED)</option>
                </select>
              </div>
            )}

            <button
              type="submit"
              className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-xl transition-colors cursor-pointer shadow-xs mt-2"
            >
              บันทึก
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Menu 8: Recycle Bin View (ถังขยะกู้คืนข้อมูล — matching image_cb7ab0c4.png)
// ============================================================================

export const RecycleBinView: React.FC<{ onRestored: () => void }> = ({
  onRestored,
}) => {
  const [deletedItems, setDeletedItems] = useState<ProcurementRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [permDeleteTarget, setPermDeleteTarget] = useState<{
    record: ProcurementRecord;
    confirmRequestId: string;
    reason: string;
  } | null>(null);

  const loadDeleted = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: ProcurementRecord[] }>(
        '/procurements?onlyDeleted=true'
      );
      setDeletedItems(res.items || []);
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถโหลดข้อมูลถังขยะได้');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDeleted();
  }, []);

  const filteredDeleted = deletedItems.filter((r) => {
    if (!searchTerm.trim()) return true;
    const q = searchTerm.toLowerCase();
    return (
      r.requestId.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q) ||
      (r.company && r.company.toLowerCase().includes(q)) ||
      (r.remarks && r.remarks.toLowerCase().includes(q))
    );
  });

  const handleRestore = async (rec: ProcurementRecord) => {
    setError(null);
    try {
      await apiRequest(`/procurements/${rec.id}/restore`, { method: 'POST' });
      await loadDeleted();
      onRestored();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถกู้คืนรายการได้');
    }
  };

  const handleRestoreAll = async () => {
    setError(null);
    try {
      for (const item of filteredDeleted) {
        await apiRequest(`/procurements/${item.id}/restore`, {
          method: 'POST',
        });
      }
      await loadDeleted();
      onRestored();
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถกู้คืนรายการทั้งหมดได้');
    }
  };

  const handlePermanentDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permDeleteTarget) return;
    setError(null);
    try {
      await apiRequest(
        `/procurements/${permDeleteTarget.record.id}/permanent`,
        {
          method: 'DELETE',
          body: JSON.stringify({
            confirmRequestId: permDeleteTarget.confirmRequestId,
            reason: permDeleteTarget.reason,
          }),
        }
      );
      setPermDeleteTarget(null);
      await loadDeleted();
      onRestored();
    } catch (err: any) {
      setError(err.message || 'ไม่อนุญาตให้ลบถาวร');
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs space-y-5">
        {/* Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                ถังขยะกู้คืนข้อมูล (Recycle Bin)
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-600 text-xs font-extrabold">
                {deletedItems.length} รายการ
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              รายการที่ถูกลบออกจากทะเบียนคุมจะถูกเก็บไว้ที่นี่
              เพื่อความปลอดภัยของข้อมูลราชการ (เฉพาะ Admin
              ที่สามารถกู้คืนหรือลบถาวรได้)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {filteredDeleted.length > 0 && (
              <button
                type="button"
                onClick={handleRestoreAll}
                className="h-9 px-4 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-full flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>กู้คืนทั้งหมด ({filteredDeleted.length})</span>
              </button>
            )}

            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="ค้นหาเลขที่, หมวด, บริษัท..."
                className="w-full h-9 pl-9 pr-3 text-xs border border-slate-200 rounded-full bg-slate-50/70 focus:bg-white"
              />
            </div>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex justify-between">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="underline cursor-pointer"
            >
              ปิด
            </button>
          </div>
        )}

        {/* Mobile Deleted Cards (< md) + Desktop Table (>= md) */}
        <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
          <div className="md:hidden divide-y divide-slate-100">
            {loading ? (
              <div className="py-12 text-center text-xs text-slate-400">
                กำลังโหลดรายการในถังขยะ...
              </div>
            ) : filteredDeleted.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                ถังขยะว่างเปล่า ไม่มีรายการที่ถูกลบ
              </div>
            ) : (
              filteredDeleted.map((rec) => (
                <div key={rec.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono font-extrabold text-sm text-slate-900">
                        {rec.requestId}
                      </div>
                      <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                        <Calendar className="w-3 h-3" />
                        <span>วันที่ขอ: {rec.requestDate}</span>
                      </div>
                    </div>
                    <div className="text-right font-mono font-extrabold text-slate-900">
                      {rec.amount === null
                        ? 'ไม่ระบุเงิน'
                        : `฿${Number(rec.amount).toLocaleString('th-TH', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}`}
                    </div>
                  </div>

                  <div className="bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                    <div className="font-bold text-slate-900">
                      {rec.category}
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      {rec.remarks || rec.company || '-'}
                    </div>
                  </div>

                  <div className="text-[11px] text-slate-500 flex flex-wrap justify-between gap-1">
                    <span className="font-mono text-rose-600 font-bold">
                      ลบเมื่อ:{' '}
                      {rec.deletedAt
                        ? new Date(rec.deletedAt).toLocaleString('th-TH', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '-'}
                    </span>
                    <span>โดย: {rec.deletedBy || 'ไม่ระบุ'}</span>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleRestore(rec)}
                      className="flex-1 py-2 text-xs font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>กู้คืน</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPermDeleteTarget({
                          record: rec,
                          confirmRequestId: '',
                          reason: '',
                        })
                      }
                      className="flex-1 py-2 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>ลบถาวร</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-100 text-slate-600 font-bold">
                  <th className="py-3.5 px-5">เลขที่เอกสาร</th>
                  <th className="py-3.5 px-4">หมวดพัสดุ / บริษัท</th>
                  <th className="py-3.5 px-4 text-right">จำนวนเงิน (บาท)</th>
                  <th className="py-3.5 px-4">วันที่ลบ / ผู้ลบ</th>
                  <th className="py-3.5 px-5 text-center">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-400">
                      กำลังโหลดรายการในถังขยะ...
                    </td>
                  </tr>
                ) : filteredDeleted.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-14 text-center text-slate-400">
                      ถังขยะว่างเปล่า ไม่มีรายการที่ถูกลบ
                    </td>
                  </tr>
                ) : (
                  filteredDeleted.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50/80">
                      <td className="py-4 px-5 font-mono">
                        <div className="font-extrabold text-slate-900 text-sm">
                          {rec.requestId}
                        </div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                          <Calendar className="w-3 h-3" />
                          <span>วันที่ขอ: {rec.requestDate}</span>
                        </div>
                      </td>
                      <td className="py-4 px-4">
                        <div className="font-bold text-slate-900">
                          {rec.category}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          {rec.remarks || rec.company || '-'}
                        </div>
                      </td>
                      <td className="py-4 px-4 text-right font-mono font-extrabold text-slate-900 tabular-nums">
                        {rec.amount === null
                          ? 'ไม่ระบุจำนวนเงิน'
                          : `${Number(rec.amount).toLocaleString('th-TH', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })} บาท`}
                      </td>
                      <td className="py-4 px-4">
                        <div className="font-bold text-rose-600 font-mono">
                          {rec.deletedAt
                            ? new Date(rec.deletedAt).toLocaleString('th-TH', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : '-'}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          โดย: {rec.deletedBy || 'ไม่ระบุ'}{' '}
                          {rec.deleteReason ? `(${rec.deleteReason})` : ''}
                        </div>
                      </td>
                      <td className="py-4 px-5 text-center whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => handleRestore(rec)}
                          className="px-3.5 py-1.5 text-xs font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-full inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>กู้คืน</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPermDeleteTarget({
                              record: rec,
                              confirmRequestId: '',
                              reason: '',
                            })
                          }
                          className="px-3.5 py-1.5 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-full inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>ลบถาวร</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Multi-Step Permanent Delete Confirmation Modal */}
      {permDeleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-rose-700">
              <ShieldAlert className="w-5 h-5" />
              <h3 className="text-base font-bold">
                ยืนยันการลบข้อมูลถาวร (Permanent Delete)
              </h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              หมายเหตุทางราชการ: ระบบจะปฏิเสธการลบถาวรหากรายการนั้นมีการออกเลขสั่งซื้อ/สั่งจ้าง
              หรือมีประวัติตรวจรับทางราชการแล้ว
              เพื่อรักษาความครบถ้วนของเลขทะเบียน
            </p>
            <form onSubmit={handlePermanentDelete} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  พิมพ์เลขที่คำขอ{' '}
                  <code className="font-mono text-rose-700">
                    {permDeleteTarget.record.requestId}
                  </code>{' '}
                  เพื่อยืนยัน *
                </label>
                <input
                  type="text"
                  required
                  value={permDeleteTarget.confirmRequestId}
                  onChange={(e) =>
                    setPermDeleteTarget({
                      ...permDeleteTarget,
                      confirmRequestId: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  เหตุผลการลบถาวร *
                </label>
                <input
                  type="text"
                  required
                  value={permDeleteTarget.reason}
                  onChange={(e) =>
                    setPermDeleteTarget({
                      ...permDeleteTarget,
                      reason: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPermDeleteTarget(null)}
                  className="px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer"
                >
                  ยืนยันการลบถาวร
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Menu 9: Audit Log View (ประวัติการแก้ไขและกิจกรรมระบบ — matching image_b46cf8d5.png)
// ============================================================================

export const AuditLogView: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionFilter, setActionFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const loadLogs = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        action: actionFilter,
        search,
        limit: '500',
      });
      const res = await apiRequest<AuditLog[]>(
        `/audit-logs?${params.toString()}`
      );
      setLogs(res || []);
    } catch {
      setLogs([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [actionFilter]);

  const handleExportAuditCsv = () => {
    const headers = [
      'วัน-เวลา',
      'ประเภทกิจกรรม',
      'ผู้กระทำ',
      'เลขที่คำขออ้างอิง',
      'รายละเอียด',
    ];
    const rows = logs.map((l) => [
      new Date(l.timestamp).toLocaleString('th-TH'),
      l.action,
      `"${(l.userName || '').replace(/"/g, '""')}"`,
      `"${(l.requestId || '-').replace(/"/g, '""')}"`,
      `"${(l.details || '').replace(/"/g, '""')}"`,
    ]);
    const csv =
      '\uFEFF' +
      [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Audit_Trail_Samchuk.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const filterPills = [
    { id: 'ALL', label: 'ทั้งหมด' },
    { id: 'CREATE', label: 'สร้างใหม่' },
    { id: 'UPDATE', label: 'แก้ไข' },
    { id: 'SOFT_DELETE', label: 'ลงถังขยะ' },
    { id: 'RESTORE', label: 'กู้คืน' },
    { id: 'LOCK', label: 'ล็อคข้อมูล' },
    { id: 'UNLOCK', label: 'ปลดล็อค' },
    { id: 'LOGIN', label: 'เข้าสู่ระบบ' },
  ];

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                ประวัติการแก้ไขและกิจกรรมระบบ (Audit Trail)
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-700 text-xs font-extrabold">
                {logs.length} รายการ
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              บันทึกการกระทำทุกครั้งภายใน Intranet เพื่อความโปร่งใส
              ป้องกันการโต้แย้ง และรองรับการตรวจสอบของ สตง.
            </p>
          </div>

          <button
            type="button"
            onClick={handleExportAuditCsv}
            className="h-9 px-4 text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl flex items-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <Download className="w-3.5 h-3.5 text-teal-600" />
            <span>ส่งออก CSV</span>
          </button>
        </div>

        {/* Filter Bar matching image_b46cf8d5.png */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-slate-500 flex items-center gap-1 mr-1">
              <Filter className="w-3.5 h-3.5 text-teal-600" />
              <span>ประเภท:</span>
            </span>
            {filterPills.map((pill) => {
              const active = actionFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setActionFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    active
                      ? 'bg-[#0F172A] text-white shadow-2xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadLogs()}
              placeholder="ค้นหาเลขที่, ผู้ทำ, รายละเอียด..."
              className="w-full h-9 pl-9 pr-3 text-xs border border-slate-200 rounded-full bg-slate-50/70 focus:bg-white"
            />
          </div>
        </div>

        {/* Card-Based Audit Feed matching image_b46cf8d5.png */}
        <div className="space-y-3">
          {loading ? (
            <div className="py-14 text-center text-xs text-slate-400">
              กำลังโหลดประวัติการใช้งาน...
            </div>
          ) : logs.length === 0 ? (
            <div className="py-14 text-center text-xs text-slate-400 border border-slate-200/80 rounded-2xl">
              ไม่พบประวัติการใช้งานตามเงื่อนไข
            </div>
          ) : (
            logs.map((log) => (
              <div
                key={log.id}
                className="bg-white border border-slate-200/90 rounded-2xl p-4 flex flex-wrap items-start justify-between gap-4 hover:border-teal-200 transition-colors shadow-2xs"
              >
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 text-slate-600 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 font-mono text-[11px] font-extrabold text-slate-800">
                        {log.action}
                      </span>
                      <span className="text-xs text-slate-400 font-mono flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        <span>
                          {new Date(log.timestamp).toLocaleString('th-TH')}
                        </span>
                      </span>
                      {log.requestId && (
                        <span className="px-2 py-0.5 rounded bg-teal-50 text-teal-700 font-mono text-[11px] font-bold">
                          {log.requestId}
                        </span>
                      )}
                    </div>

                    <div className="text-xs font-bold text-slate-800">
                      {log.details}
                    </div>

                    {log.changes && log.changes.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {log.changes.map((c, idx) => (
                          <div
                            key={idx}
                            className="text-xs font-mono bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80"
                          >
                            <strong className="font-sans text-slate-700">
                              {c.label}:
                            </strong>{' '}
                            <span className="text-rose-600">
                              {String(c.oldValue ?? '-')}
                            </span>{' '}
                            &rarr;{' '}
                            <span className="text-emerald-700 font-bold">
                              {String(c.newValue ?? '-')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="text-right text-xs shrink-0">
                  <div className="font-bold text-slate-800 flex items-center justify-end gap-1">
                    <span>👤 {log.userName}</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                    ID: {log.id.slice(0, 10)}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Menu 10: System Settings, 3-Column Organization Manager & Backup/Restore (matching image_40eccdc8.png)
// ============================================================================

export const SettingsBackupView: React.FC<{
  workGroups: WorkGroup[];
  departments: Department[];
  categories: ProcurementCategory[];
  onMasterDataChanged: () => void;
}> = ({ workGroups, departments, categories, onMasterDataChanged }) => {
  const [activeTab, setActiveTab] = useState<
    'ORG_TREE' | 'BUDGET_POLICY' | 'BACKUPS'
  >('ORG_TREE');
  const [mobileOrgStep, setMobileOrgStep] = useState<1 | 2 | 3>(1);

  const [selectedWgId, setSelectedWgId] = useState<string | null>(
    workGroups[0]?.id || null
  );
  const [selectedDeptId, setSelectedDeptId] = useState<string | null>(null);

  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  // New WorkGroup Form
  const [newWg, setNewWg] = useState({ name: '', prefix: '' });

  // New Department Form
  const [newDept, setNewDept] = useState({
    name: '',
    prefix: '',
    requestPrefix: 'สพ ๐๐๓๓.',
    workGroupId: workGroups[0]?.id || 'wg_1',
  });

  // New Category Form
  const [newCat, setNewCat] = useState({
    name: '',
    departmentId: departments[0]?.id || 'dept_1',
  });

  // Budget & App Settings
  const [appSettings, setAppSettings] = useState<Record<string, string>>({
    allocated_budget_2570: '35000000.00',
    allocated_budget_2569: '32000000.00',
    hospital_name: 'โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี',
    default_request_prefix: 'สพ ๐๐๓๓.๐๖/๑๔/',
  });

  // Server Backups
  const [backups, setBackups] = useState<BackupMetadata[]>([]);
  const [backupNotes, setBackupNotes] = useState('');
  const [restorePreview, setRestorePreview] = useState<any | null>(null);
  const [uploadedPayload, setUploadedPayload] = useState<any | null>(null);

  const loadSettingsAndBackups = async () => {
    try {
      const [sRes, bRes] = await Promise.all([
        apiRequest<{ settings: Record<string, string> }>('/settings'),
        apiRequest<BackupMetadata[]>('/backups'),
      ]);
      if (sRes.settings)
        setAppSettings((prev) => ({ ...prev, ...sRes.settings }));
      setBackups(bRes || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadSettingsAndBackups();
  }, []);

  const handleAddWorkGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest('/work-groups', {
        method: 'POST',
        body: JSON.stringify(newWg),
      });
      setNewWg({ name: '', prefix: '' });
      setMsg({ type: 'ok', text: 'เพิ่มกลุ่มงานใหม่เรียบร้อยแล้ว' });
      onMasterDataChanged();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleDeleteWorkGroup = async (wg: WorkGroup) => {
    setMsg(null);
    try {
      await apiRequest(`/work-groups/${wg.id}`, { method: 'DELETE' });
      setMsg({ type: 'ok', text: `ลบกลุ่มงาน ${wg.name} เรียบร้อยแล้ว` });
      onMasterDataChanged();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWgId) return;
    setMsg(null);
    try {
      await apiRequest('/departments', {
        method: 'POST',
        body: JSON.stringify({
          ...newDept,
          workGroupId: selectedWgId,
        }),
      });
      setNewDept({
        name: '',
        prefix: '',
        requestPrefix: 'สพ ๐๐๓๓.',
        workGroupId: selectedWgId,
      });
      setMsg({ type: 'ok', text: 'เพิ่มฝ่าย/งานใหม่เรียบร้อยแล้ว' });
      onMasterDataChanged();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleDeleteDepartment = async (d: Department) => {
    setMsg(null);
    try {
      await apiRequest(`/departments/${d.id}`, { method: 'DELETE' });
      setMsg({ type: 'ok', text: `ลบฝ่าย/งาน ${d.name} เรียบร้อยแล้ว` });
      onMasterDataChanged();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDeptId) return;
    setMsg(null);
    try {
      await apiRequest('/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: newCat.name,
          departmentId: selectedDeptId,
        }),
      });
      setNewCat({
        name: '',
        departmentId: selectedDeptId,
      });
      setMsg({ type: 'ok', text: 'เพิ่มหมวดพัสดุใหม่เรียบร้อยแล้ว' });
      onMasterDataChanged();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: appSettings }),
      });
      setMsg({
        type: 'ok',
        text: 'บันทึกงบประมาณจัดสรรและการตั้งค่าระบบเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleCreateServerBackup = async () => {
    setMsg(null);
    try {
      const res = await apiRequest<{ backup: BackupMetadata; payload: any }>(
        '/backups',
        {
          method: 'POST',
          body: JSON.stringify({
            notes:
              backupNotes ||
              'สำรองฐานข้อมูลฝั่งเซิร์ฟเวอร์พร้อม SHA-256 Checksum',
          }),
        }
      );
      setBackupNotes('');
      setMsg({
        type: 'ok',
        text: `สร้างชุดสำรองข้อมูลฝั่งเซิร์ฟเวอร์สำเร็จ (${
          res.backup.filename
        }) · SHA-256: ${res.backup.checksumSha256.slice(0, 16)}...`,
      });
      await loadSettingsAndBackups();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handlePreviewRestoreFromServer = async (bkp: BackupMetadata) => {
    setMsg(null);
    try {
      const res = await apiRequest('/backups/restore-preview', {
        method: 'POST',
        body: JSON.stringify({ backupId: bkp.id }),
      });
      setUploadedPayload({ backupId: bkp.id });
      setRestorePreview(res);
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const handleFileUploadRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const parsed = JSON.parse(String(ev.target?.result || '{}'));
        const res = await apiRequest('/backups/restore-preview', {
          method: 'POST',
          body: JSON.stringify({ payload: parsed }),
        });
        setUploadedPayload({ payload: parsed });
        setRestorePreview(res);
      } catch (err: any) {
        setMsg({
          type: 'err',
          text:
            err.message || 'ไฟล์ JSON ไม่ถูกต้องตามรูปแบบชุดสำรองข้อมูล',
        });
      }
    };
    reader.readAsText(file);
  };

  const handleExecuteRestore = async () => {
    if (!uploadedPayload) return;
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/backups/restore', {
        method: 'POST',
        body: JSON.stringify(uploadedPayload),
      });
      setRestorePreview(null);
      setUploadedPayload(null);
      setMsg({ type: 'ok', text: res.message });
      onMasterDataChanged();
      await loadSettingsAndBackups();
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message });
    }
  };

  const treeDepartments = selectedWgId
    ? departments.filter((d) => d.workGroupId === selectedWgId)
    : [];
  const treeCategories = selectedDeptId
    ? categories.filter((c) => c.departmentId === selectedDeptId)
    : [];

  return (
    <div className="space-y-5">
      {/* Header matching image_40eccdc8.png */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 flex items-center gap-2.5">
            <Sliders className="w-6 h-6 text-teal-600" />
            <span>การตั้งค่าระบบ &amp; ความปลอดภัย</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            จัดการโครงสร้างองค์กร และสำรองข้อมูลฐานข้อมูลภายใน Intranet
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-2xl border border-slate-200">
          <button
            type="button"
            onClick={() => {
              setActiveTab('ORG_TREE');
              setMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'ORG_TREE'
                ? 'bg-white text-teal-700 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>โครงสร้างองค์กร &amp; หมวดพัสดุ</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('BUDGET_POLICY');
              setMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'BUDGET_POLICY'
                ? 'bg-white text-teal-700 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
            <span>งบจัดสรร &amp; นโยบาย</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('BACKUPS');
              setMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'BACKUPS'
                ? 'bg-white text-teal-700 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <DatabaseBackup className="w-3.5 h-3.5" />
            <span>สำรอง &amp; กู้คืนฐานข้อมูล (Intranet)</span>
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`p-3.5 rounded-2xl border text-xs font-semibold flex justify-between ${
            msg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <span>{msg.text}</span>
          <button
            type="button"
            onClick={() => setMsg(null)}
            className="underline cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {/* TAB 0: 3-COLUMN CASCADING ORGANIZATION TREE matching image_40eccdc8.png */}
      {activeTab === 'ORG_TREE' && (
        <div className="space-y-4">
          {/* Mobile 3-Step Switcher (< lg) so mobile admins don't have to scroll 3 tall columns */}
          <div className="lg:hidden grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-2xl border border-slate-200 text-xs font-bold">
            <button
              type="button"
              onClick={() => setMobileOrgStep(1)}
              className={`py-2 px-2 rounded-xl transition-all cursor-pointer truncate ${
                mobileOrgStep === 1
                  ? 'bg-amber-500 text-white shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              1. กลุ่มงาน ({workGroups.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileOrgStep(2)}
              className={`py-2 px-2 rounded-xl transition-all cursor-pointer truncate ${
                mobileOrgStep === 2
                  ? 'bg-teal-600 text-white shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              2. ฝ่าย/งาน ({treeDepartments.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileOrgStep(3)}
              className={`py-2 px-2 rounded-xl transition-all cursor-pointer truncate ${
                mobileOrgStep === 3
                  ? 'bg-[#0F172A] text-white shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              3. หมวดพัสดุ ({treeCategories.length})
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Column 1: 1. กลุ่มงาน */}
            <div
              className={`${
                mobileOrgStep === 1 ? 'flex' : 'hidden lg:flex'
              } bg-white border border-slate-200/90 rounded-3xl overflow-hidden flex-col shadow-xs min-h-[460px] lg:min-h-[540px]`}
            >
              <div className="px-5 py-3.5 bg-amber-50/90 border-b border-amber-100 text-amber-900 flex justify-between items-center">
                <span className="text-xs font-extrabold flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-amber-600" />
                  <span>1. กลุ่มงาน</span>
                </span>
                <span className="text-[11px] font-mono font-bold text-amber-700">
                  {workGroups.length} กลุ่มงาน
                </span>
              </div>

              {/* Inline Top Add WorkGroup Form */}
              <form
                onSubmit={handleAddWorkGroup}
                className="p-3.5 border-b border-slate-100 space-y-2 text-xs bg-white"
              >
                <input
                  type="text"
                  required
                  value={newWg.name}
                  onChange={(e) => setNewWg({ ...newWg, name: e.target.value })}
                  placeholder="ชื่อกลุ่มงานใหม่..."
                  className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/60 focus:bg-white"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    required
                    value={newWg.prefix}
                    onChange={(e) =>
                      setNewWg({ ...newWg, prefix: e.target.value })
                    }
                    placeholder="ตัวย่อรันเลข (เช่น บท.)"
                    className="flex-1 h-9 px-3 font-mono border border-slate-200 rounded-xl bg-slate-50/60 focus:bg-white"
                  />
                  <button
                    type="submit"
                    className="w-9 h-9 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl flex items-center justify-center shrink-0 cursor-pointer shadow-2xs"
                    title="เพิ่มกลุ่มงาน"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </form>

              {/* WorkGroup List */}
              <div className="p-3 space-y-1.5 flex-1 overflow-y-auto max-h-[420px]">
                {workGroups.map((w) => {
                  const active = selectedWgId === w.id;
                  return (
                    <div
                      key={w.id}
                      onClick={() => {
                        setSelectedWgId(w.id);
                        setSelectedDeptId(null);
                        setNewDept((prev) => ({ ...prev, workGroupId: w.id }));
                        setMobileOrgStep(2);
                      }}
                      className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-center justify-between text-xs cursor-pointer ${
                        active
                          ? 'bg-amber-50/60 border-amber-300 text-slate-900 shadow-2xs'
                          : 'bg-white border-transparent hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div>
                        <div className="font-bold text-slate-900">{w.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                          ตัวย่อกลุ่มงาน:{' '}
                          <strong className="text-amber-600">
                            {w.prefix || '-'}
                          </strong>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono text-slate-400">
                          {
                            departments.filter((d) => d.workGroupId === w.id)
                              .length
                          }{' '}
                          ฝ่าย
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteWorkGroup(w);
                          }}
                          className="p-1 text-slate-300 hover:text-rose-500 rounded cursor-pointer"
                          title="ลบกลุ่มงาน"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Column 2: 2. ฝ่าย/งาน */}
            <div
              className={`${
                mobileOrgStep === 2 ? 'flex' : 'hidden lg:flex'
              } bg-white border border-slate-200/90 rounded-3xl overflow-hidden flex-col shadow-xs min-h-[460px] lg:min-h-[540px]`}
            >
              <div className="px-5 py-3.5 bg-slate-100/80 border-b border-slate-200/80 text-slate-700 flex justify-between items-center">
                <span className="text-xs font-extrabold flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-slate-500" />
                  <span>2. ฝ่าย/งาน</span>
                </span>
                <span className="text-[11px] font-mono font-bold text-slate-500">
                  {treeDepartments.length} ฝ่าย
                </span>
              </div>

              {selectedWgId && (
                <form
                  onSubmit={handleAddDepartment}
                  className="p-3.5 border-b border-slate-100 space-y-2 text-xs bg-white"
                >
                  <input
                    type="text"
                    required
                    value={newDept.name}
                    onChange={(e) =>
                      setNewDept({
                        ...newDept,
                        name: e.target.value,
                      })
                    }
                    placeholder="ชื่อฝ่าย/งานใหม่..."
                    className="w-full h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/60 focus:bg-white"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      required
                      value={newDept.requestPrefix}
                      onChange={(e) =>
                        setNewDept({
                          ...newDept,
                          requestPrefix: e.target.value,
                        })
                      }
                      placeholder="เลขคำขอ (เช่น สพ ๐๐๓๓.๐๖/๑๔/)"
                      className="flex-1 h-9 px-3 font-mono border border-slate-200 rounded-xl bg-slate-50/60 focus:bg-white"
                    />
                    <button
                      type="submit"
                      className="w-9 h-9 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl flex items-center justify-center shrink-0 cursor-pointer shadow-2xs"
                      title="เพิ่มฝ่าย/งาน"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </form>
              )}

              <div className="p-3 space-y-1.5 flex-1 overflow-y-auto max-h-[420px]">
                {!selectedWgId ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    กรุณาเลือกกลุ่มงานก่อน
                  </div>
                ) : treeDepartments.length === 0 ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    ยังไม่มีฝ่าย/งานในกลุ่มงานนี้
                  </div>
                ) : (
                  treeDepartments.map((d) => {
                    const active = selectedDeptId === d.id;
                    return (
                      <div
                        key={d.id}
                        onClick={() => {
                          setSelectedDeptId(d.id);
                          setNewCat((prev) => ({
                            ...prev,
                            departmentId: d.id,
                          }));
                          setMobileOrgStep(3);
                        }}
                        className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-center justify-between text-xs cursor-pointer ${
                          active
                            ? 'bg-teal-50/60 border-teal-300 text-slate-900 shadow-2xs'
                            : 'bg-white border-transparent hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <div>
                          <div className="font-bold text-slate-900">
                            {d.name}
                          </div>
                          <div className="text-[11px] text-teal-600 font-mono mt-0.5">
                            เลขคำขอ: {d.requestPrefix || '-'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-slate-400">
                            {
                              categories.filter((c) => c.departmentId === d.id)
                                .length
                            }{' '}
                            หมวด
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteDepartment(d);
                            }}
                            className="p-1 text-slate-300 hover:text-rose-500 rounded cursor-pointer"
                            title="ลบฝ่าย/งาน"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Column 3: 3. หมวดพัสดุ */}
            <div
              className={`${
                mobileOrgStep === 3 ? 'flex' : 'hidden lg:flex'
              } bg-white border border-slate-200/90 rounded-3xl overflow-hidden flex-col shadow-xs min-h-[460px] lg:min-h-[540px]`}
            >
              <div className="px-5 py-3.5 bg-slate-100/80 border-b border-slate-200/80 text-slate-700 flex justify-between items-center">
                <span className="text-xs font-extrabold flex items-center gap-2">
                  <Layers className="w-4 h-4 text-slate-500" />
                  <span>3. หมวดพัสดุ</span>
                </span>
                <span className="text-[11px] font-mono font-bold text-slate-500">
                  {treeCategories.length} หมวด
                </span>
              </div>

              {selectedDeptId && (
                <form
                  onSubmit={handleAddCategory}
                  className="p-3.5 border-b border-slate-100 flex items-center gap-2 text-xs bg-white"
                >
                  <input
                    type="text"
                    required
                    value={newCat.name}
                    onChange={(e) =>
                      setNewCat({
                        name: e.target.value,
                        departmentId: selectedDeptId,
                      })
                    }
                    placeholder="ชื่อหมวดพัสดุใหม่..."
                    className="flex-1 h-9 px-3 border border-slate-200 rounded-xl bg-slate-50/60 focus:bg-white"
                  />
                  <button
                    type="submit"
                    className="w-9 h-9 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl flex items-center justify-center shrink-0 cursor-pointer shadow-2xs"
                    title="เพิ่มหมวดพัสดุ"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </form>
              )}

              <div className="p-3 space-y-1.5 flex-1 overflow-y-auto max-h-[420px]">
                {!selectedDeptId ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    กรุณาเลือกฝ่าย/งานก่อน
                  </div>
                ) : treeCategories.length === 0 ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    ยังไม่มีหมวดพัสดุในฝ่าย/งานนี้
                  </div>
                ) : (
                  treeCategories.map((c) => (
                    <div
                      key={c.id}
                      className="p-3.5 rounded-2xl border border-slate-100 bg-slate-50/60 flex items-center justify-between text-xs"
                    >
                      <span className="font-bold text-slate-800">{c.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                        ใช้งานปกติ
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: BUDGET & GO-LIVE POLICY */}
      {activeTab === 'BUDGET_POLICY' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs">
            <h3 className="text-sm font-extrabold text-slate-900 mb-4">
              กำหนดงบประมาณจัดสรรประจำปี (สำหรับแสดงบน Dashboard ผู้บริหาร)
            </h3>
            <form onSubmit={handleSaveSettings} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ชื่อหน่วยงานราชการ
                </label>
                <input
                  type="text"
                  value={appSettings.hospital_name || ''}
                  onChange={(e) =>
                    setAppSettings({
                      ...appSettings,
                      hospital_name: e.target.value,
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  งบประมาณจัดสรร ปีงบประมาณ พ.ศ. 2570 (บาท)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={appSettings.allocated_budget_2570 || ''}
                  onChange={(e) =>
                    setAppSettings({
                      ...appSettings,
                      allocated_budget_2570: e.target.value,
                    })
                  }
                  className="w-full h-9 px-3 font-mono border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  งบประมาณจัดสรร ปีงบประมาณ พ.ศ. 2569 (บาท)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={appSettings.allocated_budget_2569 || ''}
                  onChange={(e) =>
                    setAppSettings({
                      ...appSettings,
                      allocated_budget_2569: e.target.value,
                    })
                  }
                  className="w-full h-9 px-3 font-mono border border-slate-200 rounded-xl"
                />
              </div>
              <button
                type="submit"
                className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl cursor-pointer shadow-xs"
              >
                บันทึกการตั้งค่างบประมาณ
              </button>
            </form>
          </div>

          <div className="lg:col-span-6 bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs space-y-3 text-xs">
            <h3 className="text-sm font-extrabold text-slate-900">
              ข้อกำหนดทางธุรกิจและการออกเลขทะเบียน (System Governance)
            </h3>
            <ul className="space-y-2.5 text-slate-600 list-disc pl-5 leading-relaxed">
              <li>
                <strong>กฎเลขทะเบียนร่วม (Unified Master Sequence):</strong>{' '}
                รันเลขลำดับคำขอซื้อ/ขอจ้าง/อื่นๆ รายงานขอ และผลพิจารณาต่อกันตามปีงบประมาณ
                (1 ต.ค. – 30 ก.ย.)
              </li>
              <li>
                <strong>การบันทึกจำนวนเงิน:</strong> แยก{' '}
                <code className="font-mono">NULL</code> (ไม่ระบุจำนวนเงิน)
                ออกจาก <code className="font-mono">0.00</code> (0 บาท)
                โดยทะเบียน PO/HO ออกเลขเมื่อวงเงิน &ge; 1 บาท และทะเบียนคุมอื่นๆ
                ออกเลขที่อ้างอิงทันทีเมื่อขอเลข
              </li>
              <li>
                <strong>การป้องกันการลบถาวร:</strong>{' '}
                บล็อกการลบถาวรสำหรับรายการที่ออกเลขสั่งซื้อ/จ้างหรือตรวจรับแล้ว
              </li>
            </ul>
          </div>
        </div>
      )}

      {/* TAB 2: SERVER-SIDE VERIFIED BACKUP & RESTORE */}
      {activeTab === 'BACKUPS' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-3xl p-6 shadow-xs space-y-4">
              <div className="flex items-center gap-2">
                <DatabaseBackup className="w-5 h-5 text-teal-600" />
                <h3 className="text-sm font-extrabold text-slate-900">
                  สร้างชุดสำรองข้อมูลฝั่งเซิร์ฟเวอร์ (Verified Server Backup)
                </h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                สร้างไฟล์สำรองข้อมูลบนเซิร์ฟเวอร์ครบทุกตาราง
                พร้อมคำนวณรหัสตรวจสอบความถูกต้อง{' '}
                <code className="font-mono">SHA-256 Checksum</code>{' '}
                เพื่อใช้ตรวจสอบก่อนการกู้คืนจริง
              </p>
              <div className="space-y-3 text-xs">
                <input
                  type="text"
                  value={backupNotes}
                  onChange={(e) => setBackupNotes(e.target.value)}
                  placeholder="ระบุหมายเหตุการสำรองข้อมูล (เช่น ก่อนปิดงบไตรมาส 1/2570)"
                  className="w-full h-9 px-3 border border-slate-200 rounded-xl"
                />
                <button
                  type="button"
                  onClick={handleCreateServerBackup}
                  className="w-full py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                >
                  <DatabaseBackup className="w-4 h-4" />
                  <span>สร้างชุดสำรองข้อมูลฝั่งเซิร์ฟเวอร์ทันที</span>
                </button>
              </div>

              <div className="pt-4 border-t border-slate-100 space-y-2 text-xs">
                <label className="block font-bold text-slate-800">
                  หรืออัปโหลดไฟล์สำรองข้อมูล (.json) เพื่อตรวจสอบก่อนกู้คืน:
                </label>
                <label className="w-full py-2.5 px-3 border border-dashed border-slate-300 hover:border-teal-600 rounded-xl flex items-center justify-center gap-2 cursor-pointer text-slate-700 bg-slate-50">
                  <Upload className="w-4 h-4 text-teal-600" />
                  <span>เลือกไฟล์ JSON Backup เพื่อตรวจสอบ Checksum</span>
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleFileUploadRestore}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            <div className="lg:col-span-7 bg-white border border-slate-200/90 rounded-3xl overflow-hidden shadow-xs">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="text-sm font-extrabold text-slate-900">
                  ประวัติชุดสำรองข้อมูลบนเซิร์ฟเวอร์ (Backup History)
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100 text-slate-600 font-bold">
                      <th className="py-3 px-4">ไฟล์ / วันเวลา</th>
                      <th className="py-3 px-4">SHA-256 Checksum</th>
                      <th className="py-3 px-4 text-right">จำนวนข้อมูล</th>
                      <th className="py-3 px-4 text-right">การจัดการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="py-10 text-center text-slate-400"
                        >
                          ยังไม่มีประวัติการสร้างไฟล์สำรองข้อมูลบนเซิร์ฟเวอร์
                        </td>
                      </tr>
                    ) : (
                      backups.map((b) => (
                        <tr key={b.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4">
                            <div className="font-mono font-bold text-slate-900 truncate max-w-[220px]">
                              {b.filename}
                            </div>
                            <div className="text-slate-400">
                              {new Date(b.createdAt).toLocaleString('th-TH')} ·
                              โดย {b.createdBy}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500">
                            {b.checksumSha256.slice(0, 14)}...
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold">
                            ทะเบียน {b.recordCounts?.procurements ?? 0} รายการ
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                            <a
                              href={`/api/Procurement/backups/${b.id}/download`}
                              target="_blank"
                              rel="noreferrer"
                              className="px-3 py-1.5 border border-slate-200 rounded-xl hover:bg-slate-100 inline-flex items-center gap-1 text-slate-700 font-semibold"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>ดาวน์โหลด</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => handlePreviewRestoreFromServer(b)}
                              className="px-3 py-1.5 bg-[#0F172A] text-white rounded-xl hover:bg-slate-800 font-bold cursor-pointer"
                            >
                              ตรวจสอบ &amp; กู้คืน
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Restore Verification Preview Modal */}
          {restorePreview && (
            <div className="bg-amber-50 border border-amber-300 rounded-3xl p-5 space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-extrabold text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  <span>
                    ผลการตรวจสอบชุดสำรองข้อมูลก่อนกู้คืน (Restore Preview &amp;
                    Checksum Verification)
                  </span>
                </h4>
                <button
                  type="button"
                  onClick={() => setRestorePreview(null)}
                  className="text-amber-900 underline cursor-pointer"
                >
                  ยกเลิก
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white p-4 rounded-2xl border border-amber-200">
                <div>
                  <span className="text-slate-500 block">
                    สถานะ SHA-256 Checksum:
                  </span>
                  <span
                    className={`font-bold ${
                      restorePreview.checksumValid
                        ? 'text-emerald-700'
                        : 'text-rose-600'
                    }`}
                  >
                    {restorePreview.checksumValid
                      ? 'ผ่านการตรวจสอบ (Checksum ตรงกัน 100%)'
                      : 'ไม่ผ่าน (ข้อมูลถูกดัดแปลงหรือเสียหาย)'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">
                    รุ่นโครงสร้างข้อมูล (Schema):
                  </span>
                  <span className="font-mono font-bold">
                    {restorePreview.schemaVersion}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">
                    จำนวนรายการที่จะกู้คืน:
                  </span>
                  <span className="font-mono font-bold">
                    ทะเบียนหลัก {restorePreview.counts?.procurements} · พิจารณา{' '}
                    {restorePreview.counts?.considerations} · ตรวจรับ{' '}
                    {restorePreview.counts?.receivings}
                  </span>
                </div>
              </div>

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setRestorePreview(null)}
                  className="px-4 py-2 bg-white border border-slate-300 rounded-xl font-bold text-slate-700 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={!restorePreview.checksumValid}
                  onClick={handleExecuteRestore}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-xl font-bold cursor-pointer"
                >
                  ยืนยันการกู้คืนข้อมูลเข้าสู่ระบบ
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
