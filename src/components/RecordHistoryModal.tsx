/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Record Audit History Modal (Field-Level Old -> New Diff)
 */

import React, { useEffect, useState } from 'react';
import { Clock, History, X } from 'lucide-react';
import { apiRequest } from '../services/api';
import { AuditLog, ProcurementRecord } from '../types';

interface Props {
  record: ProcurementRecord;
  onClose: () => void;
}

export const RecordHistoryModal: React.FC<Props> = ({ record, onClose }) => {
  const [history, setHistory] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    apiRequest<{ success: boolean; history: AuditLog[] }>(
      `/procurements/${record.id}/history`
    )
      .then((res) => {
        setHistory(res.history || []);
      })
      .catch(() => {
        setHistory([]);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [record.id]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-t-3xl sm:rounded-2xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-xl overflow-hidden">
        <div className="px-5 sm:px-6 py-4 bg-[#0F172A] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <History className="w-5 h-5 text-teal-400 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold truncate">
                ประวัติการแก้ไขและตรวจสอบรายการ (Audit Trail)
              </h3>
              <p className="text-xs text-slate-300 font-mono mt-0.5 truncate">
                เลขที่คำขอ: {record.requestId}
                {record.officialNumber
                  ? ` · เลขที่สั่งซื้อ/จ้าง/อ้างอิง: ${record.officialNumber}`
                  : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl cursor-pointer shrink-0"
            aria-label="ปิดหน้าต่างประวัติ"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto space-y-3.5 flex-1">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              กำลังโหลดประวัติรายการ...
            </div>
          ) : history.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              ยังไม่มีประวัติการเปลี่ยนแปลงเพิ่มเติมสำหรับรายการนี้
            </div>
          ) : (
            history.map((log) => (
              <div
                key={log.id}
                className="p-3.5 sm:p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900">
                      {log.userName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-teal-700 font-bold">
                      {log.action}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 font-mono">
                    <Clock className="w-3.5 h-3.5" />
                    <span>
                      {new Date(log.timestamp).toLocaleString('th-TH', {
                        dateStyle: 'medium',
                        timeStyle: 'medium',
                      })}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-800 leading-relaxed">
                  {log.details}
                </p>

                {log.changes && log.changes.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-slate-200 space-y-1.5">
                    <p className="text-xs font-bold text-slate-600">
                      รายละเอียดฟิลด์ที่เปลี่ยนแปลง:
                    </p>
                    {log.changes.map((chg, idx) => (
                      <div
                        key={idx}
                        className="text-xs grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2 bg-white p-2.5 rounded-xl border border-slate-200"
                      >
                        <span className="font-bold text-slate-700">
                          {chg.label}
                        </span>
                        <span className="text-rose-700 font-mono truncate">
                          เดิม: {String(chg.oldValue ?? '-')}
                        </span>
                        <span className="text-emerald-700 font-mono font-bold truncate">
                          ใหม่: {String(chg.newValue ?? '-')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto h-10 px-5 text-xs font-bold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-100 cursor-pointer"
          >
            ปิดหน้าต่าง
          </button>
        </div>
      </div>
    </div>
  );
};
