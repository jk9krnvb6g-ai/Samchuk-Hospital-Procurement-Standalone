/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [ADMIN SYSTEM MANAGEMENT UI] หน้าจอจัดการระบบและอัปเดตระบบสำหรับผู้ดูแลระบบ (ADMIN)
 * มาตรฐาน SAM-DEV V1.2 — Built-in System Update & Background Service
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FileText,
  GitCommit,
  History,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Terminal,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../services/api';

type UpdateStage =
  | 'IDLE'
  | 'CHECKING_VERSION'
  | 'DOWNLOADING'
  | 'INSTALLING_DEPS'
  | 'BUILDING'
  | 'BACKING_UP'
  | 'RESTARTING_SERVICE'
  | 'VERIFYING_HEALTH'
  | 'COMPLETED'
  | 'FAILED'
  | 'ROLLED_BACK';

interface ApprovedReleaseEntry {
  releaseId: string;
  version: string;
  commitSha: string;
  checksumSha256: string;
  approvedAt: string;
  approvedBy: string;
  releaseNotes: string;
  isRollbackTarget?: boolean;
}

interface SystemUpdateJobStatus {
  requestId: string | null;
  operation: 'UPDATE' | 'ROLLBACK' | null;
  releaseId: string | null;
  targetVersion: string | null;
  targetCommit: string | null;
  previousVersion: string | null;
  previousCommit: string | null;
  stage: UpdateStage;
  stageLabel: string;
  startedAt: string | null;
  updatedAt: string;
  completedAt: string | null;
  healthVerified: boolean;
  rollbackPerformed: boolean;
  errorMessage: string | null;
  requestedBy: string | null;
}

interface SystemUpdateHistoryItem {
  requestId: string;
  operation: 'UPDATE' | 'ROLLBACK';
  releaseId: string;
  fromVersion: string;
  fromCommit: string;
  toVersion: string;
  toCommit: string;
  status: 'COMPLETED' | 'FAILED' | 'ROLLED_BACK';
  stageLabel: string;
  healthVerified: boolean;
  rollbackPerformed: boolean;
  requestedBy: string;
  startedAt: string;
  completedAt: string;
  details: string;
}

interface SystemStatusResponse {
  success: boolean;
  currentVersion: string;
  currentCommit: string;
  currentShortCommit: string;
  nodeVersion: string;
  runtimeExecPath: string;
  lastUpdatedAt: string | null;
  appStatus: string;
  uptimeSeconds: number;
  windowsService: {
    serviceName: string;
    installed: boolean;
    state: string;
    serviceManager: string;
    runtimeConfigured: string;
  };
  database: {
    connected: boolean;
    engine: string;
    schemaCompatible: boolean;
    schemaMode: string;
    autoMigrate: boolean;
    skipInitialSeed: boolean;
  };
  builtinUpdateEnabled: boolean;
  approvedReleases: ApprovedReleaseEntry[];
  activeJob: SystemUpdateJobStatus;
  recentHistory: SystemUpdateHistoryItem[];
}

interface GitHubCheckResponse {
  success: boolean;
  checkedAt: string;
  currentVersion: string;
  currentCommit: string;
  latestGitHubRelease: {
    releaseId: string;
    version: string;
    commitSha: string;
    checksumSha256?: string;
    publishedAt: string;
    releaseNotes: string;
    sourceUrl: string;
  };
  approvedRelease: ApprovedReleaseEntry | null;
  allApprovedReleases: ApprovedReleaseEntry[];
  approvalState: 'APPROVED' | 'UNAPPROVED' | 'TAMPERED' | 'UP_TO_DATE';
  integrityMessage: string;
  canUpdate: boolean;
  builtinUpdateEnabled: boolean;
}

interface SystemLogsResponse {
  success: boolean;
  logDir: string;
  applicationLogs: string[];
  securityLogs: string[];
  deploymentLogs: string[];
}

const PROGRESS_STEPS: Array<{ stage: UpdateStage; label: string }> = [
  { stage: 'CHECKING_VERSION', label: 'กำลังตรวจสอบเวอร์ชัน' },
  { stage: 'DOWNLOADING', label: 'กำลังดาวน์โหลด' },
  { stage: 'INSTALLING_DEPS', label: 'กำลังติดตั้ง Dependencies' },
  { stage: 'BUILDING', label: 'กำลัง Build' },
  { stage: 'BACKING_UP', label: 'กำลังสำรองระบบ' },
  { stage: 'RESTARTING_SERVICE', label: 'กำลัง Restart Service' },
  { stage: 'VERIFYING_HEALTH', label: 'กำลังตรวจสอบระบบ' },
];

export const SystemManagementView: React.FC = () => {
  const [statusData, setStatusData] = useState<SystemStatusResponse | null>(null);
  const [checkResult, setCheckResult] = useState<GitHubCheckResponse | null>(null);
  const [historyList, setHistoryList] = useState<SystemUpdateHistoryItem[]>([]);
  const [logsData, setLogsData] = useState<SystemLogsResponse | null>(null);

  const [loadingStatus, setLoadingStatus] = useState<boolean>(true);
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [submittingAction, setSubmittingAction] = useState<boolean>(false);
  const [reconnectingDuringRestart, setReconnectingDuringRestart] =
    useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'HISTORY' | 'LOGS'>(
    'OVERVIEW'
  );
  const [logCategory, setLogCategory] = useState<
    'applicationLogs' | 'securityLogs' | 'deploymentLogs'
  >('deploymentLogs');

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  // Re-authentication & Downtime Confirmation Modal State
  const [confirmModal, setConfirmModal] = useState<{
    operation: 'UPDATE' | 'ROLLBACK';
    release: ApprovedReleaseEntry;
  } | null>(null);
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [confirmDowntime, setConfirmDowntime] = useState<boolean>(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadSystemStatus = useCallback(async () => {
    try {
      const res = await apiRequest<SystemStatusResponse>('/system/status');
      setStatusData(res);
      setHistoryList(res.recentHistory || []);
      setReconnectingDuringRestart(false);
    } catch (err: any) {
      setErrorBanner(err.message || 'ไม่สามารถโหลดข้อมูลสถานะระบบได้');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    loadSystemStatus();
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [loadSystemStatus]);

  // Poll update status while an update job is active
  useEffect(() => {
    const stage = statusData?.activeJob?.stage;
    const isRunning =
      stage &&
      [
        'CHECKING_VERSION',
        'DOWNLOADING',
        'INSTALLING_DEPS',
        'BUILDING',
        'BACKING_UP',
        'RESTARTING_SERVICE',
        'VERIFYING_HEALTH',
      ].includes(stage);

    if (!isRunning && !reconnectingDuringRestart) {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    if (!pollTimerRef.current) {
      pollTimerRef.current = setInterval(async () => {
        try {
          const res = await apiRequest<{
            success: boolean;
            currentVersion: string;
            currentCommit: string;
            jobStatus: SystemUpdateJobStatus;
          }>('/system/update-status');

          setReconnectingDuringRestart(false);
          setStatusData((prev) =>
            prev
              ? {
                  ...prev,
                  currentVersion: res.currentVersion,
                  currentCommit: res.currentCommit,
                  currentShortCommit: res.currentCommit.slice(0, 7),
                  activeJob: res.jobStatus,
                }
              : prev
          );

          if (
            ['COMPLETED', 'FAILED', 'ROLLED_BACK', 'IDLE'].includes(
              res.jobStatus.stage
            )
          ) {
            if (pollTimerRef.current) {
              clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            loadSystemStatus();
          }
        } catch {
          // During service restart, connection temporarily drops
          setReconnectingDuringRestart(true);
        }
      }, 2500);
    }
  }, [statusData?.activeJob?.stage, reconnectingDuringRestart, loadSystemStatus]);

  const handleCheckUpdate = async () => {
    setErrorBanner(null);
    setInfoBanner(null);
    setCheckingUpdate(true);
    try {
      const res = await apiRequest<GitHubCheckResponse>('/system/check-update', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setCheckResult(res);
      setInfoBanner(
        `ตรวจสอบเวอร์ชันจาก GitHub สำเร็จ: พบเวอร์ชัน ${res.latestGitHubRelease.version} (${res.latestGitHubRelease.commitSha.slice(
          0,
          7
        )})`
      );
      await loadSystemStatus();
    } catch (err: any) {
      setErrorBanner(
        err.message || 'ไม่สามารถตรวจสอบเวอร์ชันจาก GitHub ได้ กรุณาตรวจสอบการเชื่อมต่อเครือข่าย'
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleLoadHistory = async () => {
    setActiveTab('HISTORY');
    setErrorBanner(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        history: SystemUpdateHistoryItem[];
      }>('/system/history');
      setHistoryList(res.history || []);
    } catch (err: any) {
      setErrorBanner(err.message || 'ไม่สามารถโหลดประวัติการอัปเดตได้');
    }
  };

  const handleLoadLogs = async () => {
    setActiveTab('LOGS');
    setErrorBanner(null);
    try {
      const res = await apiRequest<SystemLogsResponse>('/system/logs');
      setLogsData(res);
    } catch (err: any) {
      setErrorBanner(err.message || 'ไม่สามารถโหลด System Logs ได้');
    }
  };

  const handleExecuteConfirmedAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmModal) return;
    setErrorBanner(null);
    setInfoBanner(null);

    if (!adminPassword) {
      setErrorBanner('กรุณากรอกรหัสผ่านผู้ดูแลระบบเพื่อยืนยันตัวตน (Re-authentication)');
      return;
    }
    if (!confirmDowntime) {
      setErrorBanner(
        'กรุณาทำเครื่องหมายรับทราบว่าจะมีช่วงหยุดให้บริการชั่วคราว (Downtime) ระหว่าง Restart Service'
      );
      return;
    }

    setSubmittingAction(true);
    const endpoint =
      confirmModal.operation === 'UPDATE' ? '/system/update' : '/system/rollback';
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    try {
      const res = await apiRequest<{
        success: boolean;
        message: string;
        jobStatus: SystemUpdateJobStatus;
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          releaseId: confirmModal.release.releaseId,
          operation: confirmModal.operation,
          requestId,
          adminPassword,
          confirmDowntime: true,
        }),
      });

      setConfirmModal(null);
      setAdminPassword('');
      setConfirmDowntime(false);
      setActiveTab('OVERVIEW');
      setInfoBanner(res.message);
      setStatusData((prev) =>
        prev ? { ...prev, activeJob: res.jobStatus } : prev
      );
    } catch (err: any) {
      setErrorBanner(err.message || 'ไม่สามารถส่งคำสั่งไปยังตัวอัปเดตพื้นหลังได้');
    } finally {
      setSubmittingAction(false);
    }
  };

  const formatDateTimeThai = (iso: string | null | undefined) => {
    if (!iso) return 'ไม่มีข้อมูล';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('th-TH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  if (loadingStatus && !statusData) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-600">
        กำลังโหลดข้อมูลสถานะระบบและบริการพื้นหลัง (WinSW)...
      </div>
    );
  }

  const approvedTarget =
    checkResult?.approvedRelease ||
    statusData?.approvedReleases?.find((a) => !a.isRollbackTarget) ||
    statusData?.approvedReleases?.[0] ||
    null;

  const rollbackCandidates = (statusData?.approvedReleases || []).filter(
    (a) =>
      a.isRollbackTarget === true &&
      a.commitSha.toLowerCase() !==
        (statusData?.currentCommit || '').toLowerCase()
  );

  const activeJob = statusData?.activeJob;
  const isJobRunning =
    activeJob &&
    [
      'CHECKING_VERSION',
      'DOWNLOADING',
      'INSTALLING_DEPS',
      'BUILDING',
      'BACKING_UP',
      'RESTARTING_SERVICE',
      'VERIFYING_HEALTH',
    ].includes(activeJob.stage);

  const canClickUpdate =
    Boolean(approvedTarget) &&
    (!checkResult || checkResult.approvalState === 'APPROVED') &&
    !isJobRunning;

  return (
    <div className="space-y-5">
      {/* Header & Primary Action Buttons */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-bold text-teal-700 bg-teal-50 border border-teal-200 px-3 py-1 rounded-lg mb-2">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>SAM-DEV V1.2 — System Management &amp; Background Service</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
              จัดการระบบและอัปเดตซอฟต์แวร์ (System Administration)
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              ตรวจสอบสถานะ Windows Service (WinSW), ฐานข้อมูล MariaDB และอัปเดตเฉพาะเวอร์ชันที่ได้รับอนุมัติจาก GitHub พร้อมระบบสำรองและย้อนกลับอัตโนมัติ
            </p>
          </div>

          {/* 5 Required Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate || Boolean(isJobRunning)}
              onClick={handleCheckUpdate}
              className="h-10 px-4 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold rounded-xl flex items-center gap-2 cursor-pointer transition-colors shadow-2xs"
            >
              <RefreshCw
                className={`w-4 h-4 ${checkingUpdate ? 'animate-spin' : ''}`}
              />
              <span>ตรวจสอบอัปเดต</span>
            </button>

            <button
              type="button"
              disabled={!canClickUpdate}
              onClick={() => {
                if (!approvedTarget) return;
                setErrorBanner(null);
                setAdminPassword('');
                setConfirmDowntime(false);
                setConfirmModal({
                  operation: 'UPDATE',
                  release: approvedTarget,
                });
              }}
              className="h-10 px-4 bg-[#0F172A] hover:bg-slate-800 disabled:opacity-40 text-white text-xs sm:text-sm font-extrabold rounded-xl flex items-center gap-2 cursor-pointer transition-colors shadow-2xs"
              title={
                approvedTarget
                  ? `อัปเดตเป็นเวอร์ชัน ${approvedTarget.version}`
                  : 'ต้องมีเวอร์ชันที่ได้รับอนุมัติใน Approved Release Allowlist ก่อนจึงจะอัปเดตได้'
              }
            >
              <UploadCloud className="w-4 h-4 text-teal-400" />
              <span>อัปเดตระบบ</span>
            </button>

            <button
              type="button"
              onClick={handleLoadHistory}
              className={`h-10 px-3.5 text-xs sm:text-sm font-bold rounded-xl border flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'HISTORY'
                  ? 'bg-teal-50 border-teal-300 text-teal-800'
                  : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <History className="w-4 h-4 text-teal-600" />
              <span>ประวัติการอัปเดต</span>
            </button>

            <button
              type="button"
              disabled={rollbackCandidates.length === 0 || Boolean(isJobRunning)}
              onClick={() => {
                const target = rollbackCandidates[0];
                if (!target) return;
                setErrorBanner(null);
                setAdminPassword('');
                setConfirmDowntime(false);
                setConfirmModal({
                  operation: 'ROLLBACK',
                  release: target,
                });
              }}
              className="h-10 px-3.5 bg-white hover:bg-amber-50 disabled:opacity-40 text-amber-800 border border-amber-300 text-xs sm:text-sm font-bold rounded-xl flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-4 h-4 text-amber-600" />
              <span>ย้อนกลับเวอร์ชัน</span>
            </button>

            <button
              type="button"
              onClick={handleLoadLogs}
              className={`h-10 px-3.5 text-xs sm:text-sm font-bold rounded-xl border flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'LOGS'
                  ? 'bg-teal-50 border-teal-300 text-teal-800'
                  : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <Terminal className="w-4 h-4 text-slate-600" />
              <span>ตรวจสอบ System Logs</span>
            </button>
          </div>
        </div>
      </div>

      {/* Banners */}
      {errorBanner && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs sm:text-sm font-semibold flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-600 hover:text-rose-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {infoBanner && (
        <div
          role="status"
          className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm font-semibold flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{infoBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setInfoBanner(null)}
            className="text-emerald-600 hover:text-emerald-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Real-Time Update Progress Panel (Section 7) */}
      {(activeJob?.stage !== 'IDLE' || reconnectingDuringRestart) && activeJob && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2.5">
              <Activity className="w-5 h-5 text-teal-600" />
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                สถานะการอัปเดตระบบ (Update Progress)
              </h3>
            </div>
            <span
              className={`px-3 py-1 rounded-lg text-xs font-extrabold border ${
                activeJob.stage === 'COMPLETED' && activeJob.healthVerified
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : activeJob.stage === 'FAILED'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : activeJob.stage === 'ROLLED_BACK'
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-teal-50 border-teal-200 text-teal-800'
              }`}
            >
              {reconnectingDuringRestart
                ? 'กำลัง Restart Service และรอเชื่อมต่อใหม่...'
                : activeJob.stage === 'COMPLETED' && !activeJob.healthVerified
                ? 'กำลังตรวจสอบระบบ'
                : activeJob.stageLabel}
            </span>
          </div>

          {reconnectingDuringRestart && (
            <div className="mb-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm font-semibold flex items-center gap-2.5">
              <RefreshCw className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
              <span>
                กำลังรอการเชื่อมต่อใหม่กับเซิร์ฟเวอร์ระหว่าง Restart Service (ProcurementStandalone)... ระบบจะตรวจสอบ Health Check และเวอร์ชันอัตโนมัติเมื่อกลับมา Online
              </span>
            </div>
          )}

          {/* Stepper Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 mb-4">
            {PROGRESS_STEPS.map((step, idx) => {
              const currentIdx = PROGRESS_STEPS.findIndex(
                (s) => s.stage === activeJob.stage
              );
              const isDone =
                (activeJob.stage === 'COMPLETED' && activeJob.healthVerified) ||
                (currentIdx > idx && currentIdx !== -1);
              const isCurrent = activeJob.stage === step.stage;

              return (
                <div
                  key={step.stage}
                  className={`p-2.5 rounded-xl border text-xs ${
                    isCurrent
                      ? 'bg-teal-50 border-teal-400 text-teal-900 font-extrabold'
                      : isDone
                      ? 'bg-emerald-50/60 border-emerald-200 text-emerald-800 font-bold'
                      : 'bg-slate-50 border-slate-200 text-slate-500'
                  }`}
                >
                  <div className="font-mono text-[11px] opacity-75">
                    ขั้นที่ {idx + 1}
                  </div>
                  <div className="mt-0.5 truncate">{step.label}</div>
                </div>
              );
            })}
          </div>

          {/* Terminal Result States */}
          {activeJob.stage === 'COMPLETED' && activeJob.healthVerified && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs sm:text-sm font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                อัปเดตสำเร็จ: ตรวจสอบ HTTPS, Health Check (/api/Procurement/health/ready) และเวอร์ชัน {activeJob.targetVersion} ({activeJob.targetCommit?.slice(0, 7)}) ผ่านครบถ้วนแล้ว
              </span>
            </div>
          )}

          {activeJob.stage === 'ROLLED_BACK' && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm font-bold flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Rollback สำเร็จ: ระบบย้อนกลับไปยังเวอร์ชันก่อนหน้า ({activeJob.previousVersion || 'Known-Good Release'}) เรียบร้อยแล้ว ({activeJob.errorMessage || 'โดยไม่กระทบข้อมูลในฐานข้อมูล'})
              </span>
            </div>
          )}

          {activeJob.stage === 'FAILED' && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs sm:text-sm font-bold flex items-center gap-2">
              <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>
                อัปเดตไม่สำเร็จ: {activeJob.errorMessage || 'เกิดข้อผิดพลาดระหว่างการอัปเดต'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Main System Status Cards (10 Required Real Data Points) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Current Version & Git Commit */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 mb-2">
            <span>เวอร์ชันและ Git Commit ปัจจุบัน</span>
            <GitCommit className="w-4 h-4 text-teal-600" />
          </div>
          <div className="text-xl font-extrabold font-mono text-slate-900">
            v{statusData?.currentVersion || '2.0.0'}
          </div>
          <div className="mt-1.5 text-xs text-slate-600 font-mono truncate">
            Commit:{' '}
            <strong className="text-slate-900">
              {statusData?.currentCommit || 'unknown'}
            </strong>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-500 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">
              อัปเดตล่าสุด: {formatDateTimeThai(statusData?.lastUpdatedAt)}
            </span>
          </div>
        </div>

        {/* Card 2: GitHub Version & Approved Release */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 mb-2">
            <span>เวอร์ชันล่าสุดจาก GitHub &amp; การอนุมัติ</span>
            <UploadCloud className="w-4 h-4 text-teal-600" />
          </div>
          <div className="text-base font-extrabold font-mono text-slate-900">
            {checkResult?.latestGitHubRelease
              ? `GitHub: v${checkResult.latestGitHubRelease.version} (${checkResult.latestGitHubRelease.commitSha.slice(
                  0,
                  7
                )})`
              : 'ยังไม่ได้กดตรวจสอบจาก GitHub'}
          </div>
          <div className="mt-1.5 text-xs text-slate-600">
            เวอร์ชันที่ได้รับอนุมัติให้อัปเดต:{' '}
            <strong className="font-mono text-teal-700">
              {approvedTarget
                ? `${approvedTarget.version} (${approvedTarget.commitSha.slice(0, 7)})`
                : 'ยังไม่มีรายการที่อนุมัติ'}
            </strong>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs">
            {checkResult ? (
              <span
                className={`font-bold ${
                  checkResult.approvalState === 'APPROVED'
                    ? 'text-emerald-700'
                    : checkResult.approvalState === 'TAMPERED'
                    ? 'text-rose-700'
                    : 'text-amber-700'
                }`}
              >
                สถานะ: {checkResult.approvalState}
              </span>
            ) : (
              <span className="text-slate-500">
                กดปุ่ม &ldquo;ตรวจสอบอัปเดต&rdquo; เพื่อเทียบกับ GitHub
              </span>
            )}
          </div>
        </div>

        {/* Card 3: Application, Windows Service & Node.js Runtime */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 mb-2">
            <span>สถานะ Application &amp; Windows Service</span>
            <Server className="w-4 h-4 text-teal-600" />
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-extrabold text-emerald-800">
              App: {statusData?.appStatus || 'ONLINE'}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-xs font-bold font-mono text-slate-800">
              Service: {statusData?.windowsService.state}
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-600 font-mono truncate">
            Service Name: <strong>{statusData?.windowsService.serviceName}</strong>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-teal-600 shrink-0" />
            <span className="font-mono">
              Node.js Version: <strong>{statusData?.nodeVersion}</strong>
            </span>
          </div>
        </div>

        {/* Card 4: Database Connection & Data Protection Status */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 mb-2">
            <span>สถานะ Database Connection</span>
            <Database className="w-4 h-4 text-teal-600" />
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-xs font-extrabold border ${
                statusData?.database.connected
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {statusData?.database.connected ? 'CONNECTED' : 'DISCONNECTED'}
            </span>
            <span className="text-xs font-mono font-bold text-slate-700 uppercase">
              ({statusData?.database.engine})
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-600 font-mono truncate">
            โหมด Schema: <strong>{statusData?.database.schemaMode}</strong>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-500 font-mono">
            AUTO_MIGRATE={String(statusData?.database.autoMigrate ?? false)} ·
            Built-in Update={statusData?.builtinUpdateEnabled ? 'ON' : 'OFF (Default)'}
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('OVERVIEW')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold cursor-pointer transition-colors ${
            activeTab === 'OVERVIEW'
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          รายละเอียด Release Notes &amp; รายการอนุมัติ
        </button>
        <button
          type="button"
          onClick={handleLoadHistory}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold cursor-pointer transition-colors ${
            activeTab === 'HISTORY'
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          ประวัติการอัปเดต ({historyList.length})
        </button>
        <button
          type="button"
          onClick={handleLoadLogs}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold cursor-pointer transition-colors ${
            activeTab === 'LOGS'
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          ตรวจสอบ System Logs
        </button>
      </div>

      {/* Tab 1: Overview & Release Notes */}
      {activeTab === 'OVERVIEW' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Release Notes */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-teal-600" />
                <h3 className="text-base font-extrabold text-slate-900">
                  Release Notes (รายละเอียดการเปลี่ยนแปลง)
                </h3>
              </div>
              {checkResult?.latestGitHubRelease && (
                <span className="text-xs font-mono text-slate-500">
                  เผยแพร่เมื่อ:{' '}
                  {formatDateTimeThai(checkResult.latestGitHubRelease.publishedAt)}
                </span>
              )}
            </div>

            {checkResult ? (
              <div className="space-y-3">
                <div
                  className={`p-3.5 rounded-xl border text-xs sm:text-sm ${
                    checkResult.approvalState === 'APPROVED'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : checkResult.approvalState === 'TAMPERED'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="font-extrabold">
                    ผลการตรวจสอบความถูกต้อง: {checkResult.approvalState}
                  </div>
                  <div className="mt-1">{checkResult.integrityMessage}</div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-800 whitespace-pre-wrap font-mono leading-relaxed">
                  {checkResult.latestGitHubRelease.releaseNotes ||
                    approvedTarget?.releaseNotes ||
                    'ไม่มีรายละเอียด Release Notes'}
                </div>
              </div>
            ) : approvedTarget ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-800 whitespace-pre-wrap font-mono leading-relaxed">
                <div className="font-bold text-teal-800 mb-1">
                  เวอร์ชันที่ได้รับอนุมัติในระบบ: {approvedTarget.version} (Commit:{' '}
                  {approvedTarget.commitSha})
                </div>
                {approvedTarget.releaseNotes || 'ไม่มีรายละเอียด Release Notes'}
              </div>
            ) : (
              <div className="p-6 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs sm:text-sm text-slate-500">
                ยังไม่มีข้อมูล Release Notes กรุณากดปุ่ม &ldquo;ตรวจสอบอัปเดต&rdquo; เพื่อดึงข้อมูลล่าสุดจาก GitHub Repository
              </div>
            )}
          </div>

          {/* Right: Approved Release Allowlist & Service Runtime Info */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 mb-1">
                รายการเวอร์ชันที่ได้รับอนุมัติ (Approved Release Allowlist)
              </h3>
              <p className="text-xs text-slate-500">
                ควบคุมโดย OS Administrator ในไฟล์ Config/approved-releases.json (ระบบจะไม่อัปเดตอัตโนมัติหากไม่อยู่ในรายการนี้)
              </p>
            </div>

            {statusData?.approvedReleases &&
            statusData.approvedReleases.length > 0 ? (
              <div className="space-y-2.5">
                {statusData.approvedReleases.map((rel) => (
                  <div
                    key={rel.releaseId}
                    className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col gap-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold font-mono text-slate-900">
                        {rel.releaseId} (v{rel.version})
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-teal-800 font-bold">
                        อนุมัติโดย {rel.approvedBy}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-600 break-all">
                      Commit SHA: {rel.commitSha}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 break-all">
                      SHA-256: {rel.checksumSha256}
                    </div>
                    <div className="text-slate-700 mt-0.5">{rel.releaseNotes}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                ยังไม่มีรายการใน <code className="font-mono">approved-releases.json</code> (ผู้ดูแลระบบเซิร์ฟเวอร์สามารถกำหนดเวอร์ชันที่ผ่านการทดสอบแล้วในไฟล์ดังกล่าว หรือใช้สคริปต์ <code className="font-mono">Update.ps1</code>)
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 text-xs text-slate-600 space-y-1 font-mono">
              <div className="font-sans font-bold text-slate-800 mb-1">
                โครงสร้าง Windows Service (WinSW)
              </div>
              <div className="truncate">
                Pinned Runtime: {statusData?.windowsService.runtimeConfigured}
              </div>
              <div className="truncate">
                Active Runtime: {statusData?.runtimeExecPath}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Update History */}
      {activeTab === 'HISTORY' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
          <h3 className="text-base font-extrabold text-slate-900 mb-4">
            ประวัติการอัปเดตและย้อนกลับเวอร์ชัน (Update &amp; Rollback History)
          </h3>
          {historyList.length === 0 ? (
            <div className="p-8 text-center text-xs sm:text-sm text-slate-500 bg-slate-50 rounded-xl border border-slate-200">
              ยังไม่มีประวัติการอัปเดตหรือย้อนกลับเวอร์ชัน
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 bg-slate-50">
                    <th className="py-2.5 px-3 font-bold">เวลาที่ดำเนินการ</th>
                    <th className="py-2.5 px-3 font-bold">คำสั่ง</th>
                    <th className="py-2.5 px-3 font-bold">จากเวอร์ชัน</th>
                    <th className="py-2.5 px-3 font-bold">ไปยังเวอร์ชัน</th>
                    <th className="py-2.5 px-3 font-bold">สถานะ</th>
                    <th className="py-2.5 px-3 font-bold">ผู้สั่งงาน</th>
                    <th className="py-2.5 px-3 font-bold">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {historyList.map((item) => (
                    <tr key={item.requestId} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateTimeThai(item.completedAt || item.startedAt)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold">
                        {item.operation}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs">
                        {item.fromVersion} ({item.fromCommit.slice(0, 7)})
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs">
                        {item.toVersion} ({item.toCommit.slice(0, 7)})
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-md text-xs font-bold border ${
                            item.status === 'COMPLETED'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : item.status === 'ROLLED_BACK'
                              ? 'bg-amber-50 border-amber-200 text-amber-800'
                              : 'bg-rose-50 border-rose-200 text-rose-800'
                          }`}
                        >
                          {item.stageLabel || item.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs">
                        {item.requestedBy}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-600">
                        {item.details}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: System Logs */}
      {activeTab === 'LOGS' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                ตรวจสอบ System Logs (Redacted Secrets &amp; Tokens)
              </h3>
              <p className="text-xs text-slate-500 font-mono">
                โฟลเดอร์ Log: {logsData?.logDir || 'D:\\WebApps\\Procurement\\Logs'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLogCategory('deploymentLogs')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  logCategory === 'deploymentLogs'
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                Deployment / Update Logs
              </button>
              <button
                type="button"
                onClick={() => setLogCategory('applicationLogs')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  logCategory === 'applicationLogs'
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                Application Logs
              </button>
              <button
                type="button"
                onClick={() => setLogCategory('securityLogs')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  logCategory === 'securityLogs'
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                Security Logs
              </button>
              <button
                type="button"
                onClick={handleLoadLogs}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                รีเฟรช
              </button>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#0F172A] text-slate-100 font-mono text-xs overflow-x-auto max-h-96 overflow-y-auto space-y-1">
            {logsData && logsData[logCategory]?.length > 0 ? (
              logsData[logCategory].map((line, i) => (
                <div key={i} className="leading-relaxed break-all">
                  {line}
                </div>
              ))
            ) : (
              <div className="text-slate-400">
                ยังไม่มีข้อความ Log ในหมวดหมู่นี้
              </div>
            )}
          </div>
        </div>
      )}

      {/* Re-authentication & Downtime Confirmation Modal */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">
                    {confirmModal.operation === 'UPDATE'
                      ? 'ยืนยันการอัปเดตระบบ (System Update)'
                      : 'ยืนยันการย้อนกลับเวอร์ชัน (Application Rollback)'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    มาตรฐานความปลอดภัย SAM-DEV V1.2 — ต้องยืนยันตัวตนอีกครั้ง
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5 mb-4">
              <div className="font-extrabold">
                แจ้งเตือนช่วงหยุดให้บริการชั่วคราว (Downtime Notice):
              </div>
              <p>
                ระหว่างการสลับเวอร์ชันและ Restart บริการ{' '}
                <strong className="font-mono">ProcurementStandalone</strong>{' '}
                ระบบจะหยุดรับคำขอชั่วคราวประมาณ 10–30 วินาที โดยจะไม่แก้ไขหรือลบข้อมูลในฐานข้อมูล MariaDB เดิม
              </p>
              <div className="font-mono pt-1 text-[11px] text-amber-950">
                Target Release: <strong>{confirmModal.release.releaseId}</strong> (v
                {confirmModal.release.version} · Commit:{' '}
                {confirmModal.release.commitSha.slice(0, 12)})
              </div>
            </div>

            <form onSubmit={handleExecuteConfirmedAction} className="space-y-4">
              <div>
                <label className="block text-xs sm:text-sm font-bold text-slate-800 mb-1.5">
                  ยืนยันรหัสผ่านผู้ดูแลระบบ (Admin Re-authentication){' '}
                  <span className="text-rose-600">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="password"
                    required
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="กรอกรหัสผ่านของท่านเพื่อยืนยันสิทธิ์"
                    className="w-full h-11 pl-10 pr-4 text-sm border border-slate-300 rounded-xl bg-white focus:border-teal-600"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmDowntime}
                  onChange={(e) => setConfirmDowntime(e.target.checked)}
                  className="mt-1 rounded border-slate-300 text-teal-600"
                />
                <span>
                  ข้าพเจ้ารับทราบว่าจะมีช่วงหยุดให้บริการชั่วคราว (Downtime) ระหว่างการ Restart Service และต้องการดำเนินการต่อ
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmModal(null)}
                  className="h-10 px-4 text-xs sm:text-sm font-bold text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-xl cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={submittingAction}
                  className="h-10 px-5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold rounded-xl flex items-center gap-2 cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {submittingAction
                      ? 'กำลังส่งคำสั่ง...'
                      : confirmModal.operation === 'UPDATE'
                      ? 'ยืนยันและเริ่มอัปเดตระบบ'
                      : 'ยืนยันและย้อนกลับเวอร์ชัน'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
