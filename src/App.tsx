/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [FRONTEND SHELL] โครงสร้างหลักของส่วนติดต่อผู้ใช้งาน (Main Application Shell & Navigation)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * คอมโพเนนต์ `App` นี้ทำหน้าที่เป็นโครงสร้างหลัก (Application Shell) ของฝั่ง Frontend:
 *   1. ตรวจสอบเซสชันการเข้าสู่ระบบ (`GET /api/Procurement/auth/me`) เมื่อเปิดหน้าเว็บ
 *   2. โหลดข้อมูลหลักของโรงพยาบาล (กลุ่มงาน `workGroups`, ฝ่าย/งาน `departments`, หมวดพัสดุ `categories`)
 *   3. แสดงแถบเมนูด้านข้าง (Sidebar) ทั้งบน Desktop และ Mobile Slide-over Drawer โดยกรองเมนูตามสิทธิ์ RBAC
 *   4. มีระบบล็อกหน้าจออัตโนมัติ (Idle Screen Lock) เมื่อไม่มีการขยับเมาส์หรือกดแป้นพิมพ์เกิน 15 นาที
 *   5. สลับแสดงผลหน้าจอการทำงานทั้ง 10 เมนูหลักของระบบ
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Award,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShoppingCart,
  Trash2,
  User as UserIcon,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { ExecutiveDashboardView } from './components/ExecutiveDashboardView';
import { GeneralDashboardView } from './components/GeneralDashboardView';
import {
  AuditLogView,
  PendingUsersView,
  RecycleBinView,
  SettingsBackupView,
  UserManagementView,
} from './components/GovernanceAdminViews';
import { LoginRegisterView } from './components/LoginRegisterView';
import { ProcurementRegistryView } from './components/ProcurementRegistryView';
import { RecordHistoryModal } from './components/RecordHistoryModal';
import { ScreenLockModal } from './components/ScreenLockModal';
import { SystemManagementView } from './components/SystemManagementView';
import { apiRequest, getStoredToken, setStoredToken } from './services/api';
import { getFiscalYear } from './shared/numbering';
import {
  Department,
  ProcurementCategory,
  ProcurementRecord,
  RecordType,
  User,
  WorkGroup,
} from './types';

/**
 * รหัสเมนูหลักทั้ง 10 หน้าจอของระบบ
 */
export type MenuKey =
  | 'dashboard'
  | 'executive'
  | 'purchase'
  | 'hiring'
  | 'other'
  | 'pending_users'
  | 'users'
  | 'recycle_bin'
  | 'audit_logs'
  | 'settings'
  | 'system_management';

export default function App() {
  // สถานะผู้ใช้งานปัจจุบันและสถานะการตรวจสอบเซสชันเมื่อเปิดแอปครั้งแรก
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);

  // สถานะเมนูที่กำลังเปิดอยู่ และการเปิด/ปิดแถบเมนูบนมือถือ/คอมพิวเตอร์
  const [activeMenu, setActiveMenu] = useState<MenuKey>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [isScreenLocked, setIsScreenLocked] = useState<boolean>(false);

  // สถานะข้อมูลหลักของโรงพยาบาล (Master Data) ที่ใช้ร่วมกันทุกหน้าจอ
  const [workGroups, setWorkGroups] = useState<WorkGroup[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [categories, setCategories] = useState<ProcurementCategory[]>([]);
  const [pendingUserCount, setPendingUserCount] = useState<number>(0);

  // สถานะตัวกรองเมื่อคลิกเชื่อมโยง (Deep-link) จากการ์ดในหน้า Dashboard มายังหน้าทะเบียนคุม
  const [registryFilterState, setRegistryFilterState] = useState<string>('ALL');
  const [registryFiscalYear, setRegistryFiscalYear] = useState<number>(
    getFiscalYear()
  );

  // สถานะการเปิดหน้าต่างดูประวัติการแก้ไขรายเอกสาร (Record History Modal)
  const [historyTarget, setHistoryTarget] = useState<ProcurementRecord | null>(
    null
  );

  const loadMasterData = useCallback(async (user: User) => {
    try {
      const [wgs, depts, cats] = await Promise.all([
        apiRequest<WorkGroup[]>('/work-groups'),
        apiRequest<Department[]>('/departments'),
        apiRequest<ProcurementCategory[]>('/categories'),
      ]);
      setWorkGroups(wgs || []);
      setDepartments(depts || []);
      setCategories(cats || []);

      if (user.role === 'ADMIN') {
        const pending = await apiRequest<User[]>('/registrations/pending');
        setPendingUserCount((pending || []).length);
      } else {
        setPendingUserCount(0);
      }
    } catch {
      // ignore
    }
  }, []);

  // Verify existing session on mount
  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    apiRequest<{ success: boolean; user: User }>('/auth/me')
      .then((res) => {
        setCurrentUser(res.user);
        loadMasterData(res.user);
      })
      .catch(() => {
        setStoredToken(null);
        setCurrentUser(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, [loadMasterData]);

  // Idle Screen Lock Timer (15 minutes of inactivity)
  useEffect(() => {
    if (!currentUser || isScreenLocked) return;
    const idleTimeoutMs = 15 * 60 * 1000;
    let timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      setIsScreenLocked(true);
    }, idleTimeoutMs);

    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setIsScreenLocked(true);
      }, idleTimeoutMs);
    };

    window.addEventListener('mousemove', resetTimer);
    window.addEventListener('keydown', resetTimer);
    window.addEventListener('click', resetTimer);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousemove', resetTimer);
      window.removeEventListener('keydown', resetTimer);
      window.removeEventListener('click', resetTimer);
    };
  }, [currentUser, isScreenLocked]);

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setStoredToken(null);
    setCurrentUser(null);
    setIsScreenLocked(false);
    setActiveMenu('dashboard');
  };

  const handleNavigateToRegistry = (
    type: RecordType,
    filterState = 'ALL',
    fiscalYear = getFiscalYear()
  ) => {
    setRegistryFilterState(filterState);
    setRegistryFiscalYear(fiscalYear);
    if (type === RecordType.PURCHASE) setActiveMenu('purchase');
    else if (type === RecordType.HIRING) setActiveMenu('hiring');
    else setActiveMenu('other');
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#F8F7FC] flex items-center justify-center text-sm font-medium text-[#667085]">
        กำลังตรวจสอบเซสชันและการเชื่อมต่อฐานข้อมูล...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginRegisterView
        onLoginSuccess={(user) => {
          setCurrentUser(user);
          loadMasterData(user);
          if (user.role === 'EXECUTIVE') {
            setActiveMenu('executive');
          } else {
            setActiveMenu('dashboard');
          }
        }}
      />
    );
  }

  const userDepartment = departments.find(
    (d) => d.id === currentUser.departmentId
  );

  const navItems: Array<{
    key: MenuKey;
    label: string;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    roles: Array<'ADMIN' | 'USER' | 'EXECUTIVE'>;
    badge?: number;
    section: 'MAIN' | 'ADMIN';
  }> = [
    {
      key: 'dashboard',
      label: 'Dashboard ภาพรวม',
      icon: LayoutDashboard,
      roles: ['ADMIN', 'USER', 'EXECUTIVE'],
      section: 'MAIN',
    },
    {
      key: 'executive',
      label: 'Dashboard ผู้บริหาร',
      icon: Award,
      roles: ['ADMIN', 'EXECUTIVE'],
      section: 'MAIN',
    },
    {
      key: 'purchase',
      label: 'ทะเบียนคุมจัดซื้อ (PO)',
      icon: ShoppingCart,
      roles: ['ADMIN', 'USER', 'EXECUTIVE'],
      section: 'MAIN',
    },
    {
      key: 'hiring',
      label: 'ทะเบียนคุมจัดจ้าง (HO)',
      icon: Briefcase,
      roles: ['ADMIN', 'USER', 'EXECUTIVE'],
      section: 'MAIN',
    },
    {
      key: 'other',
      label: 'ทะเบียนคุมอื่นๆ',
      icon: FolderPlus,
      roles: ['ADMIN', 'USER', 'EXECUTIVE'],
      section: 'MAIN',
    },
    {
      key: 'pending_users',
      label: 'รอยืนยันการสมัคร',
      icon: UserCheck,
      roles: ['ADMIN'],
      badge: pendingUserCount > 0 ? pendingUserCount : undefined,
      section: 'ADMIN',
    },
    {
      key: 'users',
      label: 'จัดการผู้ใช้งาน',
      icon: Users,
      roles: ['ADMIN'],
      section: 'ADMIN',
    },
    {
      key: 'recycle_bin',
      label: 'ถังขยะกู้คืนข้อมูล',
      icon: Trash2,
      roles: ['ADMIN'],
      section: 'ADMIN',
    },
    {
      key: 'audit_logs',
      label: 'ประวัติการใช้งาน',
      icon: ShieldAlert,
      roles: ['ADMIN'],
      section: 'ADMIN',
    },
    {
      key: 'settings',
      label: 'ตั้งค่าระบบ & โครงสร้าง',
      icon: Settings,
      roles: ['ADMIN'],
      section: 'ADMIN',
    },
    {
      key: 'system_management',
      label: 'จัดการระบบ',
      icon: Server,
      roles: ['ADMIN'],
      section: 'ADMIN',
    },
  ];

  const visibleMainMenus = navItems.filter(
    (item) => item.section === 'MAIN' && item.roles.includes(currentUser.role)
  );
  const visibleAdminMenus = navItems.filter(
    (item) => item.section === 'ADMIN' && item.roles.includes(currentUser.role)
  );

  const activeMenuObj =
    navItems.find((i) => i.key === activeMenu) || navItems[0];

  const roleThaiLabel =
    currentUser.role === 'ADMIN'
      ? 'ผู้ดูแลระบบ (ADMIN)'
      : currentUser.role === 'EXECUTIVE'
      ? 'ผู้บริหาร (EXECUTIVE)'
      : 'เจ้าหน้าที่พัสดุ (USER)';

  return (
    <div className="min-h-screen bg-[#F4F7F9] flex">
      {/* Mobile Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-30 bg-[#0F172A]/60 lg:hidden no-print"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Left Enterprise Navigation Sidebar (#0F172A Deep Navy + #0D9488 Vibrant Teal) */}
      <aside
        aria-label="เมนูหลักของระบบ"
        className={`fixed inset-y-0 left-0 z-40 ${
          sidebarCollapsed ? 'lg:w-[76px] w-68' : 'w-68'
        } bg-[#0F172A] text-white border-r border-slate-800 flex flex-col justify-between transition-all duration-150 lg:static lg:translate-x-0 no-print shrink-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex-1 flex flex-col min-h-0">
          {/* Brand Header */}
          <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-teal-600 border border-teal-400/30 flex items-center justify-center shrink-0 shadow-xs">
                <Activity size={20} className="text-white" />
              </div>
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <h1 className="text-base font-extrabold tracking-tight text-white truncate">
                    Procurement OS
                  </h1>
                  <p className="text-xs text-teal-300 font-medium truncate">
                    โรงพยาบาลสามชุก สุพรรณบุรี
                  </p>
                </div>
              )}
            </div>

            {/* Desktop Collapse Toggle */}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              className="hidden lg:inline-flex p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer shrink-0"
              title={sidebarCollapsed ? 'ขยายแถบเมนู' : 'ย่อแถบเมนู'}
              aria-label={sidebarCollapsed ? 'ขยายแถบเมนู' : 'ย่อแถบเมนู'}
            >
              {sidebarCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>

            {/* Mobile Close Trigger */}
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden p-1.5 text-slate-300 hover:text-white rounded-lg cursor-pointer"
              aria-label="ปิดแถบเมนู"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Authenticated Staff Identity */}
          <div className="px-4 py-3.5 border-b border-white/10 bg-white/[0.03]">
            <div className="flex items-center gap-3">
              <div
                className="w-9 h-9 bg-teal-600/20 rounded-xl text-teal-300 border border-teal-400/25 flex items-center justify-center shrink-0"
                title={`${currentUser.name} (${roleThaiLabel})`}
              >
                <UserIcon size={17} />
              </div>
              {!sidebarCollapsed && (
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-white truncate">
                    {currentUser.name}
                  </p>
                  <p className="text-xs text-slate-300 truncate mt-0.5">
                    <span className="text-teal-300 font-semibold">
                      {roleThaiLabel}
                    </span>
                    {userDepartment ? (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>{userDepartment.name}</span>
                      </>
                    ) : null}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Navigation Links */}
          <nav className="flex-1 px-3 py-4 space-y-1.5 overflow-y-auto">
            {!sidebarCollapsed && (
              <div className="px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                ระบบงานทะเบียนพัสดุ
              </div>
            )}
            {visibleMainMenus.map((item) => {
              const Icon = item.icon;
              const isActive = activeMenu === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setRegistryFilterState('ALL');
                    setActiveMenu(item.key);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center ${
                    sidebarCollapsed ? 'lg:justify-center' : ''
                  } gap-3 px-3 py-2.5 rounded-xl transition-all text-sm cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-teal-600 text-white font-bold shadow-sm'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white font-medium'
                  }`}
                >
                  <Icon
                    size={18}
                    className={
                      isActive ? 'text-white shrink-0' : 'text-teal-400 shrink-0'
                    }
                  />
                  {!sidebarCollapsed && (
                    <span className="truncate">{item.label}</span>
                  )}
                </button>
              );
            })}

            {visibleAdminMenus.length > 0 && (
              <div className="pt-4 mt-4 border-t border-white/10 space-y-1.5">
                {!sidebarCollapsed && (
                  <div className="px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Shield size={13} className="text-amber-400 shrink-0" />
                    <span>การกำกับดูแลและตั้งค่า</span>
                  </div>
                )}
                {visibleAdminMenus.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeMenu === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      title={item.label}
                      onClick={() => {
                        setActiveMenu(item.key);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full flex items-center ${
                        sidebarCollapsed ? 'lg:justify-center' : 'justify-between'
                      } px-3 py-2.5 rounded-xl transition-all text-sm cursor-pointer whitespace-nowrap ${
                        isActive
                          ? 'bg-teal-600 text-white font-bold shadow-sm'
                          : 'text-slate-300 hover:bg-white/10 hover:text-white font-medium'
                      }`}
                    >
                      <div className="flex items-center gap-3 truncate">
                        <Icon
                          size={18}
                          className={
                            isActive
                              ? 'text-white shrink-0'
                              : 'text-teal-400 shrink-0'
                          }
                        />
                        {!sidebarCollapsed && (
                          <span className="truncate">{item.label}</span>
                        )}
                      </div>
                      {!sidebarCollapsed &&
                        item.badge !== undefined &&
                        item.badge > 0 && (
                          <span className="bg-amber-500 text-slate-950 text-xs font-mono font-extrabold px-2 py-0.5 rounded-full shrink-0">
                            {item.badge}
                          </span>
                        )}
                    </button>
                  );
                })}
              </div>
            )}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-3.5 border-t border-white/10 bg-black/20 space-y-2.5">
          <button
            type="button"
            title="ออกจากระบบ"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 bg-white/10 hover:bg-rose-600 text-white border border-white/10 rounded-xl transition-colors text-sm font-semibold cursor-pointer whitespace-nowrap"
          >
            <LogOut size={16} />
            {!sidebarCollapsed && <span>ออกจากระบบ</span>}
          </button>
          {!sidebarCollapsed && (
            <div className="text-xs text-slate-400 text-center leading-tight">
              โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 pb-20 lg:pb-0">
        {/* Top Bar — 3-Zone Enterprise Contract (Mobile & Desktop Responsive) */}
        <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 px-3.5 sm:px-6 py-2.5 sm:py-3.5 flex items-center justify-between gap-2 sm:gap-8 no-print sticky top-0 z-20">
          {/* Zone 1: Mobile Trigger & Breadcrumb */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-700 hover:text-slate-900 bg-slate-100/80 hover:bg-slate-200/70 rounded-xl cursor-pointer shrink-0"
              aria-label="เปิดแถบเมนู"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm truncate">
                <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                  ระบบทะเบียนคุมพัสดุ
                </span>
                <span
                  className="text-slate-300 hidden sm:inline"
                  aria-hidden="true"
                >
                  /
                </span>
                <span className="font-extrabold text-slate-900 truncate text-sm sm:text-base">
                  {activeMenuObj.label}
                </span>
              </div>
              <div className="md:hidden text-[11px] text-slate-500 font-mono truncate">
                ปีงบ พ.ศ. {getFiscalYear()}
                {userDepartment?.requestPrefix
                  ? ` · ${userDepartment.requestPrefix}`
                  : ''}
              </div>
            </div>
          </div>

          {/* Zone 2: Unboxed Institutional Context Metadata */}
          <div className="hidden md:flex items-center gap-3 text-sm text-slate-600 whitespace-nowrap shrink-0">
            <span>
              ปีงบประมาณปัจจุบัน:{' '}
              <strong className="font-mono font-bold text-slate-900">
                พ.ศ. {getFiscalYear()}
              </strong>
            </span>
            {userDepartment?.requestPrefix && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  คำนำหน้าเลขคำขอ:{' '}
                  <strong className="font-mono font-bold text-teal-700">
                    {userDepartment.requestPrefix}
                  </strong>
                </span>
              </>
            )}
          </div>

          {/* Zone 3: Single Primary Session Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsScreenLocked(true)}
              className="min-h-[40px] px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-800 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors shadow-2xs"
              title="ล็อกหน้าจอชั่วคราว"
            >
              <Lock className="w-4 h-4 text-teal-600 shrink-0" />
              <span className="hidden xs:inline sm:inline">ล็อกหน้าจอ</span>
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeMenu === 'dashboard' && (
            <GeneralDashboardView
              workGroups={workGroups}
              departments={departments}
              onNavigateToRegistry={handleNavigateToRegistry}
              onInspectHistory={(rec) => setHistoryTarget(rec)}
            />
          )}

          {activeMenu === 'executive' && <ExecutiveDashboardView />}

          {activeMenu === 'purchase' && (
            <ProcurementRegistryView
              type={RecordType.PURCHASE}
              currentUser={currentUser}
              workGroups={workGroups}
              departments={departments}
              categories={categories}
              initialFilterState={registryFilterState}
              initialFiscalYear={registryFiscalYear}
              onInspectHistory={(rec) => setHistoryTarget(rec)}
              onDataChanged={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'hiring' && (
            <ProcurementRegistryView
              type={RecordType.HIRING}
              currentUser={currentUser}
              workGroups={workGroups}
              departments={departments}
              categories={categories}
              initialFilterState={registryFilterState}
              initialFiscalYear={registryFiscalYear}
              onInspectHistory={(rec) => setHistoryTarget(rec)}
              onDataChanged={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'other' && (
            <ProcurementRegistryView
              type={RecordType.OTHER}
              currentUser={currentUser}
              workGroups={workGroups}
              departments={departments}
              categories={categories}
              initialFilterState={registryFilterState}
              initialFiscalYear={registryFiscalYear}
              onInspectHistory={(rec) => setHistoryTarget(rec)}
              onDataChanged={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'pending_users' && currentUser.role === 'ADMIN' && (
            <PendingUsersView
              departments={departments}
              workGroups={workGroups}
              onUpdated={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'users' && currentUser.role === 'ADMIN' && (
            <UserManagementView
              departments={departments}
              workGroups={workGroups}
              onUpdated={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'recycle_bin' && currentUser.role === 'ADMIN' && (
            <RecycleBinView onRestored={() => loadMasterData(currentUser)} />
          )}

          {activeMenu === 'audit_logs' && currentUser.role === 'ADMIN' && (
            <AuditLogView />
          )}

          {activeMenu === 'settings' && currentUser.role === 'ADMIN' && (
            <SettingsBackupView
              workGroups={workGroups}
              departments={departments}
              categories={categories}
              onMasterDataChanged={() => loadMasterData(currentUser)}
            />
          )}

          {activeMenu === 'system_management' &&
            currentUser.role === 'ADMIN' && <SystemManagementView />}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (Thumb-Zone Ergonomics) */}
      <nav
        aria-label="แถบเมนูลัดบนมือถือ"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 px-1.5 py-1 grid grid-cols-5 items-center no-print shadow-[0_-4px_12px_rgba(15,23,42,0.06)]"
      >
        <button
          type="button"
          onClick={() => {
            setActiveMenu('dashboard');
            setMobileNavOpen(false);
          }}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors cursor-pointer ${
            activeMenu === 'dashboard'
              ? 'text-teal-600 font-extrabold bg-teal-50/70'
              : 'text-slate-500 font-medium'
          }`}
        >
          <LayoutDashboard size={19} />
          <span className="text-[10px] mt-0.5 truncate max-w-full px-1">
            ภาพรวม
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setRegistryFilterState('ALL');
            setActiveMenu('purchase');
            setMobileNavOpen(false);
          }}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors cursor-pointer ${
            activeMenu === 'purchase'
              ? 'text-teal-600 font-extrabold bg-teal-50/70'
              : 'text-slate-500 font-medium'
          }`}
        >
          <ShoppingCart size={19} />
          <span className="text-[10px] mt-0.5 truncate max-w-full px-1">
            จัดซื้อ (PO)
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setRegistryFilterState('ALL');
            setActiveMenu('hiring');
            setMobileNavOpen(false);
          }}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors cursor-pointer ${
            activeMenu === 'hiring'
              ? 'text-teal-600 font-extrabold bg-teal-50/70'
              : 'text-slate-500 font-medium'
          }`}
        >
          <Briefcase size={19} />
          <span className="text-[10px] mt-0.5 truncate max-w-full px-1">
            จัดจ้าง (HO)
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setRegistryFilterState('ALL');
            setActiveMenu('other');
            setMobileNavOpen(false);
          }}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors cursor-pointer ${
            activeMenu === 'other'
              ? 'text-amber-600 font-extrabold bg-amber-50/70'
              : 'text-slate-500 font-medium'
          }`}
        >
          <FolderPlus size={19} />
          <span className="text-[10px] mt-0.5 truncate max-w-full px-1">
            ทะเบียนอื่นๆ
          </span>
        </button>

        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors cursor-pointer ${
            [
              'executive',
              'pending_users',
              'users',
              'recycle_bin',
              'audit_logs',
              'settings',
              'system_management',
            ].includes(activeMenu)
              ? 'text-teal-600 font-extrabold bg-teal-50/70'
              : 'text-slate-500 font-medium'
          }`}
        >
          <Menu size={19} />
          <span className="text-[10px] mt-0.5 truncate max-w-full px-1">
            เมนูทั้งหมด
          </span>
          {pendingUserCount > 0 && (
            <span className="absolute top-1 right-3 w-2 h-2 rounded-full bg-amber-500" />
          )}
        </button>
      </nav>

      {/* Record Audit History Modal */}
      {historyTarget && (
        <RecordHistoryModal
          record={historyTarget}
          onClose={() => setHistoryTarget(null)}
        />
      )}

      {/* Idle / Manual Screen Lock Modal */}
      {isScreenLocked && (
        <ScreenLockModal
          user={currentUser}
          onUnlock={() => setIsScreenLocked(false)}
          onLogout={handleLogout}
        />
      )}
    </div>
  );
}
