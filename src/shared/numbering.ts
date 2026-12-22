/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * [SHARED ENGINE] กฎการคำนวณปีงบประมาณราชการไทย และระบบจัดการตัวเลขทะเบียน (Numbering & Fiscal Rules)
 * ระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก จังหวัดสุพรรณบุรี (Standalone Edition)
 * ============================================================================
 *
 * ไฟล์นี้ถูกใช้งานร่วมกันทั้งฝั่ง Backend (`/backend`) และ Frontend (`/src`)
 * รวบรวมฟังก์ชันคำนวณที่สำคัญต่อระเบียบงานสารบรรณและงานพัสดุภาครัฐ:
 *   1. `toArabic` / `toThaiNum`       : แปลงตัวเลขไทย (๐-๙) และเลขอารบิก (0-9) สลับกัน
 *   2. `getFiscalYear`                : คำนวณปีงบประมาณ พ.ศ. (เริ่ม 1 ตุลาคม – 30 กันยายน)
 *   3. `getFiscalQuarter`             : คำนวณไตรมาสงบประมาณ (Q1: ต.ค.-ธ.ค., Q2: ม.ค.-มี.ค., Q3: เม.ย.-มิ.ย., Q4: ก.ค.-ก.ย.)
 *   4. `formatMasterSequenceNumber`   : จัดรูปแบบเลขที่คำขอ/เลขรายงานขอ/เลขตรวจรับ (ใช้ตัวเลขไทยหลังเครื่องหมาย /)
 *   5. `shouldIssueOfficialNumber`    : ตรวจสอบเงื่อนไขการออกเลข PO/HO (>= 1 บาท) และ OTHER (ออกเลขทันทีเสมอ)
 *   6. `thaiBahtText`                 : แปลงจำนวนเงินตัวเลขเป็นคำอ่านภาษาไทย ("...บาทถ้วน" / "ศูนย์บาทถ้วน" / "ไม่ระบุจำนวนเงิน")
 */

import { RecordType } from '../types';

// ตารางตัวอักษรเลขไทย ๐ ถึง ๙
const THAI_DIGITS = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'] as const;

/**
 * แปลงตัวเลขไทย (๐-๙) ที่อยู่ในข้อความให้เป็นตัวเลขอารบิก (0-9)
 * เช่น "สพ ๐๐๓๓.๐๖/๑๔/๑๕๙" -> "สพ 0033.06/14/159"
 */
export function toArabic(str: string | number | null | undefined): string {
  if (str === null || str === undefined) return '';
  return str
    .toString()
    .replace(/[๐-๙]/g, (d) => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d).toString());
}

/**
 * แปลงตัวเลขอารบิก (0-9) ให้เป็นตัวเลขไทย (๐-๙)
 * เช่น 159 -> "๑๕๙"
 */
export function toThaiNum(num: string | number | null | undefined): string {
  if (num === null || num === undefined) return '';
  return num
    .toString()
    .replace(/\d/g, (d) => THAI_DIGITS[parseInt(d, 10)] ?? d);
}

/**
 * ตรวจสอบความถูกต้องของวันที่รูปแบบ YYYY-MM-DD ตามปฏิทินจริง (ป้องกันวันที่ผิด เช่น 2026-02-30)
 */
export function isValidIsoDateString(dateStr: string | null | undefined): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [yStr, mStr, dStr] = trimmed.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

/**
 * คำนวณปีงบประมาณราชการไทยในรูปแบบ พ.ศ. (เช่น 2569, 2570)
 * กฎปีงบประมาณภาครัฐ:
 * - เริ่มต้นวันที่ 1 ตุลาคม ของปีก่อนหน้า จนถึงวันที่ 30 กันยายน ของปีงบประมาณนั้น
 * - หากเดือนตั้งแต่ตุลาคมขึ้นไป (เดือน 10, 11, 12) -> ปี ค.ศ. + 1 + 543
 * - หากเดือนมกราคม ถึง กันยายน (เดือน 1 ถึง 9)   -> ปี ค.ศ. + 543
 */
export function getFiscalYear(dateStr?: string | null): number {
  if (!dateStr || !dateStr.toString().trim()) {
    const now = new Date();
    const m = now.getMonth() + 1;
    const y = now.getFullYear();
    return m >= 10 ? y + 1 + 543 : y + 543;
  }

  const normalized = toArabic(dateStr.toString().split('T')[0].trim());
  const parts = normalized.split(/[-/]/);
  let y = NaN;
  let m = NaN;

  if (parts[0] && parts[0].length === 4) {
    y = parseInt(parts[0], 10);
    m = parseInt(parts[1], 10);
  } else if (parts[2] && parts[2].length === 4) {
    m = parseInt(parts[1], 10);
    y = parseInt(parts[2], 10);
  } else {
    const dateObj = new Date(normalized);
    if (!Number.isNaN(dateObj.getTime())) {
      y = dateObj.getFullYear();
      m = dateObj.getMonth() + 1;
    }
  }

  if (Number.isNaN(y) || Number.isNaN(m) || m < 1 || m > 12) {
    const now = new Date();
    const curM = now.getMonth() + 1;
    const curY = now.getFullYear();
    return curM >= 10 ? curY + 1 + 543 : curY + 543;
  }

  // กรณีวันที่ที่ส่งเข้ามาเป็นปี พ.ศ. อยู่แล้ว (เช่น > 2400)
  if (y > 2400) {
    return m >= 10 ? y + 1 : y;
  }
  return m >= 10 ? y + 1 + 543 : y + 543;
}

/**
 * คืนค่าช่วงวันที่เริ่มต้นและสิ้นสุดของปีงบประมาณ พ.ศ. ที่ระบุ
 * ตัวอย่างเช่น ปีงบประมาณ 2570 (ค.ศ. 2027):
 * - start: "2026-10-01", end: "2027-09-30"
 * - thaiStart: "2569-10-01", thaiEnd: "2570-09-30"
 */
export function getFiscalYearDateRange(fiscalYearBE: number): {
  fiscalYearBE: number;
  adYear: number;
  start: string;
  end: string;
  thaiStart: string;
  thaiEnd: string;
} {
  const fy = fiscalYearBE > 2400 ? fiscalYearBE : fiscalYearBE + 543;
  const adYear = fy - 543;
  return {
    fiscalYearBE: fy,
    adYear,
    start: `${adYear - 1}-10-01`,
    end: `${adYear}-09-30`,
    thaiStart: `${adYear - 1 + 543}-10-01`,
    thaiEnd: `${adYear + 543}-09-30`,
  };
}

/**
 * คำนวณไตรมาสของปีงบประมาณราชการไทย (Q1 ถึง Q4) จากวันที่ที่ระบุ
 * - ไตรมาส 1 (Q1): ตุลาคม – ธันวาคม (เดือน 10, 11, 12)
 * - ไตรมาส 2 (Q2): มกราคม – มีนาคม (เดือน 1, 2, 3)
 * - ไตรมาส 3 (Q3): เมษายน – มิถุนายน (เดือน 4, 5, 6)
 * - ไตรมาส 4 (Q4): กรกฎาคม – กันยายน (เดือน 7, 8, 9)
 */
export function getFiscalQuarter(dateStr: string): 'Q1' | 'Q2' | 'Q3' | 'Q4' {
  const normalized = toArabic(dateStr.split('T')[0].trim());
  const parts = normalized.split(/[-/]/);
  let m = 1;
  if (parts[0]?.length === 4) {
    m = parseInt(parts[1], 10);
  } else if (parts[2]?.length === 4) {
    m = parseInt(parts[1], 10);
  } else {
    const d = new Date(normalized);
    m = d.getMonth() + 1;
  }
  if (m >= 10 && m <= 12) return 'Q1';
  if (m >= 1 && m <= 3) return 'Q2';
  if (m >= 4 && m <= 6) return 'Q3';
  return 'Q4';
}

/**
 * แยกเอาเฉพาะคำนำหน้าหนังสือ (Prefix) ออกจากเลขที่คำขอเต็ม
 * เช่น "สพ ๐๐๓๓.๐๖/๑/๒/๑๕๙" -> "สพ ๐๐๓๓.๐๖/๑/๒/"
 */
export function extractMasterSequencePrefix(requestId: string): string {
  if (!requestId) return 'สพ./';
  const trimmed = requestId.trim();
  const arabic = toArabic(trimmed);
  const lastPartMatch = arabic.match(/(\d+)$/);
  if (!lastPartMatch) {
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  }
  const prefix = trimmed.substring(0, trimmed.length - lastPartMatch[0].length);
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/**
 * แปลงค่าเลขลำดับท้ายสุดของหนังสือราชการ (หลังเครื่องหมาย /) ให้เป็นตัวเลขจำนวนเต็ม (Integer)
 * เช่น "สพ ๐๐๓๓.๐๖/๑/๒/๑๕๙" -> 159
 */
export function parseMasterSequenceNumber(val: string | null | undefined): number {
  if (!val) return 0;
  const parts = toArabic(val).split('/');
  const lastPart = parts[parts.length - 1] || '';
  const match = lastPart.match(/(\d+)/);
  if (!match) return 0;
  const num = parseInt(match[1], 10);
  return Number.isNaN(num) ? 0 : num;
}

/**
 * จัดรูปแบบเลขที่เอกสารในชุด Unified Master Sequence โดยแปลงตัวเลขลำดับเป็นเลขไทย
 * เช่น prefix = "สพ ๐๐๓๓.๐๖/๑/๒/", nextNum = 160 -> "สพ ๐๐๓๓.๐๖/๑/๒/๑๖๐"
 */
export function formatMasterSequenceNumber(prefix: string, nextNum: number): string {
  const cleanPrefix = (prefix || 'สพ.').trim();
  const formattedPrefix = cleanPrefix.endsWith('/') ? cleanPrefix : `${cleanPrefix}/`;
  return `${formattedPrefix}${toThaiNum(nextNum)}`;
}

/**
 * คืนค่าตัวย่อของกลุ่มงานสำหรับใช้ออกเลขที่สั่งซื้อ (PO) / สั่งจ้าง (HO) / อ้างอิง (OTHER)
 * หากกลุ่มงานไม่ได้ตั้งตัวย่อไว้ จะใช้ค่ามาตรฐานตามประเภททะเบียน
 */
export function resolveWorkGroupPrefix(
  type: RecordType | string,
  workGroupPrefix?: string | null
): string {
  const trimmed = workGroupPrefix?.trim();
  if (trimmed) return trimmed;
  if (type === RecordType.PURCHASE || type === 'PURCHASE') return 'พด.';
  if (type === RecordType.HIRING || type === 'HIRING') return 'จง.';
  return 'อต.';
}

/**
 * ตรวจสอบว่ารายการทะเบียนนี้เข้าเงื่อนไขต้องออกเลขที่สั่งซื้อ/สั่งจ้าง/เลขอ้างอิง หรือไม่:
 * - ทะเบียนคุมอื่นๆ (OTHER): ออกเลขที่อ้างอิงให้ทันทีเสมอ ไม่ว่าจะมีจำนวนเงินหรือไม่ก็ตาม
 * - ทะเบียนคุมจัดซื้อ (PO) และจัดจ้าง (HO):
 *   - กรณีไม่ระบุจำนวนเงิน (null) -> ไม่ออกเลข (false)
 *   - กรณีจำนวนเงิน 0.00 บาท       -> ไม่ออกเลข (false)
 *   - กรณีจำนวนเงินตั้งแต่ 1 บาทขึ้นไป -> ออกเลขทันที (true)
 */
export function shouldIssueOfficialNumber(
  amount: number | null | undefined,
  type?: RecordType | string | null
): boolean {
  if (type === RecordType.OTHER || type === 'OTHER') {
    return true;
  }
  if (amount === null || amount === undefined) return false;
  const num = Number(amount);
  return !Number.isNaN(num) && num >= 1;
}

/**
 * แยกตัวเลขลำดับออกจากเลขที่สั่งซื้อ/สั่งจ้าง
 * เช่น "บท 45/2570" -> 45
 */
export function parseOfficialRunningNumber(
  officialNumber: string | null | undefined,
  wgPrefix?: string | null
): number {
  if (!officialNumber) return 0;
  let cleaned = toArabic(officialNumber.trim());
  if (wgPrefix && cleaned.startsWith(toArabic(wgPrefix.trim()))) {
    cleaned = cleaned.slice(toArabic(wgPrefix.trim()).length).trim();
  }
  const parts = cleaned.split('/');
  const firstPart = parts[0] || '';
  const match = firstPart.match(/(\d+)$/) || firstPart.match(/(\d+)/);
  if (!match) return 0;
  const num = parseInt(match[1], 10);
  return Number.isNaN(num) ? 0 : num;
}

/**
 * จัดรูปแบบเลขที่สั่งซื้อ / สั่งจ้าง / เลขอ้างอิง
 * เช่น `${prefix} ${seqNum}/${fiscalYearBE}` -> "บท 45/2570"
 */
export function formatOfficialNumber(
  type: RecordType | string,
  workGroupPrefix: string | null | undefined,
  seqNum: number,
  fiscalYearBE: number
): string {
  const prefix = resolveWorkGroupPrefix(type, workGroupPrefix);
  return `${prefix} ${seqNum}/${fiscalYearBE}`;
}

/**
 * แปลงจำนวนเงินตัวเลขให้เป็นตัวอักษรภาษาไทยตามหลักเกณฑ์ของกระทรวงการคลัง
 * - แยกความแตกต่างระหว่าง `null` ("ไม่ระบุจำนวนเงิน") และ `0` ("ศูนย์บาทถ้วน") อย่างชัดเจน
 * - รองรับหลักล้านซ้อนล้าน และเศษสตางค์ครบถ้วน
 */
export function thaiBahtText(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) {
    return 'ไม่ระบุจำนวนเงิน';
  }
  const num = Number(amount);
  if (Number.isNaN(num)) return 'ไม่ระบุจำนวนเงิน';
  if (num === 0) return 'ศูนย์บาทถ้วน';

  const numberText = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
  const positionText = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน', 'ล้าน'];

  const convertIntegerString = (intStr: string): string => {
    const clean = intStr.replace(/^0+/, '');
    if (!clean) return '';
    let result = '';
    const len = clean.length;
    for (let i = 0; i < len; i++) {
      const digit = parseInt(clean[i], 10);
      const pos = (len - i - 1) % 6;
      const isMillionBoundary = len - i - 1 > 0 && pos === 0;

      if (digit !== 0) {
        if (pos === 1 && digit === 1) {
          result += 'สิบ';
        } else if (pos === 1 && digit === 2) {
          result += 'ยี่สิบ';
        } else if (pos === 0 && digit === 1 && len > 1) {
          result += 'เอ็ด';
        } else {
          result += numberText[digit] + positionText[pos];
        }
      }
      if (isMillionBoundary) {
        result += 'ล้าน';
      }
    }
    return result;
  };

  const isNegative = num < 0;
  const absFixed = Math.abs(num).toFixed(2);
  const [bahtPart, satangPart] = absFixed.split('.');

  const bahtWords = convertIntegerString(bahtPart);
  const satangVal = parseInt(satangPart, 10);

  let fullText = isNegative ? 'ลบ' : '';
  if (bahtWords) {
    fullText += `${bahtWords}บาท`;
  }
  if (satangVal === 0) {
    fullText += bahtWords ? 'ถ้วน' : 'ศูนย์บาทถ้วน';
  } else {
    fullText += `${convertIntegerString(satangPart)}สตางค์`;
  }

  return fullText;
}
