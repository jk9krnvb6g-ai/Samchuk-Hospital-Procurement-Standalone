/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Menu 2: Executive Dashboard View (Matches Screenshots 2 & 3 — Modern Vibrant Healthcare Suite)
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Award,
  Box,
  Briefcase,
  Building2,
  Calendar,
  Clock,
  Layers,
  ListChecks,
  Printer,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import {
  Department,
  ExecutiveDashboardResponse,
  ProcurementRecord,
  RecordType,
} from '../types';
import {
  EnterpriseAlert,
  EnterpriseLoadingSkeleton,
} from './ui/EnterpriseUI';

export const ExecutiveDashboardView: React.FC = () => {
  const [fiscalYear, setFiscalYear] = useState<number>(2570);
  const [quarter, setQuarter] = useState<'ALL' | 'Q1' | 'Q2' | 'Q3' | 'Q4'>(
    'ALL'
  );
  const [data, setData] = useState<ExecutiveDashboardResponse | null>(null);
  const [records, setRecords] = useState<ProcurementRecord[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadExecutiveData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, recRes, deptRes] = await Promise.all([
        apiRequest<ExecutiveDashboardResponse>(
          `/dashboard/executive?fiscalYear=${fiscalYear}&quarter=${quarter}`
        ),
        apiRequest<
          | ProcurementRecord[]
          | { success: boolean; total: number; items: ProcurementRecord[] }
        >(`/procurements?fiscalYear=${fiscalYear}`),
        apiRequest<Department[]>('/departments'),
      ]);
      setData(res);
      const list = Array.isArray(recRes)
        ? recRes
        : Array.isArray(recRes?.items)
        ? recRes.items
        : [];
      setRecords(list);
      setDepartments(Array.isArray(deptRes) ? deptRes : []);
    } catch (err: any) {
      setError(err.message || 'ไม่สามารถโหลดข้อมูลสำหรับผู้บริหารได้');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExecutiveData();
  }, [fiscalYear, quarter]);

  const fmt = (val: string | number | null | undefined) => {
    if (val === null || val === undefined) return '0.00';
    return Number(val).toLocaleString('th-TH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const fmtCompact = (val: number) => {
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
    if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
    return val.toFixed(0);
  };

  // Filter records by quarter when selected
  const quarterFilteredRecords = useMemo(() => {
    if (quarter === 'ALL') return records;
    return records.filter((r) => {
      if (!r.requestDate) return false;
      const m = Number(r.requestDate.split('-')[1]);
      if (quarter === 'Q1') return [10, 11, 12].includes(m);
      if (quarter === 'Q2') return [1, 2, 3].includes(m);
      if (quarter === 'Q3') return [4, 5, 6].includes(m);
      if (quarter === 'Q4') return [7, 8, 9].includes(m);
      return true;
    });
  }, [records, quarter]);

  // Procurement Method Breakdown (พ.ร.บ. การจัดซื้อจัดจ้างฯ 2560)
  const procurementMethods = useMemo(() => {
    let tier1Count = 0;
    let tier1Amount = 0;
    let tier2Count = 0;
    let tier2Amount = 0;
    let tier3Count = 0;
    let tier3Amount = 0;

    quarterFilteredRecords.forEach((r) => {
      const amt = r.amount !== null ? Number(r.amount) : 0;
      if (amt <= 5000) {
        tier1Count += 1;
        tier1Amount += amt;
      } else if (amt <= 500000) {
        tier2Count += 1;
        tier2Amount += amt;
      } else {
        tier3Count += 1;
        tier3Amount += amt;
      }
    });

    const totalAmt = Math.max(1, tier1Amount + tier2Amount + tier3Amount);
    return [
      {
        badge: '1. วิธีจัดหา',
        badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
        barClass: 'bg-blue-500',
        title: 'เฉพาะเจาะจง (ไม่เกิน 5,000 บ.)',
        subtitle: 'ซื้อตรงตามใบเสร็จรับเงิน / รายการทั่วไป',
        count: tier1Count,
        amount: tier1Amount,
        pct: (tier1Amount / totalAmt) * 100,
      },
      {
        badge: '2. วิธีจัดหา',
        badgeClass: 'bg-teal-50 text-teal-700 border-teal-200',
        barClass: 'bg-teal-600',
        title: 'เฉพาะเจาะจง (5,001 - 500,000 บ.)',
        subtitle: 'ออกใบสั่งซื้อ/สั่งจ้าง (PO/HO)',
        count: tier2Count,
        amount: tier2Amount,
        pct: (tier2Amount / totalAmt) * 100,
      },
      {
        badge: '3. วิธีจัดหา',
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
        barClass: 'bg-amber-500',
        title: 'ประกวดราคา / e-Bidding (> 500,000 บ.)',
        subtitle: 'ประกวดราคาอิเล็กทรอนิกส์หรือคัดเลือก',
        count: tier3Count,
        amount: tier3Amount,
        pct: (tier3Amount / totalAmt) * 100,
      },
    ];
  }, [quarterFilteredRecords]);

  // Top 5 Vendors
  const topVendors = useMemo(() => {
    const map = new Map<string, { count: number; amount: number }>();
    quarterFilteredRecords.forEach((r) => {
      const vendor = (r.company || '').trim();
      if (!vendor || vendor === '-') return;
      const cur = map.get(vendor) || { count: 0, amount: 0 };
      cur.count += 1;
      cur.amount += r.amount !== null ? Number(r.amount) : 0;
      map.set(vendor, cur);
    });
    return Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);
  }, [quarterFilteredRecords]);

  // Department Issuance Status
  const departmentStatusRows = useMemo(() => {
    return departments.slice(0, 10).map((d, idx) => {
      const deptRecords = quarterFilteredRecords.filter(
        (r) => r.departmentId === d.id
      );
      const latest = deptRecords[0];
      return {
        rank: idx + 1,
        id: d.id,
        name: d.name,
        shortCode: d.requestPrefix || '-',
        issuedCount: deptRecords.length,
        latestNumber:
          latest?.officialNumber || latest?.requestId || '-',
      };
    });
  }, [departments, quarterFilteredRecords]);

  // SVG Smooth Area Chart Path for 12-Month Trend
  const areaChartGeometry = useMemo(() => {
    if (!data?.monthlySeries?.length) {
      return {
        linePath: '',
        areaPath: '',
        maxVal: 1000,
        points: [],
      };
    }
    const vals = data.monthlySeries.map(
      (m) => m.poAmount + m.hoAmount + m.otherAmount
    );
    const rawMax = Math.max(1000, ...vals);
    const maxVal = Math.ceil(rawMax / 4 / 1000) * 4000;
    const width = 660;
    const height = 200;
    const padX = 20;
    const usableW = width - padX * 2;

    const pts = vals.map((v, idx) => {
      const x = padX + (idx / Math.max(1, vals.length - 1)) * usableW;
      const y = height - (v / maxVal) * (height - 24) - 8;
      return {
        x,
        y,
        val: v,
        label: data.monthlySeries[idx].monthLabel,
      };
    });

    // Smooth cubic bezier curve
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx1 = p0.x + (p1.x - p0.x) * 0.45;
      const cx2 = p1.x - (p1.x - p0.x) * 0.45;
      d += ` C ${cx1} ${p0.y}, ${cx2} ${p1.y}, ${p1.x} ${p1.y}`;
    }

    const areaPath = `${d} L ${pts[pts.length - 1].x} ${height} L ${pts[0].x} ${height} Z`;
    return { linePath: d, areaPath, maxVal, points: pts };
  }, [data]);

  const totalGrandBudget = useMemo(() => {
    if (!data) return 0;
    const sumAll = quarterFilteredRecords.reduce(
      (acc, r) => acc + (r.amount !== null ? Number(r.amount) : 0),
      0
    );
    return (
      sumAll ||
      Number(data.kpis.poAmount || 0) + Number(data.kpis.hoAmount || 0)
    );
  }, [data, quarterFilteredRecords]);

  return (
    <div className="space-y-6 pb-10 print-container">
      {/* Top Executive Header Card (Matches Screenshot 2) */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4 shadow-2xs no-print">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-xs font-bold text-teal-700">
              <Building2 className="w-3.5 h-3.5" />
              <span>รพ.สามชุก สุพรรณบุรี</span>
            </span>
            <span className="text-xs font-semibold text-slate-400">
              Executive Intelligence Suite
            </span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            Executive Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            ระบบสารสนเทศติดตามการบริหารงบประมาณและการจัดซื้อจัดจ้างสำหรับผู้บริหารระดับสูง
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {/* Fiscal Year Pill */}
          <div className="flex items-center h-10 bg-slate-50 border border-slate-200 rounded-full px-3.5 flex-1 sm:flex-initial">
            <Calendar size={14} className="text-teal-600 mr-2 shrink-0" />
            <span className="text-xs font-semibold text-slate-500 mr-1.5 whitespace-nowrap">
              ปีงบประมาณ
            </span>
            <select
              value={fiscalYear}
              onChange={(e) => setFiscalYear(Number(e.target.value))}
              className="bg-transparent font-extrabold text-slate-900 text-xs focus:outline-none cursor-pointer"
            >
              <option value={2570}>พ.ศ. 2570</option>
              <option value={2569}>พ.ศ. 2569</option>
              <option value={2568}>พ.ศ. 2568</option>
            </select>
          </div>

          {/* Segmented Quarter Pills */}
          <div className="flex bg-slate-100 p-1 rounded-full border border-slate-200 overflow-x-auto max-w-full">
            {(
              [
                { id: 'ALL', label: 'ทั้งปี' },
                { id: 'Q1', label: 'Q1' },
                { id: 'Q2', label: 'Q2' },
                { id: 'Q3', label: 'Q3' },
                { id: 'Q4', label: 'Q4' },
              ] as const
            ).map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => setQuarter(q.id)}
                className={`px-3 py-1 rounded-full text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  quarter === q.id
                    ? 'bg-white text-teal-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            className="h-10 flex items-center gap-2 bg-[#0F172A] hover:bg-slate-800 text-white px-4 rounded-full text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <Printer size={14} />
            <span>พิมพ์สรุป</span>
          </button>

          <button
            type="button"
            onClick={loadExecutiveData}
            className="h-10 w-10 flex items-center justify-center text-slate-500 hover:text-teal-700 border border-slate-200 rounded-full bg-white hover:bg-slate-50 cursor-pointer shrink-0"
            title="รีเฟรชข้อมูล"
          >
            <RefreshCw
              className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
            />
          </button>
        </div>
      </div>

      {/* Print Header */}
      <div className="hidden print-only mb-4 pb-3 border-b border-slate-800">
        <h1 className="text-lg font-bold text-center">
          รายงานสรุปผลการดำเนินงานทะเบียนคุมพัสดุระดับผู้บริหาร โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี
        </h1>
        <p className="text-xs text-center mt-1">
          ประจำปีงบประมาณ พ.ศ. {fiscalYear} (
          {quarter === 'ALL' ? 'รวมทั้ง 4 ไตรมาส' : quarter}) · พิมพ์เมื่อ{' '}
          {new Date().toLocaleString('th-TH')}
        </p>
      </div>

      {error && (
        <EnterpriseAlert
          type="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}

      {loading && !data ? <EnterpriseLoadingSkeleton rows={6} /> : null}

      {data && (
        <>
          {/* Row 1: 4 Executive Hero Cards (Matches Screenshot 2) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-5">
            {/* Card 1: Dark Navy Total Budget */}
            <div className="bg-gradient-to-br from-[#0F172A] via-[#131F36] to-[#1E293B] text-white rounded-2xl p-5 sm:p-6 relative overflow-hidden flex flex-col justify-between shadow-md">
              <Wallet className="w-24 h-24 text-white/5 absolute -right-2 top-3 pointer-events-none" />
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-teal-400 flex items-center gap-1.5">
                    <TrendingUp size={14} />
                    <span>งบประมาณรวม</span>
                  </span>
                  <span className="px-2.5 py-0.5 rounded-md bg-white/10 text-xs font-bold text-slate-200">
                    {quarter === 'ALL' ? 'ทั้งปี' : quarter}
                  </span>
                </div>
                <div className="mt-2.5 flex items-baseline gap-1.5">
                  <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums">
                    {fmtCompact(totalGrandBudget)}
                  </span>
                  <span className="text-xs text-slate-300 font-semibold">
                    บาท
                  </span>
                </div>
                <p className="text-xs text-slate-400 font-mono mt-1">
                  ยอดเต็ม: {fmt(totalGrandBudget)} บาท
                </p>
                <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                  งบจัดสรร:{' '}
                  {data.allocatedBudget !== null &&
                  data.allocatedBudget !== undefined
                    ? `${fmt(data.allocatedBudget)} บาท`
                    : 'ไม่มีข้อมูล'}
                </p>
              </div>

              <div className="mt-5 pt-3 border-t border-white/10 flex items-center justify-between text-xs font-mono">
                <span>
                  PO จัดซื้อ:{' '}
                  <strong className="text-teal-400">
                    {fmtCompact(Number(data.kpis.poAmount || 0))}
                  </strong>
                </span>
                <span>
                  HO จัดจ้าง:{' '}
                  <strong className="text-amber-400">
                    {fmtCompact(Number(data.kpis.hoAmount || 0))}
                  </strong>
                </span>
              </div>
            </div>

            {/* Card 2: Received / Completed */}
            {(() => {
              const recvAmt = Number(data.kpis.totalReceivedAmount || 0);
              const totalCount = Math.max(1, quarterFilteredRecords.length);
              const completedCount = quarterFilteredRecords.filter((r) =>
                Boolean(r.receiving?.deliveryNoteNo)
              ).length;
              const execRate = (completedCount / totalCount) * 100;
              return (
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 flex flex-col justify-between shadow-2xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold text-teal-700">
                        ตรวจรับแล้ว (RECEIVED)
                      </span>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-mono tabular-nums">
                          {fmtCompact(recvAmt)}
                        </span>
                        <span className="text-xs text-slate-400 font-semibold">
                          บาท
                        </span>
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 text-teal-600 flex items-center justify-center shrink-0">
                      <Award size={20} />
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-slate-500">
                        อัตราสำเร็จ (Execution Rate)
                      </span>
                      <span className="text-teal-700 font-mono">
                        {execRate.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-teal-600 h-full rounded-full"
                        style={{ width: `${Math.min(100, execRate)}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-xs text-slate-500 pt-1">
                      <span>ตรวจรับเสร็จสิ้น:</span>
                      <strong className="text-slate-900 font-mono">
                        {completedCount} / {quarterFilteredRecords.length} รายการ
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Card 3: Committed / Pending Receiving */}
            {(() => {
              const pendingRecords = quarterFilteredRecords.filter(
                (r) => !r.receiving?.deliveryNoteNo
              );
              const pendingAmt = pendingRecords.reduce(
                (acc, r) => acc + (r.amount !== null ? Number(r.amount) : 0),
                0
              );
              const pendingPct =
                totalGrandBudget > 0
                  ? (pendingAmt / totalGrandBudget) * 100
                  : 0;
              return (
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 flex flex-col justify-between shadow-2xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold text-amber-700">
                        ภาระผูกพัน / รอตรวจรับ
                      </span>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-2xl sm:text-3xl font-extrabold text-amber-600 font-mono tabular-nums">
                          {fmtCompact(pendingAmt)}
                        </span>
                        <span className="text-xs text-slate-400 font-semibold">
                          บาท
                        </span>
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                      <Clock size={20} />
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-slate-500">สัดส่วนคงค้าง</span>
                      <span className="text-amber-600 font-mono">
                        {pendingPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-amber-500 h-full rounded-full"
                        style={{ width: `${Math.min(100, pendingPct)}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-xs text-slate-500 pt-1">
                      <span>รายการค้างตรวจรับ:</span>
                      <strong className="text-amber-700 font-mono">
                        {pendingRecords.length} รายการ
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Card 4: High Value Contracts >= 500,000 */}
            {(() => {
              const hvAmt = Number(data.kpis.highValueAmount || 0);
              const hvShare =
                totalGrandBudget > 0 ? (hvAmt / totalGrandBudget) * 100 : 0;
              return (
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 flex flex-col justify-between shadow-2xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold text-rose-700">
                        สัญญา ≥ 500,000 บ.
                      </span>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-mono tabular-nums">
                          {data.kpis.highValueCount}
                        </span>
                        <span className="text-xs text-slate-400 font-semibold">
                          โครงการ
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 font-mono font-bold mt-1">
                        มูลค่ารวม: {fmt(hvAmt)} บาท
                      </p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                      <Box size={20} />
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-slate-500">สัดส่วนในงบรวม:</span>
                    <span className="px-2.5 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-rose-700 font-mono font-bold">
                      {hvShare.toFixed(1)}%
                    </span>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Row 2: Quarterly Performance Matrix (Matches Screenshot 2) */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-6 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 sm:mb-5">
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Layers size={18} className="text-teal-600 shrink-0" />
                  <span>
                    ผลงานการใช้จ่ายงบประมาณแยก 4 ไตรมาส (Quarterly Performance
                    Matrix)
                  </span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  ข้อมูลสำหรับรายงานต่อ สสจ. / เขตสุขภาพ / กรมสนับสนุนบริการสุขภาพ
                </p>
              </div>
              <span className="px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-xs font-bold text-teal-700">
                ปีงบประมาณ พ.ศ. {fiscalYear}
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {data.quarterlyMatrix.map((q, idx) => {
                const isSelected = quarter === q.quarter;
                const qAmt = Number(q.totalAmount || 0);
                const shareOfYear =
                  totalGrandBudget > 0 ? (qAmt / totalGrandBudget) * 100 : 0;
                const completionRate =
                  q.count > 0 ? (q.completedCount / q.count) * 100 : 0;
                return (
                  <button
                    key={q.quarter}
                    type="button"
                    onClick={() =>
                      setQuarter(isSelected ? 'ALL' : (q.quarter as any))
                    }
                    className={`text-left p-3.5 sm:p-5 rounded-2xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-teal-50/50 border-teal-400 shadow-xs'
                        : 'bg-slate-50/40 border-slate-200/90 hover:border-teal-300 hover:bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap justify-between items-start gap-1 mb-2.5 sm:mb-3">
                      <div>
                        <div className="text-xs sm:text-sm font-extrabold text-slate-900">
                          ไตรมาส {idx + 1}
                        </div>
                        <div className="text-[11px] sm:text-xs text-slate-400">
                          {q.months}
                        </div>
                      </div>
                      <span className="px-1.5 sm:px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] sm:text-xs font-mono font-bold text-slate-700">
                        {shareOfYear.toFixed(1)}%
                      </span>
                    </div>

                    <div className="mt-1 sm:mt-2">
                      <span className="text-[11px] sm:text-xs text-slate-500 block">
                        มูลค่าที่ขอซื้อ/จ้าง
                      </span>
                      <div className="mt-0.5 flex items-baseline gap-1">
                        <span className="text-lg sm:text-xl font-extrabold text-slate-900 font-mono tabular-nums">
                          {qAmt > 0 ? fmtCompact(qAmt) : '0'}
                        </span>
                        <span className="text-[11px] sm:text-xs text-slate-400">
                          บาท
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 sm:mt-4 pt-2.5 sm:pt-3 border-t border-slate-200/70 flex flex-wrap justify-between items-center gap-1 text-[11px] sm:text-xs">
                      <span className="text-slate-600 font-medium">
                        {q.count} โครงการ
                      </span>
                      <span className="px-1.5 sm:px-2 py-0.5 rounded-md bg-teal-50 text-teal-700 font-bold">
                        เสร็จ {completionRate.toFixed(0)}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 3: Distribution by Procurement Method (Matches Screenshot 2) */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-6 shadow-2xs">
            <div className="mb-4 sm:mb-5">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
                <ShieldCheck size={18} className="text-teal-600 shrink-0" />
                <span>
                  การกระจายตัวตามวิธีจัดซื้อจัดจ้าง (พ.ร.บ. การจัดซื้อจัดจ้างฯ 2560)
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                ตรวจสอบเกณฑ์ช่วงวงเงินเพื่อป้องกันความเสี่ยงการแบ่งซื้อแบ่งจ้าง
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5 sm:gap-4">
              {procurementMethods.map((m, idx) => (
                <div
                  key={idx}
                  className="p-4 sm:p-5 rounded-2xl border border-slate-200/90 bg-slate-50/40 flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <span
                        className={`px-2.5 py-0.5 rounded-md border text-xs font-bold ${m.badgeClass}`}
                      >
                        {m.badge}
                      </span>
                      <span className="font-mono text-xs font-extrabold text-slate-700">
                        {m.pct.toFixed(1)}%
                      </span>
                    </div>
                    <h4 className="text-sm font-extrabold text-slate-900">
                      {m.title}
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {m.subtitle}
                    </p>
                  </div>

                  <div className="mt-4 space-y-2.5">
                    <div className="w-full bg-slate-200/70 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${m.barClass}`}
                        style={{ width: `${Math.max(4, m.pct)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-500 font-medium">
                        {m.count} รายการ
                      </span>
                      <span className="font-mono font-extrabold text-slate-900 tabular-nums">
                        {fmt(m.amount)} บาท
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Row 4: 12-Month Smooth Area Chart + Top 5 Categories (Matches Screenshot 3) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left 8 Cols: Smooth SVG Area Trend Chart */}
            <div className="lg:col-span-8 bg-white rounded-2xl p-4 sm:p-6 border border-slate-200/90 shadow-2xs flex flex-col justify-between overflow-hidden">
              <div className="mb-4">
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <TrendingUp size={18} className="text-teal-600 shrink-0" />
                  <span>แนวโน้มการใช้จ่ายงบประมาณรายเดือน (12 เดือน)</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  รอบปีงบประมาณ พ.ศ. {fiscalYear} (เริ่ม ต.ค. - ก.ย.) · หน่วย: บาท
                </p>
              </div>

              <div className="overflow-x-auto pb-1">
                <div className="relative pt-4 min-w-[460px]">
                  <svg
                    viewBox="0 0 660 220"
                    className="w-full h-52 sm:h-56 overflow-visible"
                  >
                    <defs>
                      <linearGradient
                        id="execTealAreaGrad"
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop
                          offset="0%"
                          stopColor="#0D9488"
                          stopOpacity="0.32"
                        />
                        <stop
                          offset="100%"
                          stopColor="#0D9488"
                          stopOpacity="0.0"
                        />
                      </linearGradient>
                    </defs>

                    {/* Horizontal Dashed Reference Lines */}
                    {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                      const y = 200 - ratio * 176 - 8;
                      return (
                        <line
                          key={idx}
                          x1="20"
                          y1={y}
                          x2="640"
                          y2={y}
                          stroke="#F1F5F9"
                          strokeDasharray="4 4"
                        />
                      );
                    })}

                    {areaChartGeometry.areaPath && (
                      <path
                        d={areaChartGeometry.areaPath}
                        fill="url(#execTealAreaGrad)"
                      />
                    )}
                    {areaChartGeometry.linePath && (
                      <path
                        d={areaChartGeometry.linePath}
                        fill="none"
                        stroke="#0D9488"
                        strokeWidth="3"
                        strokeLinecap="round"
                      />
                    )}

                    {/* Data points & X-axis labels */}
                    {areaChartGeometry.points.map((pt, i) => (
                      <g key={i}>
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={pt.val > 0 ? 4 : 2.5}
                          fill={pt.val > 0 ? '#0D9488' : '#CBD5E1'}
                        />
                        <text
                          x={pt.x}
                          y={216}
                          textAnchor="middle"
                          className="fill-slate-400 text-[11px] font-semibold"
                        >
                          {pt.label}
                        </text>
                      </g>
                    ))}
                  </svg>
                </div>
              </div>
            </div>

            {/* Right 4 Cols: Top 5 Categories */}
            <div className="lg:col-span-4 bg-white rounded-2xl p-6 border border-slate-200/90 shadow-2xs">
              <div className="mb-4">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Award size={18} className="text-teal-600" />
                  <span>5 หมวดพัสดุที่ใช้จ่ายสูงสุด</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  สัดส่วนในงวดเวลาที่เลือก
                </p>
              </div>

              <div className="space-y-4">
                {data.topCategories.slice(0, 5).map((cat, idx) => {
                  const pct = Math.min(
                    100,
                    (Number(cat.totalAmount) / Math.max(1, totalGrandBudget)) *
                      100
                  );
                  const barColors = [
                    'bg-teal-600',
                    'bg-blue-600',
                    'bg-indigo-600',
                    'bg-amber-500',
                    'bg-rose-500',
                  ];
                  return (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex justify-between text-xs gap-2">
                        <span className="font-bold text-slate-800 truncate">
                          {idx + 1}. {cat.category}
                        </span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums shrink-0">
                          {fmtCompact(Number(cat.totalAmount))}{' '}
                          <span className="text-slate-400 font-normal">
                            ({pct.toFixed(1)}%)
                          </span>
                        </span>
                      </div>
                      <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            barColors[idx % barColors.length]
                          }`}
                          style={{ width: `${Math.max(pct, 4)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Row 5: Budget by WorkGroup + Top 5 Vendors (Matches Screenshot 3) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Budget by WorkGroup */}
            <div className="bg-white rounded-2xl p-6 border border-slate-200/90 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Briefcase size={18} className="text-teal-600" />
                  <span>งบประมาณแยกตามกลุ่มงาน</span>
                </h3>
                <div className="flex items-center gap-3 text-xs font-bold">
                  <span className="inline-flex items-center gap-1.5 text-blue-600">
                    <span className="w-2 h-2 rounded-full bg-blue-600" />
                    PO ซื้อ
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-purple-600">
                    <span className="w-2 h-2 rounded-full bg-purple-600" />
                    HO จ้าง
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-amber-600">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    อื่นๆ
                  </span>
                </div>
              </div>

              <div className="space-y-4">
                {data.byWorkGroup.map((wg, idx) => {
                  const wgRecs = quarterFilteredRecords.filter(
                    (r) => r.workGroupId === wg.workGroupId
                  );
                  const poA = wgRecs
                    .filter((r) => r.type === RecordType.PURCHASE)
                    .reduce((s, r) => s + Number(r.amount || 0), 0);
                  const hoA = wgRecs
                    .filter((r) => r.type === RecordType.HIRING)
                    .reduce((s, r) => s + Number(r.amount || 0), 0);
                  const otA = wgRecs
                    .filter((r) => r.type === RecordType.OTHER)
                    .reduce((s, r) => s + Number(r.amount || 0), 0);
                  const tot = Math.max(1, poA + hoA + otA);

                  return (
                    <div key={wg.workGroupId} className="space-y-1.5">
                      <div className="flex justify-between items-center text-xs">
                        <span className="font-bold text-slate-800 flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-teal-50 text-teal-700 font-mono text-xs flex items-center justify-center">
                            {idx + 1}
                          </span>
                          <span>
                            {wg.workGroupName} ({wg.prefix})
                          </span>
                        </span>
                        <span className="font-mono font-extrabold text-slate-900 tabular-nums">
                          {fmt(wg.totalAmount)} บาท
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
                        {poA > 0 && (
                          <div
                            style={{ width: `${(poA / tot) * 100}%` }}
                            className="bg-blue-600 h-full"
                          />
                        )}
                        {hoA > 0 && (
                          <div
                            style={{ width: `${(hoA / tot) * 100}%` }}
                            className="bg-purple-600 h-full"
                          />
                        )}
                        {otA > 0 && (
                          <div
                            style={{ width: `${(otA / tot) * 100}%` }}
                            className="bg-amber-500 h-full"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Top 5 Vendors */}
            <div className="bg-white rounded-2xl p-6 border border-slate-200/90 shadow-2xs">
              <div className="mb-4">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Building2 size={18} className="text-teal-600" />
                  <span>5 บริษัทคู่สัญญาที่สั่งซื้อสูงสุด (Top Vendors)</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  วิเคราะห์ความคุ้มค่าและการกระจายการจัดซื้อ
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 font-bold">
                      <th className="py-2.5 pr-3">ชื่อบริษัท/ร้านค้า</th>
                      <th className="py-2.5 px-3 text-center">จำนวนสัญญา</th>
                      <th className="py-2.5 pl-3 text-right">ยอดรวม (บาท)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {topVendors.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="py-8 text-center text-slate-400"
                        >
                          ยังไม่มีข้อมูลบริษัทคู่สัญญา
                        </td>
                      </tr>
                    ) : (
                      topVendors.map((v, idx) => (
                        <tr key={v.name} className="hover:bg-slate-50">
                          <td className="py-3 pr-3 font-bold text-slate-800 flex items-center gap-2">
                            <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-600 font-mono text-xs flex items-center justify-center shrink-0">
                              {idx + 1}
                            </span>
                            <span className="truncate max-w-[220px]">
                              {v.name}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-center font-mono text-slate-600">
                            {v.count} สัญญา
                          </td>
                          <td className="py-3 pl-3 text-right font-mono font-extrabold text-slate-900 tabular-nums">
                            {fmt(v.amount)} บาท
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Row 6: Department Issuance Status + High Value Items (Matches Screenshot 3) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Department Issuance Status */}
            <div className="bg-white rounded-2xl p-6 border border-slate-200/90 shadow-2xs">
              <div className="mb-4">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <ListChecks size={18} className="text-teal-600" />
                  <span>สถานะการออกเลขรายฝ่าย/งาน</span>
                </h3>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 font-bold">
                      <th className="py-2.5 pr-3">หน่วยงาน</th>
                      <th className="py-2.5 px-3 text-center">คำนำหน้า</th>
                      <th className="py-2.5 px-3 text-center">ออกแล้ว</th>
                      <th className="py-2.5 pl-3 text-right">เลขที่ล่าสุด</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {departmentStatusRows.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-bold text-slate-800">
                          {d.rank}. {d.name}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono text-slate-500">
                          {d.shortCode}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full font-mono font-bold ${
                              d.issuedCount > 0
                                ? 'bg-teal-50 text-teal-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {d.issuedCount}
                          </span>
                        </td>
                        <td className="py-2.5 pl-3 text-right font-mono font-bold text-slate-700">
                          {d.latestNumber}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* High Value Items */}
            <div className="bg-white rounded-2xl p-6 border border-slate-200/90 shadow-2xs">
              <div className="mb-4">
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <AlertCircle size={18} className="text-rose-600" />
                  <span>รายการจัดซื้อ/จ้างวงเงินสูงสุด</span>
                </h3>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 font-bold">
                      <th className="py-2.5 pr-3">วันที่</th>
                      <th className="py-2.5 px-3">รายการ / คู่สัญญา</th>
                      <th className="py-2.5 pl-3 text-right">วงเงิน (บาท)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {quarterFilteredRecords
                      .filter((r) => r.amount !== null && Number(r.amount) > 0)
                      .sort((a, b) => Number(b.amount) - Number(a.amount))
                      .slice(0, 6)
                      .map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="py-2.5 pr-3 font-mono text-slate-500 whitespace-nowrap">
                            {item.requestDate}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-bold text-slate-900 truncate max-w-[220px]">
                              {item.company && item.company !== '-'
                                ? item.company
                                : item.category}
                            </div>
                            <div className="text-xs text-slate-400 font-mono truncate max-w-[220px]">
                              {item.requestId}
                            </div>
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                            {fmt(item.amount)} บาท
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
