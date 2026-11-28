/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Menu 1: General Dashboard View (Modern Vibrant Healthcare Design)
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowUpRight,
  Briefcase,
  Building2,
  Calendar,
  Clock,
  Crown,
  History,
  Info,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import {
  DashboardSummaryResponse,
  Department,
  ProcurementRecord,
  RecordType,
  WorkGroup,
} from '../types';
import {
  EnterpriseAlert,
  EnterpriseEmptyState,
  EnterpriseLoadingSkeleton,
  WorkflowStatusIndicator,
} from './ui/EnterpriseUI';

interface Props {
  workGroups: WorkGroup[];
  departments: Department[];
  onNavigateToRegistry: (
    type: RecordType,
    filterState?: string,
    fiscalYear?: number
  ) => void;
  onInspectHistory: (record: ProcurementRecord) => void;
}

const THAI_FISCAL_MONTHS = [
  { monthNum: 10, label: 'ต.ค.' },
  { monthNum: 11, label: 'พ.ย.' },
  { monthNum: 12, label: 'ธ.ค.' },
  { monthNum: 1, label: 'ม.ค.' },
  { monthNum: 2, label: 'ก.พ.' },
  { monthNum: 3, label: 'มี.ค.' },
  { monthNum: 4, label: 'เม.ย.' },
  { monthNum: 5, label: 'พ.ค.' },
  { monthNum: 6, label: 'มิ.ย.' },
  { monthNum: 7, label: 'ก.ค.' },
  { monthNum: 8, label: 'ส.ค.' },
  { monthNum: 9, label: 'ก.ย.' },
];

export const GeneralDashboardView: React.FC<Props> = ({
  workGroups,
  departments,
  onNavigateToRegistry,
  onInspectHistory,
}) => {
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(
    null
  );
  const [allRecordsForChart, setAllRecordsForChart] = useState<
    ProcurementRecord[]
  >([]);
  const [selectedFy, setSelectedFy] = useState<number>(2570);
  const [selectedWg, setSelectedWg] = useState<string>('ALL');
  const [selectedDept, setSelectedDept] = useState<string>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        fiscalYear: String(selectedFy),
        workGroupId: selectedWg,
        departmentId: selectedDept,
      });
      const [res, recordsRes] = await Promise.all([
        apiRequest<DashboardSummaryResponse>(
          `/dashboard/summary?${params.toString()}`
        ),
        apiRequest<
          | ProcurementRecord[]
          | { success: boolean; total: number; items: ProcurementRecord[] }
        >(`/procurements?fiscalYear=${selectedFy}`),
      ]);
      setSummary(res);
      const list = Array.isArray(recordsRes)
        ? recordsRes
        : Array.isArray(recordsRes?.items)
        ? recordsRes.items
        : [];
      setAllRecordsForChart(list);
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถโหลดข้อมูล Dashboard ได้');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, [selectedFy, selectedWg, selectedDept]);

  const formatNum = (val: string | number | null | undefined) => {
    if (val === null || val === undefined) return '0.00';
    return Number(val).toLocaleString('th-TH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const scopedRecords = useMemo(() => {
    const safeList = Array.isArray(allRecordsForChart)
      ? allRecordsForChart
      : [];
    return safeList.filter((r) => {
      if (selectedWg !== 'ALL' && r.workGroupId !== selectedWg) return false;
      if (selectedDept !== 'ALL' && r.departmentId !== selectedDept)
        return false;
      return true;
    });
  }, [allRecordsForChart, selectedWg, selectedDept]);

  // Monthly vertical stacked bar chart data (Oct - Sep)
  const monthlyChartData = useMemo(() => {
    const map = new Map<
      number,
      { count: number; poAmount: number; hoAmount: number; otherAmount: number }
    >();
    THAI_FISCAL_MONTHS.forEach((m) =>
      map.set(m.monthNum, {
        count: 0,
        poAmount: 0,
        hoAmount: 0,
        otherAmount: 0,
      })
    );

    scopedRecords.forEach((rec) => {
      if (!rec.requestDate) return;
      const parts = rec.requestDate.split('-');
      if (parts.length < 2) return;
      const mNum = Number(parts[1]);
      const bucket = map.get(mNum);
      if (!bucket) return;
      bucket.count += 1;
      const amt = rec.amount !== null ? Number(rec.amount) : 0;
      if (rec.type === RecordType.PURCHASE) bucket.poAmount += amt;
      else if (rec.type === RecordType.HIRING) bucket.hoAmount += amt;
      else bucket.otherAmount += amt;
    });

    const rows = THAI_FISCAL_MONTHS.map((m) => {
      const b = map.get(m.monthNum)!;
      return {
        ...m,
        ...b,
        totalAmount: b.poAmount + b.hoAmount + b.otherAmount,
      };
    });
    const rawMax = Math.max(1000, ...rows.map((r) => r.totalAmount));
    // Round up nicely for Y-axis ticks
    const step = Math.ceil(rawMax / 4 / 1000) * 1000;
    const maxScale = Math.max(4000, step * 4);
    return { rows, maxScale, step };
  }, [scopedRecords]);

  // Top 5 Categories
  const topCategories = useMemo(() => {
    const catMap = new Map<string, { amount: number; count: number }>();
    scopedRecords.forEach((r) => {
      const key = r.category || 'อื่นๆ';
      const cur = catMap.get(key) || { amount: 0, count: 0 };
      cur.count += 1;
      cur.amount += r.amount !== null ? Number(r.amount) : 0;
      catMap.set(key, cur);
    });
    const sorted = Array.from(catMap.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);
    const maxCatAmount = Math.max(1, ...sorted.map((s) => s.amount));
    return { items: sorted, maxCatAmount };
  }, [scopedRecords]);

  // Donut Chart proportions
  const donutSegments = useMemo(() => {
    const po = Number(summary?.byType?.PURCHASE?.knownAmountTotal || 0);
    const ho = Number(summary?.byType?.HIRING?.knownAmountTotal || 0);
    const other = Number(summary?.byType?.OTHER?.knownAmountTotal || 0);
    const total = po + ho + other;
    const radius = 58;
    const circumference = 2 * Math.PI * radius;

    if (total <= 0) {
      return {
        total: 0,
        radius,
        circumference,
        poPct: 0,
        hoPct: 0,
        otherPct: 0,
        segments: [
          {
            color: '#E2E8F0',
            dashArray: `${circumference} ${circumference}`,
            dashOffset: 0,
          },
        ],
      };
    }

    const poPct = (po / total) * 100;
    const hoPct = (ho / total) * 100;
    const otherPct = (other / total) * 100;

    const poLen = (po / total) * circumference;
    const hoLen = (ho / total) * circumference;
    const otherLen = (other / total) * circumference;

    return {
      total,
      radius,
      circumference,
      poPct,
      hoPct,
      otherPct,
      segments: [
        {
          label: 'จัดซื้อ',
          color: '#0D9488',
          dashArray: `${poLen} ${circumference}`,
          dashOffset: 0,
        },
        {
          label: 'จัดจ้าง',
          color: '#0F172A',
          dashArray: `${hoLen} ${circumference}`,
          dashOffset: -poLen,
        },
        {
          label: 'อื่นๆ',
          color: '#F59E0B',
          dashArray: `${otherLen} ${circumference}`,
          dashOffset: -(poLen + hoLen),
        },
      ],
    };
  }, [summary]);

  const totalBudget = Number(summary?.totals?.knownAmountTotal || 0);
  const poBudget = Number(summary?.byType?.PURCHASE?.knownAmountTotal || 0);
  const hoBudget = Number(summary?.byType?.HIRING?.knownAmountTotal || 0);
  const otherBudget = Number(summary?.byType?.OTHER?.knownAmountTotal || 0);

  return (
    <div className="space-y-6 pb-8">
      {/* Top Page Title & Filter Controls (Matches Screenshot 1) */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Activity className="w-6 h-6 text-teal-600" />
              <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                Dashboard ภาพรวมระบบ
              </h1>
            </div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700">
              <Crown className="w-3.5 h-3.5 text-amber-500" />
              <span>ข้อมูลภาพรวมโรงพยาบาลสามชุก</span>
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            สรุปภาพรวมงบประมาณและการจัดซื้อจัดจ้าง โรงพยาบาลสามชุก (
            {selectedDept === 'ALL' ? 'ทุกหน่วยงาน' : 'กรองตามหน่วยงาน'})
          </p>
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="flex items-center h-11 bg-white border border-slate-200 rounded-2xl px-3.5 shadow-2xs flex-1 sm:flex-initial min-w-[160px]">
            <Building2 size={15} className="text-teal-600 mr-2 shrink-0" />
            <select
              value={selectedWg}
              onChange={(e) => {
                setSelectedWg(e.target.value);
                setSelectedDept('ALL');
              }}
              className="text-xs font-bold text-slate-800 bg-transparent focus:outline-none cursor-pointer w-full"
            >
              <option value="ALL">ทุกกลุ่มงาน</option>
              {workGroups.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.prefix})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center h-11 bg-white border border-slate-200 rounded-2xl px-3.5 shadow-2xs flex-1 sm:flex-initial">
            <Calendar size={15} className="text-teal-600 mr-2 shrink-0" />
            <div className="flex flex-col mr-2">
              <span className="text-[10px] text-slate-400 font-semibold leading-none">
                ปีงบประมาณ
              </span>
              <select
                value={selectedFy}
                onChange={(e) => setSelectedFy(Number(e.target.value))}
                className="text-xs font-extrabold text-slate-900 bg-transparent focus:outline-none cursor-pointer mt-0.5"
              >
                {(summary?.availableFiscalYears || [2570, 2569, 2568]).map(
                  (fy) => (
                    <option key={fy} value={fy}>
                      พ.ศ. {fy} {fy === 2570 ? '(ปัจจุบัน)' : ''}
                    </option>
                  )
                )}
              </select>
            </div>
          </div>

          <button
            type="button"
            onClick={loadSummary}
            className="h-11 px-3.5 text-slate-700 hover:text-teal-700 border border-slate-200 rounded-2xl bg-white hover:bg-teal-50/50 transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 text-xs font-bold shadow-2xs shrink-0"
            title="รีเฟรชข้อมูล"
          >
            <RefreshCw
              className={`w-4 h-4 text-teal-600 ${
                loading ? 'animate-spin' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {error && (
        <EnterpriseAlert
          type="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}

      {loading && !summary ? <EnterpriseLoadingSkeleton rows={6} /> : null}

      {summary && (
        <>
          {/* Row 1: 4 Hero Summary Cards (Matches Screenshot 1) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-5">
            {/* Card 1: Dark Navy Total Budget Hero Card */}
            <div
              onClick={() =>
                onNavigateToRegistry(RecordType.PURCHASE, 'ALL', selectedFy)
              }
              className="bg-gradient-to-br from-[#0F172A] via-[#131F36] to-[#1E293B] text-white rounded-2xl p-5 sm:p-6 relative overflow-hidden flex flex-col justify-between shadow-md cursor-pointer group hover:shadow-lg transition-all"
            >
              <Wallet className="w-24 h-24 text-white/5 absolute -right-3 -bottom-3 pointer-events-none" />
              <div>
                <p className="text-xs font-semibold text-slate-300">
                  งบประมาณรวมทั้งสิ้น (ที่ระบุวงเงิน)
                </p>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-2xl xl:text-3xl font-extrabold font-mono tabular-nums tracking-tight text-white">
                    {formatNum(totalBudget)}
                  </span>
                  <span className="text-xs font-semibold text-slate-300">
                    บาท
                  </span>
                </div>
              </div>

              <div className="mt-5 sm:mt-6 flex items-center justify-between gap-2 relative z-10">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-teal-500/20 border border-teal-400/40 text-xs font-bold text-teal-300">
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  <span>
                    {Number(
                      summary.totals?.allCount ??
                        (summary.totals as any)?.totalCount ??
                        0
                    ).toLocaleString('th-TH')}{' '}
                    รายการทั้งหมด
                  </span>
                </span>
                <span className="text-xs text-slate-300 font-mono">
                  NULL: {summary.totals?.unvaluedCount ?? 0} · 0฿:{' '}
                  {summary.totals?.zeroAmountCount ?? 0}
                </span>
              </div>
            </div>

            {/* Card 2: Purchase Orders (PO) */}
            <button
              type="button"
              onClick={() =>
                onNavigateToRegistry(RecordType.PURCHASE, 'ALL', selectedFy)
              }
              className="bg-white border border-slate-200/90 hover:border-teal-300 rounded-2xl p-5 sm:p-6 text-left flex flex-col justify-between shadow-2xs hover:shadow-md transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-teal-50 border border-teal-100 text-teal-600 flex items-center justify-center">
                  <ShoppingCart className="w-5 h-5" />
                </div>
                <span className="px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-xs font-bold text-teal-700 font-mono">
                  {summary.byType.PURCHASE.totalCount} รายการ
                </span>
              </div>

              <div className="mt-4">
                <p className="text-xs font-semibold text-slate-500">
                  ยอดรวมจัดซื้อ (PO)
                </p>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-xl xl:text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                    {formatNum(poBudget)}
                  </span>
                  <span className="text-xs text-slate-400 font-medium">
                    บาท
                  </span>
                </div>
              </div>

              <div className="mt-4 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-teal-600 h-full rounded-full"
                  style={{
                    width: `${
                      totalBudget > 0
                        ? Math.max(6, Math.min(100, (poBudget / totalBudget) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
            </button>

            {/* Card 3: Hiring Orders (HO) */}
            <button
              type="button"
              onClick={() =>
                onNavigateToRegistry(RecordType.HIRING, 'ALL', selectedFy)
              }
              className="bg-white border border-slate-200/90 hover:border-slate-400 rounded-2xl p-5 sm:p-6 text-left flex flex-col justify-between shadow-2xs hover:shadow-md transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-slate-100 border border-slate-200 text-slate-800 flex items-center justify-center">
                  <Briefcase className="w-5 h-5" />
                </div>
                <span className="px-3 py-1 rounded-full bg-slate-100 border border-slate-200 text-xs font-bold text-slate-800 font-mono">
                  {summary.byType.HIRING.totalCount} รายการ
                </span>
              </div>

              <div className="mt-4">
                <p className="text-xs font-semibold text-slate-500">
                  ยอดรวมจัดจ้าง (HO)
                </p>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-xl xl:text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                    {formatNum(hoBudget)}
                  </span>
                  <span className="text-xs text-slate-400 font-medium">
                    บาท
                  </span>
                </div>
              </div>

              <div className="mt-4 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-[#0F172A] h-full rounded-full"
                  style={{
                    width: `${
                      totalBudget > 0
                        ? Math.max(6, Math.min(100, (hoBudget / totalBudget) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
            </button>

            {/* Card 4: Other Registry (OTHER) */}
            <button
              type="button"
              onClick={() =>
                onNavigateToRegistry(RecordType.OTHER, 'ALL', selectedFy)
              }
              className="bg-white border border-slate-200/90 hover:border-amber-300 rounded-2xl p-5 sm:p-6 text-left flex flex-col justify-between shadow-2xs hover:shadow-md transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
                  <Archive className="w-5 h-5" />
                </div>
                <span className="px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-xs font-bold text-amber-700 font-mono">
                  {summary.byType.OTHER.totalCount} รายการ
                </span>
              </div>

              <div className="mt-4">
                <p className="text-xs font-semibold text-slate-500">
                  ยอดรวมอื่นๆ
                </p>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-xl xl:text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                    {formatNum(otherBudget)}
                  </span>
                  <span className="text-xs text-slate-400 font-medium">
                    บาท
                  </span>
                </div>
              </div>

              <div className="mt-4 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-amber-500 h-full rounded-full"
                  style={{
                    width: `${
                      totalBudget > 0
                        ? Math.max(
                            6,
                            Math.min(100, (otherBudget / totalBudget) * 100)
                          )
                        : 0
                    }%`,
                  }}
                />
              </div>
            </button>
          </div>

          {/* Row 2: Monthly Vertical Stacked Bar Chart + Donut Chart + Top 5 Categories (Matches Screenshot 1) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left 8 Cols: Monthly Vertical Stacked Bar Chart */}
            <div className="lg:col-span-8 bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 flex flex-col justify-between shadow-2xs overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4 sm:mb-6">
                <div className="flex items-center gap-2">
                  <Clock className="w-5 h-5 text-teal-600 shrink-0" />
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                    สถิติการใช้งบประมาณรายเดือน (ปี {selectedFy})
                  </h3>
                </div>
                <span className="text-[11px] sm:text-xs text-slate-400">
                  หน่วย: บาท (เฉพาะรายการที่ระบุจำนวนเงิน)
                </span>
              </div>

              {/* Scrollable wrapper on narrow phones so 12 monthly columns stay readable */}
              <div className="overflow-x-auto pb-1">
                <div className="min-w-[440px]">
                  {/* Vertical Bar Chart Canvas */}
                  <div className="relative h-64 sm:h-72 flex flex-col justify-end pt-4 pl-12 sm:pl-14 pr-2">
                    {/* Horizontal Grid Lines & Y-Axis Labels */}
                    {[4, 3, 2, 1, 0].map((idx) => {
                      const val = idx * monthlyChartData.step;
                      const bottomPct = (idx / 4) * 100;
                      const label =
                        val === 0
                          ? '0'
                          : val >= 1000
                          ? `${(val / 1000).toLocaleString('th-TH')}k`
                          : String(val);
                      return (
                        <div
                          key={idx}
                          style={{ bottom: `${bottomPct}%` }}
                          className="absolute left-0 right-2 flex items-center pointer-events-none"
                        >
                          <span className="w-10 sm:w-12 text-right pr-2 text-[11px] sm:text-xs font-mono text-slate-400 tabular-nums">
                            {label}
                          </span>
                          <div className="flex-1 border-b border-dashed border-slate-100" />
                        </div>
                      );
                    })}

                    {/* 12 Monthly Columns */}
                    <div className="relative z-10 grid grid-cols-12 gap-1.5 sm:gap-3 items-end h-full">
                      {monthlyChartData.rows.map((m) => {
                        const poH =
                          (m.poAmount / monthlyChartData.maxScale) * 100;
                        const hoH =
                          (m.hoAmount / monthlyChartData.maxScale) * 100;
                        const otherH =
                          (m.otherAmount / monthlyChartData.maxScale) * 100;
                        return (
                          <div
                            key={m.monthNum}
                            className="h-full flex flex-col justify-end items-center group relative"
                          >
                            {/* Hover Tooltip */}
                            {m.totalAmount > 0 && (
                              <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-20 z-20 bg-slate-900 text-white text-xs rounded-xl px-3 py-2 shadow-lg whitespace-nowrap pointer-events-none font-mono">
                                <div className="font-bold text-teal-300 mb-0.5">
                                  เดือน {m.label} ({m.count} รายการ)
                                </div>
                                <div>PO: ฿{formatNum(m.poAmount)}</div>
                                <div>HO: ฿{formatNum(m.hoAmount)}</div>
                                <div>อื่นๆ: ฿{formatNum(m.otherAmount)}</div>
                              </div>
                            )}

                            <div className="w-full max-w-[36px] h-full flex flex-col justify-end rounded-t-md overflow-hidden">
                              {otherH > 0 && (
                                <div
                                  style={{ height: `${Math.max(otherH, 2)}%` }}
                                  className="w-full bg-amber-500 transition-all"
                                />
                              )}
                              {hoH > 0 && (
                                <div
                                  style={{ height: `${Math.max(hoH, 2)}%` }}
                                  className="w-full bg-[#0F172A] transition-all"
                                />
                              )}
                              {poH > 0 && (
                                <div
                                  style={{ height: `${Math.max(poH, 2)}%` }}
                                  className="w-full bg-teal-600 transition-all"
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* X-Axis Month Labels */}
                  <div className="grid grid-cols-12 gap-1.5 sm:gap-3 pl-12 sm:pl-14 pr-2 mt-2.5 text-center">
                    {monthlyChartData.rows.map((m) => (
                      <span
                        key={m.monthNum}
                        className="text-[11px] sm:text-xs font-semibold text-slate-500"
                      >
                        {m.label}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bottom Legend */}
              <div className="mt-5 sm:mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-center gap-4 sm:gap-6 text-xs font-bold">
                <span className="inline-flex items-center gap-2 text-teal-700">
                  <span className="w-3 h-3 rounded-xs bg-teal-600" />
                  <span>จัดซื้อ</span>
                </span>
                <span className="inline-flex items-center gap-2 text-slate-900">
                  <span className="w-3 h-3 rounded-xs bg-[#0F172A]" />
                  <span>จัดจ้าง</span>
                </span>
                <span className="inline-flex items-center gap-2 text-amber-600">
                  <span className="w-3 h-3 rounded-xs bg-amber-500" />
                  <span>อื่นๆ</span>
                </span>
              </div>
            </div>

            {/* Right 4 Cols: Donut Chart + Top 5 Categories */}
            <div className="lg:col-span-4 flex flex-col gap-5">
              {/* Top Card: Donut Chart */}
              <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-2xs flex flex-col items-center">
                <div className="w-full text-left mb-2">
                  <h3 className="text-sm font-extrabold text-slate-900">
                    สัดส่วนงบประมาณตามประเภท
                  </h3>
                </div>

                <div className="relative w-40 h-40 sm:w-44 sm:h-44 flex items-center justify-center my-2">
                  <svg
                    viewBox="0 0 160 160"
                    className="w-full h-full -rotate-90"
                  >
                    <circle
                      cx="80"
                      cy="80"
                      r={donutSegments.radius}
                      fill="transparent"
                      stroke="#F1F5F9"
                      strokeWidth="20"
                    />
                    {donutSegments.segments.map((seg, i) => (
                      <circle
                        key={i}
                        cx="80"
                        cy="80"
                        r={donutSegments.radius}
                        fill="transparent"
                        stroke={seg.color}
                        strokeWidth="20"
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        strokeLinecap="butt"
                      />
                    ))}
                  </svg>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-4 sm:gap-5 text-xs font-bold mt-2">
                  <span className="inline-flex items-center gap-1.5 text-slate-700">
                    <span className="w-2.5 h-2.5 rounded-full bg-teal-600" />
                    <span>จัดซื้อ ({donutSegments.poPct.toFixed(0)}%)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#0F172A]" />
                    <span>จัดจ้าง ({donutSegments.hoPct.toFixed(0)}%)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                    <span>อื่นๆ ({donutSegments.otherPct.toFixed(0)}%)</span>
                  </span>
                </div>
              </div>

              {/* Bottom Card: Top 5 Categories */}
              <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-2xs flex-1">
                <div className="flex items-center gap-2 mb-4">
                  <TrendingUp className="w-4 h-4 text-teal-600" />
                  <h3 className="text-sm font-extrabold text-slate-900">
                    หมวดพัสดุยอดนิยม (Top 5)
                  </h3>
                </div>

                {topCategories.items.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">
                    ยังไม่มีข้อมูลหมวดพัสดุในปีงบประมาณนี้
                  </p>
                ) : (
                  <div className="space-y-3.5">
                    {topCategories.items.map((cat) => {
                      const pct = Math.max(
                        4,
                        Math.min(
                          100,
                          (cat.amount / topCategories.maxCatAmount) * 100
                        )
                      );
                      return (
                        <div key={cat.name} className="space-y-1">
                          <div className="flex items-center justify-between text-xs gap-2">
                            <span className="font-bold text-slate-700 truncate">
                              {cat.name}
                            </span>
                            <span className="font-mono font-bold text-slate-900 tabular-nums shrink-0">
                              {formatNum(cat.amount)}
                            </span>
                          </div>
                          <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                            <div
                              className="bg-teal-600 h-full rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Row 3: Recent Procurement Records (Mobile Cards + Desktop Table) */}
          <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden shadow-2xs">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white">
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                  รายการเคลื่อนไหวล่าสุด (ปีงบประมาณ พ.ศ. {selectedFy})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  แสดงรายการล่าสุดตามลำดับเลขที่คำขอ (Unified Master Sequence)
                </p>
              </div>
            </div>

            {/* Mobile Card List (< md) */}
            <div className="md:hidden divide-y divide-slate-100">
              {summary.recentRecords.length === 0 ? (
                <EnterpriseEmptyState
                  title="ยังไม่มีรายการทะเบียนในเงื่อนไขที่เลือก"
                  description="ท่านสามารถเพิ่มรายการใหม่ได้ที่เมนูทะเบียนคุมจัดซื้อ (PO) จัดจ้าง (HO) หรือทะเบียนคุมอื่นๆ"
                />
              ) : (
                summary.recentRecords.map((rec) => {
                  const hasCons = Boolean(
                    rec.consideration?.considerationNumber
                  );
                  const hasRecv = Boolean(rec.receiving?.deliveryNoteNo);
                  return (
                    <div key={rec.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {rec.type === RecordType.PURCHASE ? (
                              <span className="px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200 text-[11px] font-bold">
                                จัดซื้อ (PO)
                              </span>
                            ) : rec.type === RecordType.HIRING ? (
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-bold">
                                จัดจ้าง (HO)
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold">
                                ทะเบียนอื่นๆ
                              </span>
                            )}
                            <span className="font-mono font-extrabold text-sm text-slate-900">
                              {rec.requestId}
                            </span>
                          </div>
                          <div className="text-xs text-slate-500 mt-1">
                            วันที่ขอ: {rec.requestDate} · เลขสั่งซื้อ/อ้างอิง:{' '}
                            <strong className="font-mono text-teal-700">
                              {rec.officialNumber || '-'}
                            </strong>
                          </div>
                        </div>

                        <WorkflowStatusIndicator
                          hasConsideration={hasCons}
                          hasReceiving={hasRecv}
                          isLocked={rec.isLocked}
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 truncate">
                            {rec.category}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {rec.company || '-'} · {rec.departmentName}
                          </div>
                        </div>
                        <div className="text-right font-mono shrink-0">
                          {rec.amount === null ? (
                            <span className="font-sans text-xs text-slate-500">
                              ไม่ระบุเงิน
                            </span>
                          ) : Number(rec.amount) === 0 ? (
                            <span className="text-xs font-bold text-slate-700">
                              0.00 ฿
                            </span>
                          ) : (
                            <span className="text-sm font-extrabold text-slate-900">
                              ฿{formatNum(rec.amount)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => onInspectHistory(rec)}
                          className="px-3 py-1.5 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <History size={14} />
                          <span>ดูประวัติ</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onNavigateToRegistry(
                              rec.type,
                              'ALL',
                              rec.fiscalYear
                            )
                          }
                          className="px-3.5 py-1.5 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-xl cursor-pointer shadow-2xs"
                        >
                          เปิดดูในทะเบียน &rarr;
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 text-xs font-bold">
                    <th className="py-3.5 px-4 whitespace-nowrap">ประเภท</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">
                      เลขที่คำขอ / วันที่
                    </th>
                    <th className="py-3.5 px-4 whitespace-nowrap">
                      เลขสั่งซื้อ/จ้าง/อ้างอิง
                    </th>
                    <th className="py-3.5 px-4">หมวดพัสดุ / คู่สัญญา</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">
                      รายงานขอซื้อ/จ้าง
                    </th>
                    <th className="py-3.5 px-4 whitespace-nowrap">
                      ตรวจรับพัสดุ
                    </th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">
                      จำนวนเงิน (บาท)
                    </th>
                    <th className="py-3.5 px-4 text-center whitespace-nowrap">
                      สถานะงาน
                    </th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">
                      จัดการ
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.recentRecords.length === 0 ? (
                    <tr>
                      <td colSpan={9}>
                        <EnterpriseEmptyState
                          title="ยังไม่มีรายการทะเบียนในเงื่อนไขที่เลือก"
                          description="ท่านสามารถเพิ่มรายการใหม่ได้ที่เมนูทะเบียนคุมจัดซื้อ (PO) จัดจ้าง (HO) หรือทะเบียนคุมอื่นๆ"
                        />
                      </td>
                    </tr>
                  ) : (
                    summary.recentRecords.map((rec) => {
                      const hasCons = Boolean(
                        rec.consideration?.considerationNumber
                      );
                      const hasRecv = Boolean(rec.receiving?.deliveryNoteNo);
                      return (
                        <tr
                          key={rec.id}
                          className="hover:bg-teal-50/30 transition-colors"
                        >
                          <td className="py-3 px-4 whitespace-nowrap font-bold text-slate-800 text-xs">
                            {rec.type === RecordType.PURCHASE ? (
                              <span className="px-2.5 py-1 rounded-full bg-teal-50 text-teal-700 border border-teal-200">
                                จัดซื้อ (PO)
                              </span>
                            ) : rec.type === RecordType.HIRING ? (
                              <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-800 border border-slate-200">
                                จัดจ้าง (HO)
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                                ทะเบียนอื่นๆ
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono whitespace-nowrap">
                            <div className="font-bold text-slate-900 text-sm">
                              {rec.requestId}
                            </div>
                            <div className="text-xs text-slate-400">
                              {rec.requestDate}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-teal-700 whitespace-nowrap">
                            {rec.officialNumber || (
                              <span className="text-slate-400 font-normal">
                                -
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            <div className="font-bold text-slate-900 truncate">
                              {rec.category}
                            </div>
                            <div className="text-xs text-slate-500 truncate">
                              <span>{rec.company || '-'}</span>
                              <span aria-hidden="true"> · </span>
                              <span>{rec.departmentName}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono whitespace-nowrap text-xs">
                            {rec.consideration?.considerationNumber ? (
                              <div className="px-2.5 py-1.5 rounded-lg bg-amber-50/70 border border-amber-200/80">
                                <div className="text-slate-900 font-bold">
                                  {rec.consideration.considerationNumber}
                                </div>
                                <div className="text-xs text-amber-700">
                                  {rec.consideration.considerationDate}
                                </div>
                              </div>
                            ) : (
                              <span className="text-amber-600 font-sans font-semibold">
                                รอรายงานขอ
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono whitespace-nowrap text-xs">
                            {rec.receiving?.deliveryNoteNo ? (
                              <div className="px-2.5 py-1.5 rounded-lg bg-teal-50/70 border border-teal-200/80">
                                <div className="text-slate-900 font-bold">
                                  {rec.receiving.deliveryNoteNo}
                                </div>
                                <div className="text-xs text-teal-700">
                                  {rec.receiving.receiveDate}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400 font-sans">
                                รอผลพิจารณา
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            {rec.amount === null ? (
                              <span className="font-sans text-xs text-slate-500">
                                ไม่ระบุจำนวนเงิน
                              </span>
                            ) : Number(rec.amount) === 0 ? (
                              <span className="text-xs text-slate-700 font-bold">
                                0.00
                              </span>
                            ) : (
                              <span className="font-extrabold text-slate-900">
                                {formatNum(rec.amount)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <WorkflowStatusIndicator
                              hasConsideration={hasCons}
                              hasReceiving={hasRecv}
                              isLocked={rec.isLocked}
                            />
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => onInspectHistory(rec)}
                                className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
                                title="ดูประวัติการแก้ไข"
                              >
                                <History size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigateToRegistry(
                                    rec.type,
                                    'ALL',
                                    rec.fiscalYear
                                  )
                                }
                                className="px-3 py-1.5 text-xs font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg cursor-pointer"
                              >
                                เปิดดู
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Note */}
          <div className="bg-white border border-slate-200/90 rounded-2xl px-5 py-3.5 flex items-start gap-2.5 text-xs text-slate-500">
            <Info className="w-4 h-4 text-teal-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-slate-800">หมายเหตุ:</span>{' '}
              ระบบแยกความหมายระหว่างรายการที่{' '}
              <strong className="text-slate-800">ไม่ระบุจำนวนเงิน (NULL)</strong>{' '}
              และรายการที่มีจำนวนเงิน{' '}
              <strong className="text-slate-800">0.00 บาท</strong>{' '}
              ออกจากกันอย่างชัดเจน
            </div>
          </div>
        </>
      )}
    </div>
  );
};
