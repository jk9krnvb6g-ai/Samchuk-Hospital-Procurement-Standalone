/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ไฟล์เชื่อมโยงความเข้ากันได้ย้อนหลัง (Compatibility Bridge)
 * โค้ด REST API Router หลักของฝั่ง Backend ถูกย้ายไปจัดระเบียบไว้ที่ `/backend/routes.ts`
 */

export * from '../../backend/routes';
export { default } from '../../backend/routes';
