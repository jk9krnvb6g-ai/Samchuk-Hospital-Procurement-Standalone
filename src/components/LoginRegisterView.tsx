/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Soft Lavender Professional Edition — Login, Registration & Account Status View
 */

import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FileCheck2,
  KeyRound,
  Lock,
  Search,
  ShieldCheck,
  User as UserIcon,
  UserPlus,
} from 'lucide-react';
import { apiRequest, setStoredToken } from '../services/api';
import { User } from '../types';

interface Props {
  onLoginSuccess: (user: User, token: string) => void;
}

interface PublicDept {
  id: string;
  name: string;
  workGroupId: string;
}

interface PublicWorkGroup {
  id: string;
  name: string;
  prefix: string;
}

export const LoginRegisterView: React.FC<Props> = ({ onLoginSuccess }) => {
  const [mode, setMode] = useState<'LOGIN' | 'REGISTER' | 'STATUS'>('LOGIN');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Registration state
  const [regForm, setRegForm] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    name: '',
    email: '',
    departmentId: 'dept_1',
    position: '',
    providerId: '',
    licenseNo: '',
  });
  const [departments, setDepartments] = useState<PublicDept[]>([]);
  const [workGroups, setWorkGroups] = useState<PublicWorkGroup[]>([]);

  // Registration status check state
  const [statusQueryUser, setStatusQueryUser] = useState('');
  const [statusResult, setStatusResult] = useState<{
    username: string;
    name: string;
    status: string;
    departmentName?: string;
    rejectionReason?: string;
  } | null>(null);

  useEffect(() => {
    apiRequest<{ departments: PublicDept[]; workGroups: PublicWorkGroup[] }>(
      '/auth/public-departments'
    )
      .then((res) => {
        setDepartments(res.departments || []);
        setWorkGroups(res.workGroups || []);
        if (res.departments?.[0]?.id) {
          setRegForm((prev) => ({
            ...prev,
            departmentId: res.departments[0].id,
          }));
        }
      })
      .catch(() => {
        // ignore
      });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!username.trim() || !password) {
      setErrorMsg('กรุณากรอกชื่อผู้ใช้งานและรหัสผ่านให้ครบถ้วน');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        token: string;
        user: User;
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      setStoredToken(res.token);
      onLoginSuccess(res.user, res.token);
    } catch (err: any) {
      setErrorMsg(err.message || 'ไม่สามารถเข้าสู่ระบบได้ กรุณาตรวจสอบข้อมูลอีกครั้ง');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (regForm.password.length < 6) {
      setErrorMsg('รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร');
      return;
    }

    if (regForm.password !== regForm.confirmPassword) {
      setErrorMsg('รหัสผ่านและยืนยันรหัสผ่านไม่ตรงกัน');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(regForm),
        }
      );
      setSuccessMsg(res.message);
      setMode('LOGIN');
      setUsername(regForm.username);
      setPassword('');
    } catch (err: any) {
      setErrorMsg(err.message || 'ไม่สามารถส่งคำขอลงทะเบียนได้');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusQueryUser.trim()) return;
    setErrorMsg(null);
    setStatusResult(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        registration: {
          username: string;
          name: string;
          status: string;
          departmentName?: string;
          rejectionReason?: string;
        };
      }>(`/registrations/status/${encodeURIComponent(statusQueryUser.trim())}`);
      setStatusResult(res.registration);
    } catch (err: any) {
      setErrorMsg(err.message || 'ไม่พบข้อมูลคำขอลงทะเบียนของชื่อผู้ใช้งานนี้');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7F9] flex items-center justify-center p-3 sm:p-6 lg:p-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 bg-white rounded-3xl overflow-hidden border border-slate-200/90 shadow-lg">
        {/* Left Column: Samchuk Hospital Institutional Branding (#0F172A Deep Navy) — Placed second on mobile so login form is at the top */}
        <div className="order-2 lg:order-1 lg:col-span-5 bg-gradient-to-br from-[#0F172A] via-[#131F36] to-[#1E293B] text-white p-6 sm:p-10 flex flex-col justify-between border-t lg:border-t-0 lg:border-r border-slate-800">
          <div>
            {/* Brand Emblem */}
            <div className="flex items-center gap-3.5 mb-6 sm:mb-8">
              <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-teal-600 border border-teal-400/40 flex items-center justify-center shrink-0 shadow-sm">
                <Activity size={24} className="text-white" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                  Samchuk Procurement OS
                </h1>
                <p className="text-xs sm:text-sm text-teal-300 font-semibold mt-0.5">
                  โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี
                </p>
              </div>
            </div>

            <h2 className="text-xl sm:text-2xl font-extrabold text-white leading-snug mb-3">
              ระบบบริหารจัดการทะเบียนคุมพัสดุ จัดซื้อ (PO) จัดจ้าง (HO) และทะเบียนคุมอื่นๆ
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-6 sm:mb-8">
              มาตรฐานงานสารสนเทศพัสดุโรงพยาบาล ออกเลขที่คำขอและเลขที่เอกสารราชการอัตโนมัติตามปีงบประมาณไทย
              (1 ต.ค. – 30 ก.ย.) พร้อมการควบคุมสถานะ 3 ขั้นตอน และระบบตรวจสอบย้อนหลังครบถ้วน
            </p>

            {/* Key Institutional Capabilities */}
            <div className="space-y-4 pt-5 border-t border-white/10 text-xs sm:text-sm text-slate-200">
              <div className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-teal-500/20 border border-teal-400/30 text-teal-300 flex items-center justify-center shrink-0 mt-0.5">
                  <ShieldCheck className="w-4 h-4 text-teal-400" />
                </div>
                <div>
                  <p className="font-bold text-white">
                    ออกเลขลำดับหลักและเลขทะเบียนอัตโนมัติ
                  </p>
                  <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                    ผูกคำนำหน้าเลขคำขอตามฝ่าย/งาน และออกเลข PO, HO หรือเลขที่อ้างอิงตามกลุ่มงานอย่างแม่นยำ
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-teal-500/20 border border-teal-400/30 text-teal-300 flex items-center justify-center shrink-0 mt-0.5">
                  <FileCheck2 className="w-4 h-4 text-teal-400" />
                </div>
                <div>
                  <p className="font-bold text-white">
                    รองรับวงเงินทุกประเภทตามระเบียบพัสดุ
                  </p>
                  <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                    แยกความหมายระหว่างรายการไม่ระบุจำนวนเงิน (NULL) และรายการ 0.00 บาท ออกจากกันอย่างชัดเจน
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-teal-500/20 border border-teal-400/30 text-teal-300 flex items-center justify-center shrink-0 mt-0.5">
                  <Building2 className="w-4 h-4 text-teal-400" />
                </div>
                <div>
                  <p className="font-bold text-white">
                    กำกับดูแลสิทธิ์ตามบทบาทหน้าที่ (RBAC &amp; Audit Trail)
                  </p>
                  <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                    บันทึกประวัติการแก้ไขรายฟิลด์และควบคุมสิทธิ์เจ้าหน้าที่ ผู้บริหาร และผู้ดูแลระบบ
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Quick Login Helper on Desktop */}
          <div className="hidden lg:block mt-8 pt-5 border-t border-white/10">
            <p className="text-xs font-bold text-teal-300 mb-2.5">
              เข้าสู่ระบบด่วนตามบทบาทสิทธิ์ (คลิกเพื่อกรอกข้อมูล):
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setMode('LOGIN');
                  setUsername('admin');
                  setPassword('Samchuk@2570');
                  setErrorMsg(null);
                }}
                className="w-full text-left px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition-colors flex items-center justify-between text-xs cursor-pointer"
              >
                <span>
                  <strong className="text-white font-mono">admin</strong>
                  <span className="text-slate-300"> · ผู้ดูแลระบบพัสดุ (รหัส: Samchuk@2570)</span>
                </span>
                <span className="font-mono text-xs font-bold text-teal-300">
                  ADMIN
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('LOGIN');
                  setUsername('officer');
                  setPassword('Officer@2570');
                  setErrorMsg(null);
                }}
                className="w-full text-left px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition-colors flex items-center justify-between text-xs cursor-pointer"
              >
                <span>
                  <strong className="text-white font-mono">officer</strong>
                  <span className="text-slate-300"> · เจ้าหน้าที่พัสดุ (รหัส: Officer@2570)</span>
                </span>
                <span className="font-mono text-xs font-bold text-emerald-400">
                  USER
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('LOGIN');
                  setUsername('executive');
                  setPassword('Executive@2570');
                  setErrorMsg(null);
                }}
                className="w-full text-left px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition-colors flex items-center justify-between text-xs cursor-pointer"
              >
                <span>
                  <strong className="text-white font-mono">executive</strong>
                  <span className="text-slate-300"> · ผู้บริหาร (รหัส: Executive@2570)</span>
                </span>
                <span className="font-mono text-xs font-bold text-amber-400">
                  EXECUTIVE
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Authentication & Registration Form (First on Mobile) */}
        <div className="order-1 lg:order-2 lg:col-span-7 p-5 sm:p-10 flex flex-col justify-center bg-white">
          {/* Mobile Compact Hospital Brand Header */}
          <div className="flex lg:hidden items-center gap-3 pb-4 mb-4 border-b border-slate-100">
            <div className="w-10 h-10 rounded-xl bg-teal-600 flex items-center justify-center text-white shrink-0 shadow-xs">
              <Activity size={20} />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900">
                โรงพยาบาลสามชุก (Procurement OS)
              </div>
              <div className="text-xs text-slate-500">
                ระบบบริหารจัดการทะเบียนคุมพัสดุ จัดซื้อ (PO) จัดจ้าง (HO)
              </div>
            </div>
          </div>

          {/* Segmented Mode Switcher */}
          <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('LOGIN');
                setErrorMsg(null);
              }}
              className={`flex-1 py-2 px-2 sm:px-3 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'LOGIN'
                  ? 'bg-white text-teal-700 shadow-2xs border border-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              เข้าสู่ระบบ
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('REGISTER');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`flex-1 py-2 px-2 sm:px-3 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'REGISTER'
                  ? 'bg-white text-teal-700 shadow-2xs border border-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ลงทะเบียนขอสิทธิ์
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('STATUS');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`flex-1 py-2 px-2 sm:px-3 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'STATUS'
                  ? 'bg-white text-teal-700 shadow-2xs border border-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ตรวจสถานะคำขอ
            </button>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs sm:text-sm font-semibold flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="mb-5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm font-semibold flex items-start gap-2.5"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span>{successMsg}</span>
            </div>
          )}

          {mode === 'LOGIN' && (
            <div>
              <div className="mb-5">
                <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  เข้าสู่ระบบปฏิบัติงาน
                </h3>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  กรุณาระบุชื่อผู้ใช้งานและรหัสผ่านของเจ้าหน้าที่เพื่อเข้าสู่ระบบทะเบียนคุมพัสดุ
                </p>
              </div>

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-xs sm:text-sm font-bold text-slate-800 mb-1.5"
                  >
                    ชื่อผู้ใช้งาน (Username) <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      id="login-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="กรอกชื่อผู้ใช้งานของท่าน"
                      className="w-full h-11 pl-10 pr-4 text-sm text-slate-900 border border-slate-300 rounded-xl bg-white focus:border-teal-600 transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-xs sm:text-sm font-bold text-slate-800 mb-1.5"
                  >
                    รหัสผ่าน (Password) <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="กรอกรหัสผ่าน"
                      className="w-full h-11 pl-10 pr-11 text-sm text-slate-900 border border-slate-300 rounded-xl bg-white focus:border-teal-600 transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3.5 top-3 text-slate-400 hover:text-slate-800 cursor-pointer"
                      aria-label="แสดงหรือซ่อนรหัสผ่าน"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="pt-1">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-11 px-5 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-extrabold text-sm sm:text-base rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <KeyRound className="w-4 h-4" />
                    <span>
                      {loading ? 'กำลังตรวจสอบสิทธิ์...' : 'เข้าสู่ระบบ'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Mobile Quick-Login Buttons (< lg) right below form for 1-tap access on phones */}
              <div className="lg:hidden mt-5 pt-4 border-t border-slate-100">
                <p className="text-xs font-bold text-slate-600 mb-2">
                  เข้าสู่ระบบด่วนตามบทบาทสิทธิ์ (แตะเพื่อกรอก):
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('LOGIN');
                      setUsername('admin');
                      setPassword('Samchuk@2570');
                      setErrorMsg(null);
                    }}
                    className="p-2.5 rounded-xl bg-teal-50 border border-teal-200 text-left cursor-pointer"
                  >
                    <div className="text-xs font-extrabold text-teal-800 font-mono">
                      ADMIN
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      ผู้ดูแลระบบ
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('LOGIN');
                      setUsername('officer');
                      setPassword('Officer@2570');
                      setErrorMsg(null);
                    }}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-left cursor-pointer"
                  >
                    <div className="text-xs font-extrabold text-slate-800 font-mono">
                      USER
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      จนท.พัสดุ
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('LOGIN');
                      setUsername('executive');
                      setPassword('Executive@2570');
                      setErrorMsg(null);
                    }}
                    className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-left cursor-pointer"
                  >
                    <div className="text-xs font-extrabold text-amber-800 font-mono">
                      EXEC
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      ผู้บริหาร
                    </div>
                  </button>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-slate-500">
                <span>เจ้าหน้าที่ใหม่ที่ยังไม่มีบัญชีผู้ใช้งาน?</span>
                <button
                  type="button"
                  onClick={() => {
                    setMode('REGISTER');
                    setErrorMsg(null);
                  }}
                  className="font-bold text-teal-700 hover:text-teal-800 flex items-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>ลงทะเบียนขอสิทธิ์ใช้งานใหม่</span>
                </button>
              </div>
            </div>
          )}

          {mode === 'REGISTER' && (
            <div>
              <div className="mb-5">
                <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  ลงทะเบียนขอสิทธิ์ใช้งานใหม่
                </h3>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  ข้อมูลของท่านจะถูกส่งไปยังผู้ดูแลระบบ (ADMIN) เพื่อตรวจสอบและอนุมัติสิทธิ์ก่อนเข้าใช้งาน
                </p>
              </div>

              <form onSubmit={handleRegister} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      ชื่อผู้ใช้งาน (Username) <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={regForm.username}
                      onChange={(e) =>
                        setRegForm({ ...regForm, username: e.target.value })
                      }
                      placeholder="ภาษาอังกฤษ เช่น somchai"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      ชื่อ - นามสกุล <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={regForm.name}
                      onChange={(e) =>
                        setRegForm({ ...regForm, name: e.target.value })
                      }
                      placeholder="เช่น นายสมชาย ใจดี"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      รหัสผ่าน (อย่างน้อย 6 ตัวอักษร) <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={regForm.password}
                      onChange={(e) =>
                        setRegForm({ ...regForm, password: e.target.value })
                      }
                      placeholder="กำหนดรหัสผ่าน"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      ยืนยันรหัสผ่าน <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={regForm.confirmPassword}
                      onChange={(e) =>
                        setRegForm({
                          ...regForm,
                          confirmPassword: e.target.value,
                        })
                      }
                      placeholder="กรอกรหัสผ่านอีกครั้ง"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      ฝ่าย / งานต้นสังกัด <span className="text-rose-600">*</span>
                    </label>
                    <select
                      required
                      value={regForm.departmentId}
                      onChange={(e) =>
                        setRegForm({ ...regForm, departmentId: e.target.value })
                      }
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    >
                      {departments.map((d) => {
                        const wg = workGroups.find(
                          (w) => w.id === d.workGroupId
                        );
                        return (
                          <option key={d.id} value={d.id}>
                            {d.name} {wg ? `(${wg.name})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      ตำแหน่งปฏิบัติงาน
                    </label>
                    <input
                      type="text"
                      value={regForm.position}
                      onChange={(e) =>
                        setRegForm({ ...regForm, position: e.target.value })
                      }
                      placeholder="เช่น เจ้าพนักงานพัสดุ"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      รหัส Provider ID (ถ้ามี)
                    </label>
                    <input
                      type="text"
                      value={regForm.providerId}
                      onChange={(e) =>
                        setRegForm({ ...regForm, providerId: e.target.value })
                      }
                      placeholder="ระบุรหัส Provider ID"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1">
                      เลขใบประกอบวิชาชีพ (ถ้ามี)
                    </label>
                    <input
                      type="text"
                      value={regForm.licenseNo}
                      onChange={(e) =>
                        setRegForm({ ...regForm, licenseNo: e.target.value })
                      }
                      placeholder="ระบุเลขใบประกอบวิชาชีพ"
                      className="w-full h-10 px-3.5 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                    />
                  </div>
                </div>

                <div className="pt-3 flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMode('LOGIN')}
                    className="h-10 px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="h-10 px-5 bg-teal-600 hover:bg-teal-700 text-white text-sm font-extrabold rounded-xl transition-colors cursor-pointer"
                  >
                    {loading ? 'กำลังส่งคำขอ...' : 'ส่งคำขอลงทะเบียน'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {mode === 'STATUS' && (
            <div>
              <div className="mb-5">
                <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  ตรวจสอบสถานะการขออนุมัติบัญชี
                </h3>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  ระบุชื่อผู้ใช้งาน (Username) ที่ท่านได้ลงทะเบียนไว้เพื่อตรวจสอบผลการพิจารณาจากผู้ดูแลระบบ
                </p>
              </div>

              <form onSubmit={handleCheckStatus} className="flex flex-col sm:flex-row gap-2.5 mb-6">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="text"
                    required
                    value={statusQueryUser}
                    onChange={(e) => setStatusQueryUser(e.target.value)}
                    placeholder="กรอกชื่อผู้ใช้งาน (Username) ที่ต้องการตรวจสอบ"
                    className="w-full h-11 pl-10 pr-4 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="h-11 px-5 bg-teal-600 hover:bg-teal-700 text-white text-sm font-extrabold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  {loading ? 'กำลังค้นหา...' : 'ตรวจสอบสถานะ'}
                </button>
              </form>

              {statusResult && (
                <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-base font-extrabold text-slate-900">
                        {statusResult.name} (@{statusResult.username})
                      </p>
                      {statusResult.departmentName && (
                        <p className="text-xs text-slate-500">
                          หน่วยงาน: {statusResult.departmentName}
                        </p>
                      )}
                    </div>
                    {statusResult.status === 'APPROVED' ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        อนุมัติแล้ว (เข้าสู่ระบบได้)
                      </span>
                    ) : statusResult.status === 'REJECTED' ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800">
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                        ไม่อนุมัติ
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800">
                        <Clock className="w-3.5 h-3.5 text-amber-600" />
                        รอผู้ดูแลระบบอนุมัติ
                      </span>
                    )}
                  </div>
                  {statusResult.rejectionReason && (
                    <p className="text-xs text-rose-700 pt-2 border-t border-slate-200">
                      เหตุผล: {statusResult.rejectionReason}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
