/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Samchuk Hospital Procurement Registry System — Standalone
 * Screen Lock Modal (Idle Lock & Manual Lock Verification)
 */

import React, { useState } from 'react';
import { AlertCircle, Lock, LogOut } from 'lucide-react';
import { apiRequest } from '../services/api';
import { User } from '../types';

interface Props {
  user: User;
  onUnlock: () => void;
  onLogout: () => void;
}

export const ScreenLockModal: React.FC<Props> = ({
  user,
  onUnlock,
  onLogout,
}) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiRequest('/auth/verify-password', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setPassword('');
      onUnlock();
    } catch (err: any) {
      setError(err.message || 'รหัสผ่านไม่ถูกต้อง');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#25213E]/75 flex items-center justify-center p-4">
      <div className="bg-white border border-[#E6E2EF] rounded-xl max-w-md w-full p-6 shadow-xl">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-[#F5F3FF] border border-[#EDE9FE] text-[#7565E8] flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#1F2937]">
              หน้าจอถูกล็อกเพื่อความปลอดภัย
            </h3>
            <p className="text-xs text-[#667085]">
              ผู้ใช้งานปัจจุบัน: {user.name} (@{user.username})
            </p>
          </div>
        </div>

        <p className="text-sm text-[#667085] mb-4 leading-relaxed">
          กรุณายืนยันรหัสผ่านของท่านเพื่อกลับเข้าสู่หน้าต่างการทำงานเดิม
          หรือเลือกออกจากระบบหากเปลี่ยนผู้ปฏิบัติงาน
        </p>

        {error && (
          <div
            role="alert"
            className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 text-[#991B1B] text-xs flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-[#E44A55]" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <input
              type="password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="กรอกรหัสผ่านเพื่อปลดล็อกหน้าจอ"
              className="w-full h-11 px-3.5 text-sm border border-[#E6E2EF] rounded-xl focus:border-[#7565E8]"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onLogout}
              className="h-10 px-4 text-sm font-semibold text-[#E44A55] hover:bg-red-50 border border-red-200 rounded-xl flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>ออกจากระบบ</span>
            </button>
            <button
              type="submit"
              disabled={loading}
              className="h-10 px-5 bg-[#8B7CF6] hover:bg-[#7565E8] text-white text-sm font-semibold rounded-xl cursor-pointer transition-colors"
            >
              {loading ? 'กำลังตรวจสอบ...' : 'ปลดล็อกหน้าจอ'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
