const crypto = require('crypto');
const path = require('path');
const { Readable } = require('stream');
const ExcelJS = require('exceljs');
const { pool } = require('../config/database');

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ROWS = 2000;
const PREVIEW_TTL_MS = 30 * 60 * 1000; // 30 minutes
const VALID_SEGMENTS = new Set(['hot', 'warm', 'cold', 'dormant', 'lost']);

const stagedPreviews = new Map();

function cleanupExpiredPreviews() {
  const now = Date.now();
  for (const [token, entry] of stagedPreviews.entries()) {
    if (now > entry.expiresAt) {
      stagedPreviews.delete(token);
    }
  }
}

function cellToString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.text !== undefined) return String(val.text).trim();
    if (Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || '').join('').trim();
    }
    if (val.result !== undefined) return String(val.result).trim();
  }
  return String(val).trim();
}

/**
 * Normalizes phone numbers from Excel/CSV:
 * - 10-digit Indian numbers get '91' prepended.
 * - 11-15 digit numbers are kept as digits.
 * - Invalid formats are rejected with a reason.
 */
function normalizeImportPhone(raw) {
  const str = cellToString(raw);
  if (!str) {
    return { valid: false, phone: '', reason: 'Phone is required' };
  }
  const cleaned = str.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(cleaned)) {
    return { valid: false, phone: '', reason: 'Phone contains non-numeric characters' };
  }
  if (cleaned.length === 10) {
    return { valid: true, phone: `91${cleaned}`, reason: null };
  }
  if (cleaned.length >= 11 && cleaned.length <= 15) {
    return { valid: true, phone: cleaned, reason: null };
  }
  return {
    valid: false,
    phone: '',
    reason: 'Phone must be a 10-digit Indian number or 11-15 digit international number'
  };
}

function parseOptedIn(raw) {
  const str = cellToString(raw).toLowerCase();
  if (!str) return { valid: true, optedIn: false };
  if (str === 'yes' || str === 'y' || str === 'true' || str === '1') {
    return { valid: true, optedIn: true };
  }
  if (str === 'no' || str === 'n' || str === 'false' || str === '0') {
    return { valid: true, optedIn: false };
  }
  return { valid: false, optedIn: false, reason: 'opted_in must be yes, no, or blank' };
}

function validateEmail(raw) {
  const str = cellToString(raw);
  if (!str) return { valid: true, email: null };
  if (str.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
    return { valid: false, email: null, reason: 'Invalid email address' };
  }
  return { valid: true, email: str };
}

async function parseSpreadsheetBuffer(buffer, originalname) {
  const ext = path.extname(originalname || '').toLowerCase();
  if (ext !== '.xlsx' && ext !== '.csv') {
    const err = new Error('Only .xlsx and .csv files are supported');
    err.status = 400;
    throw err;
  }

  const workbook = new ExcelJS.Workbook();
  let worksheet;
  if (ext === '.xlsx') {
    await workbook.xlsx.load(buffer);
    worksheet = workbook.worksheets[0];
  } else {
    worksheet = await workbook.csv.read(Readable.from(buffer));
  }

  if (!worksheet || worksheet.rowCount < 1) {
    const err = new Error('Spreadsheet is empty');
    err.status = 400;
    throw err;
  }

  const headerRow = worksheet.getRow(1);
  const colMap = {};
  headerRow.eachCell((cell, colNumber) => {
    const key = cellToString(cell.value).toLowerCase().replace(/\s+/g, '_');
    if (key) colMap[key] = colNumber;
  });

  if (!colMap.name || !colMap.phone) {
    const err = new Error('Spreadsheet must include "name" and "phone" columns');
    err.status = 400;
    throw err;
  }

  const rawRows = [];
  for (let r = 2; r <= worksheet.rowCount; r += 1) {
    const row = worksheet.getRow(r);
    const name = cellToString(row.getCell(colMap.name).value);
    const phone = cellToString(row.getCell(colMap.phone).value);
    const email = colMap.email ? cellToString(row.getCell(colMap.email).value) : '';
    const source = colMap.source ? cellToString(row.getCell(colMap.source).value) : '';
    const segment = colMap.segment ? cellToString(row.getCell(colMap.segment).value) : '';
    const optedIn = colMap.opted_in ? cellToString(row.getCell(colMap.opted_in).value) : '';

    if (!name && !phone && !email && !source && !segment && !optedIn) {
      continue;
    }

    rawRows.push({
      rowNumber: r,
      name,
      phone,
      email,
      source,
      segment,
      optedIn
    });

    if (rawRows.length > MAX_IMPORT_ROWS) {
      const err = new Error(`File exceeds the maximum limit of ${MAX_IMPORT_ROWS} data rows`);
      err.status = 400;
      throw err;
    }
  }

  if (rawRows.length === 0) {
    const err = new Error('No data rows found in spreadsheet');
    err.status = 400;
    throw err;
  }

  return rawRows;
}

async function previewImport({ buffer, originalname, size, userId }) {
  cleanupExpiredPreviews();

  const rawRows = await parseSpreadsheetBuffer(buffer, originalname);
  const candidatePhones = [];
  const prelimRows = rawRows.map((r) => {
    const reasons = [];
    if (!r.name || r.name.length > 150) {
      reasons.push(!r.name ? 'Name is required' : 'Name exceeds 150 characters');
    }

    const phoneRes = normalizeImportPhone(r.phone);
    if (!phoneRes.valid) reasons.push(phoneRes.reason);

    const emailRes = validateEmail(r.email);
    if (!emailRes.valid) reasons.push(emailRes.reason);

    const optRes = parseOptedIn(r.optedIn);
    if (!optRes.valid) reasons.push(optRes.reason);

    const segRaw = r.segment ? r.segment.toLowerCase() : 'dormant';
    const segmentValid = VALID_SEGMENTS.has(segRaw);
    if (!segmentValid) {
      reasons.push('segment must be one of: hot, warm, cold, dormant, lost');
    }

    if (r.source && r.source.length > 100) {
      reasons.push('source exceeds 100 characters');
    }

    if (phoneRes.valid) {
      candidatePhones.push(phoneRes.phone);
    }

    return {
      rowNumber: r.rowNumber,
      rawName: r.name,
      rawPhone: r.phone,
      normalizedPhone: phoneRes.phone,
      email: emailRes.email,
      source: r.source || null,
      segment: segmentValid ? segRaw : 'dormant',
      optedIn: optRes.optedIn,
      invalidReasons: reasons
    };
  });

  const existingByPhone = new Map();
  if (candidatePhones.length > 0) {
    const uniquePhones = Array.from(new Set(candidatePhones));
    const placeholders = uniquePhones.map(() => '?').join(',');
    const [existingRows] = await pool.execute(
      `SELECT id, phone, status, opted_in FROM leads WHERE phone IN (${placeholders})`,
      uniquePhones
    );
    for (const row of existingRows) {
      existingByPhone.set(row.phone, row);
    }
  }

  const seenInFile = new Map();
  let newCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  const classifiedRows = prelimRows.map((row) => {
    if (row.invalidReasons.length > 0) {
      invalidCount += 1;
      return {
        ...row,
        classification: 'invalid',
        reason: row.invalidReasons.join('; ')
      };
    }

    const existingDb = existingByPhone.get(row.normalizedPhone);
    if (existingDb) {
      duplicateCount += 1;
      const stopNote =
        existingDb.status === 'opted_out' || !Boolean(existingDb.opted_in)
          ? ' (STOP/opted-out lead preserved)'
          : '';
      return {
        ...row,
        classification: 'duplicate',
        reason: `Already exists in database (status=${existingDb.status})${stopNote}`
      };
    }

    if (seenInFile.has(row.normalizedPhone)) {
      duplicateCount += 1;
      return {
        ...row,
        classification: 'duplicate',
        reason: `Duplicate phone in file (first seen at row ${seenInFile.get(row.normalizedPhone)})`
      };
    }

    seenInFile.set(row.normalizedPhone, row.rowNumber);
    newCount += 1;
    return {
      ...row,
      classification: 'new',
      reason: 'Ready to import'
    };
  });

  const previewToken = crypto.randomBytes(24).toString('hex');
  stagedPreviews.set(previewToken, {
    userId,
    filename: originalname,
    fileSizeBytes: size,
    rows: classifiedRows,
    expiresAt: Date.now() + PREVIEW_TTL_MS
  });

  return {
    previewToken,
    filename: originalname,
    fileSizeBytes: size,
    summary: {
      totalRows: classifiedRows.length,
      newCount,
      duplicateCount,
      invalidCount
    },
    rows: classifiedRows
  };
}

async function confirmImport({ previewToken, userId }) {
  cleanupExpiredPreviews();
  const staged = stagedPreviews.get(previewToken);
  if (!staged || staged.userId !== userId) {
    const err = new Error('Import preview expired or not found; please upload the file again');
    err.status = 400;
    throw err;
  }
  stagedPreviews.delete(previewToken);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [batchRes] = await conn.execute(
      `INSERT INTO import_batches
        (filename, file_size_bytes, uploaded_by, total_rows, new_count, duplicate_count, invalid_count, imported_count, skipped_count)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0)`,
      [staged.filename, staged.fileSizeBytes, userId, staged.rows.length]
    );
    const batchId = batchRes.insertId;

    let importedCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;
    let skippedCount = 0;

    for (const row of staged.rows) {
      if (row.classification === 'invalid') {
        invalidCount += 1;
        skippedCount += 1;
        await conn.execute(
          `INSERT INTO import_batch_rows
            (batch_id, excel_row_num, raw_name, raw_phone, normalized_phone, outcome, reason)
           VALUES (?, ?, ?, ?, ?, 'invalid', ?)`,
          [batchId, row.rowNumber, row.rawName, row.rawPhone, row.normalizedPhone || null, row.reason]
        );
        continue;
      }

      if (row.classification === 'duplicate') {
        duplicateCount += 1;
        skippedCount += 1;
        await conn.execute(
          `INSERT INTO import_batch_rows
            (batch_id, excel_row_num, raw_name, raw_phone, normalized_phone, outcome, reason)
           VALUES (?, ?, ?, ?, ?, 'duplicate', ?)`,
          [batchId, row.rowNumber, row.rawName, row.rawPhone, row.normalizedPhone, row.reason]
        );
        continue;
      }

      // Re-check database inside transaction to never overwrite existing/STOP leads
      const [existingRows] = await conn.execute(
        'SELECT id, status FROM leads WHERE phone = ? LIMIT 1',
        [row.normalizedPhone]
      );
      if (existingRows.length > 0) {
        duplicateCount += 1;
        skippedCount += 1;
        await conn.execute(
          `INSERT INTO import_batch_rows
            (batch_id, excel_row_num, raw_name, raw_phone, normalized_phone, outcome, reason)
           VALUES (?, ?, ?, ?, ?, 'duplicate', ?)`,
          [
            batchId,
            row.rowNumber,
            row.rawName,
            row.rawPhone,
            row.normalizedPhone,
            `Already exists in database (status=${existingRows[0].status})`
          ]
        );
        continue;
      }

      await conn.execute(
        `INSERT INTO leads
          (name, phone, email, source, segment, opted_in, status, import_batch_id, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [
          row.rawName,
          row.normalizedPhone,
          row.email,
          row.source,
          row.segment,
          row.optedIn ? 1 : 0,
          batchId,
          userId,
          userId
        ]
      );

      importedCount += 1;
      await conn.execute(
        `INSERT INTO import_batch_rows
          (batch_id, excel_row_num, raw_name, raw_phone, normalized_phone, outcome, reason)
         VALUES (?, ?, ?, ?, ?, 'imported', 'Imported')`,
        [batchId, row.rowNumber, row.rawName, row.rawPhone, row.normalizedPhone]
      );
    }

    await conn.execute(
      `UPDATE import_batches
       SET new_count = ?, duplicate_count = ?, invalid_count = ?, imported_count = ?, skipped_count = ?
       WHERE id = ?`,
      [importedCount, duplicateCount, invalidCount, importedCount, skippedCount, batchId]
    );

    await conn.commit();
    return {
      batchId,
      filename: staged.filename,
      summary: {
        totalRows: staged.rows.length,
        importedCount,
        duplicateCount,
        invalidCount,
        skippedCount
      }
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function buildSampleTemplateBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Leads');
  sheet.addRow(['name', 'phone', 'email', 'source', 'segment', 'opted_in']);
  sheet.addRow(['Aarav Sharma', '9876543210', 'aarav@example.com', 'Website', 'warm', 'yes']);
  sheet.addRow(['Priya Nair', '919876543211', 'priya@example.com', 'Referral', 'hot', 'no']);
  return workbook.xlsx.writeBuffer();
}

module.exports = {
  MAX_FILE_SIZE_BYTES,
  MAX_IMPORT_ROWS,
  normalizeImportPhone,
  parseOptedIn,
  previewImport,
  confirmImport,
  buildSampleTemplateBuffer
};
