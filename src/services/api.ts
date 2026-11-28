/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [FRONTEND SERVICE] ตัวจัดการเชื่อมต่อ HTTP REST API กับฝั่ง Backend (API Client)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้ทำหน้าที่เป็นตัวกลางสำหรับให้หน้าจอ React Frontend เรียกใช้งาน REST API
 * ของฝั่ง Backend (`/api/Procurement/*`) โดยมีหน้าที่หลักคือ:
 *   1. จัดเก็บและดึงรหัสเซสชัน (Bearer Token) จาก `localStorage` ของเบราว์เซอร์
 *   2. แนบ Header `Authorization: Bearer <token>` ไปกับทุกคำขอโดยอัตโนมัติ
 *   3. แปลงผลลัพธ์ JSON และจัดการข้อความแจ้งเตือนข้อผิดพลาด (Error Handling) เป็นภาษาไทย
 */

const TOKEN_STORAGE_KEY = 'samchuk_procurement_standalone_token';

/**
 * ดึงค่า Session Token ปัจจุบันจาก `localStorage`
 * คืนค่า `null` หากยังไม่ได้เข้าสู่ระบบ
 */
export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * บันทึกหรือล้างค่า Session Token ใน `localStorage`
 * - ส่งค่า `token` เมื่อเข้าสู่ระบบสำเร็จ
 * - ส่งค่า `null` เมื่อออกจากระบบ (Logout) หรือเซสชันหมดอายุ
 */
export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ข้ามกรณีเบราว์เซอร์ปิดกั้น localStorage
  }
}

/**
 * คลาสข้อผิดพลาดเฉพาะของ API (ApiError)
 * เก็บรหัสสถานะ HTTP (`status` เช่น 400, 401, 403, 409, 500) และข้อมูลเพิ่มเติม (`data`)
 * เช่น กรณีแจ้งเตือนการลงวันที่ย้อนหลัง (`status = 409, data.isWarning = true`)
 */
export class ApiError extends Error {
  status: number;
  data: any;

  constructor(message: string, status: number, data?: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/**
 * ฟังก์ชันหลักสำหรับส่งคำขอ HTTP ไปยัง Backend (`/api/Procurement${endpoint}`)
 *
 * ตัวอย่างการใช้งาน:
 *   - ดึงข้อมูล: `await apiRequest('/procurements?type=PURCHASE&fiscalYear=2570')`
 *   - บันทึกข้อมูล: `await apiRequest('/procurements', { method: 'POST', body: JSON.stringify(payload) })`
 */
export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };

  // แนบ Bearer Token อัตโนมัติหากผู้ใช้งานเข้าสู่ระบบแล้ว
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const normalizedPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const response = await fetch(`/api/Procurement${normalizedPath}`, {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? await response.json() : await response.text();

  // หากเซิร์ฟเวอร์ตอบกลับด้วยสถานะ Error (เช่น 4xx หรือ 5xx) ให้โยน ApiError พร้อมข้อความภาษาไทย
  if (!response.ok) {
    const errMsg =
      (payload && typeof payload === 'object' && payload.message) ||
      `คำขอไม่สำเร็จ (HTTP ${response.status})`;
    throw new ApiError(errMsg, response.status, payload);
  }

  return payload as T;
}
