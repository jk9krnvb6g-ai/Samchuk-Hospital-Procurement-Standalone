/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Modern Healthcare Enterprise UI Primitives
 */

import React from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Inbox,
  Lock,
  X,
} from 'lucide-react';

/**
 * Standard Enterprise Page Header
 */
export const EnterprisePageHeader: React.FC<{
  title: string;
  subtitle: string;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, subtitle, icon: Icon, badge, actions }) => {
  return (
    <div className="bg-white border border-slate-200/90 rounded-2xl px-6 py-4.5 flex flex-wrap items-center justify-between gap-4 shadow-2xs no-print">
      <div className="flex items-start sm:items-center gap-3.5 flex-1 min-w-[260px] sm:min-w-[340px]">
        {Icon && (
          <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200/80 text-teal-600 flex items-center justify-center shrink-0">
            <Icon size={22} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight leading-snug">
              {title}
            </h2>
            {badge}
          </div>
          <p className="text-sm text-slate-500 mt-0.5 leading-relaxed">
            {subtitle}
          </p>
        </div>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2.5">
          {actions}
        </div>
      )}
    </div>
  );
};

/**
 * 3-Step Visual Progress Dots + Status Pill (Matches Screenshots 4, 5, 6)
 */
export const WorkflowStatusIndicator: React.FC<{
  hasConsideration: boolean;
  hasReceiving: boolean;
  isLocked?: boolean;
}> = ({ hasConsideration, hasReceiving, isLocked }) => {
  if (hasReceiving) {
    return (
      <div className="inline-flex flex-col items-center gap-1">
        <div className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-teal-500" />
          <span className="w-2.5 h-2.5 rounded-full bg-teal-500" />
          <span className="w-2.5 h-2.5 rounded-full bg-teal-500" />
        </div>
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-xs font-bold text-teal-700 whitespace-nowrap">
          <span>ครบ 3 ขั้น</span>
          {isLocked && (
            <span title="ล็อกข้อมูลแล้ว">
              <Lock className="w-3 h-3 text-teal-600" />
            </span>
          )}
        </span>
      </div>
    );
  }
  if (hasConsideration) {
    return (
      <div className="inline-flex flex-col items-center gap-1">
        <div className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-teal-500" />
          <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
          <span className="w-2.5 h-2.5 rounded-full bg-slate-200" />
        </div>
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-cyan-50 border border-cyan-200 text-xs font-bold text-cyan-700 whitespace-nowrap">
          <span>รอผลพิจารณา</span>
          {isLocked && (
            <span title="ล็อกข้อมูลแล้ว">
              <Lock className="w-3 h-3 text-cyan-600" />
            </span>
          )}
        </span>
      </div>
    );
  }
  return (
    <div className="inline-flex flex-col items-center gap-1">
      <div className="flex items-center gap-1.5">
        <span className="w-2.5 h-2.5 rounded-full bg-teal-500" />
        <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
        <span className="w-2.5 h-2.5 rounded-full bg-slate-200" />
      </div>
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-xs font-bold text-amber-700 whitespace-nowrap">
        <span>รอรายงานขอ</span>
        {isLocked && (
          <span title="ล็อกข้อมูลแล้ว">
            <Lock className="w-3 h-3 text-amber-600" />
          </span>
        )}
      </span>
    </div>
  );
};

/**
 * Sortable Table Column Header
 */
export const SortableHeaderCell: React.FC<{
  label: string;
  field: string;
  currentSortField: string;
  currentSortDir: 'asc' | 'desc';
  onSort: (field: string) => void;
  align?: 'left' | 'right' | 'center';
  className?: string;
}> = ({
  label,
  field,
  currentSortField,
  currentSortDir,
  onSort,
  align = 'left',
  className = '',
}) => {
  const isActive = currentSortField === field;
  const justifyClass =
    align === 'right'
      ? 'justify-end text-right'
      : align === 'center'
      ? 'justify-center text-center'
      : 'justify-start text-left';

  return (
    <th
      scope="col"
      className={`py-3.5 px-3.5 text-xs font-bold text-slate-600 select-none whitespace-nowrap ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`w-full inline-flex items-center gap-1.5 hover:text-teal-700 transition-colors cursor-pointer ${justifyClass}`}
      >
        <span>{label}</span>
        {isActive ? (
          currentSortDir === 'asc' ? (
            <ArrowUp className="w-3.5 h-3.5 text-teal-600 shrink-0" />
          ) : (
            <ArrowDown className="w-3.5 h-3.5 text-teal-600 shrink-0" />
          )
        ) : (
          <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 opacity-70 shrink-0" />
        )}
      </button>
    </th>
  );
};

/**
 * Enterprise Alert Banner
 */
export const EnterpriseAlert: React.FC<{
  type: 'error' | 'success' | 'info';
  message: string;
  onDismiss?: () => void;
}> = ({ type, message, onDismiss }) => {
  const styles =
    type === 'error'
      ? 'bg-rose-50 border-rose-200 text-rose-800'
      : type === 'success'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
      : 'bg-teal-50 border-teal-200 text-teal-900';

  return (
    <div
      role="alert"
      className={`px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between gap-3 no-print ${styles}`}
    >
      <div className="flex items-center gap-2.5">
        <AlertCircle className="w-4 h-4 shrink-0" />
        <span>{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="text-xs font-semibold underline cursor-pointer shrink-0"
        >
          ปิด
        </button>
      )}
    </div>
  );
};

/**
 * Shared EmptyState Component
 */
export const EnterpriseEmptyState: React.FC<{
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, actionLabel, onAction }) => (
  <div className="py-12 px-4 text-center flex flex-col items-center justify-center">
    <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-slate-200 text-slate-500 flex items-center justify-center mb-3">
      <Inbox className="w-6 h-6" />
    </div>
    <p className="text-base font-bold text-slate-900">{title}</p>
    {description && (
      <p className="text-sm text-slate-500 mt-1 max-w-md">{description}</p>
    )}
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-4 px-4 py-2 text-sm font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-xl transition-colors cursor-pointer"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

/**
 * Shared LoadingSkeleton Component
 */
export const EnterpriseLoadingSkeleton: React.FC<{ rows?: number }> = ({
  rows = 5,
}) => (
  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 animate-pulse">
    {Array.from({ length: rows }).map((_, idx) => (
      <div
        key={idx}
        className="h-11 bg-slate-100 border border-slate-200/60 rounded-xl"
      />
    ))}
  </div>
);

/**
 * Shared ConfirmationDialog Component
 */
export const EnterpriseConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel = 'ยืนยัน',
  cancelLabel = 'ยกเลิก',
  variant = 'primary',
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-lg font-bold text-slate-900">{title}</h3>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
            aria-label="ปิดหน้าต่างยืนยัน"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-sm text-slate-600 leading-relaxed">{description}</p>
        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-10 px-4 text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`h-10 px-5 text-sm font-semibold text-white rounded-xl cursor-pointer transition-colors ${
              variant === 'danger'
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-teal-600 hover:bg-teal-700'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
