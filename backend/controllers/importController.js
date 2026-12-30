const multer = require('multer');
const { pool } = require('../config/database');
const { buildCsv } = require('../utils/csvExport');
const {
  MAX_FILE_SIZE_BYTES,
  previewImport,
  confirmImport,
  buildSampleTemplateBuffer
} = require('../services/importService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1
  }
});

function handleUploadMiddleware(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          error: `File too large. Maximum allowed size is ${Math.floor(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB`
        });
      }
      return res.status(400).json({ error: err.message || 'File upload failed' });
    }
    return next();
  });
}

async function downloadTemplate(_req, res) {
  try {
    const buffer = await buildSampleTemplateBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="lead_import_template.xlsx"');
    return res.status(200).send(Buffer.from(buffer));
  } catch (err) {
    console.error('Template download error:', err.message);
    return res.status(500).json({ error: 'Failed to generate template' });
  }
}

async function previewUpload(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please select an .xlsx or .csv file to upload' });
    }
    const result = await previewImport({
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      size: req.file.size,
      userId: req.session?.userId || null
    });
    return res.status(200).json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Import preview error:', err.code || err.message);
    return res.status(status).json({ error: err.message || 'Failed to preview import' });
  }
}

async function confirmUpload(req, res) {
  try {
    const previewToken = typeof req.body?.previewToken === 'string' ? req.body.previewToken.trim() : '';
    if (!previewToken) {
      return res.status(400).json({ error: 'previewToken is required' });
    }
    const result = await confirmImport({
      previewToken,
      userId: req.session?.userId || null
    });
    return res.status(200).json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Import confirm error:', err.code || err.message);
    return res.status(status).json({ error: err.message || 'Failed to save import' });
  }
}

async function listBatches(_req, res) {
  try {
    const [rows] = await pool.execute(
      `SELECT
         b.id,
         b.filename,
         b.file_size_bytes,
         b.total_rows,
         b.new_count,
         b.duplicate_count,
         b.invalid_count,
         b.imported_count,
         b.skipped_count,
         b.created_on,
         u.username AS uploaded_by_username
       FROM import_batches b
       LEFT JOIN users u ON u.id = b.uploaded_by
       ORDER BY b.id DESC
       LIMIT 100`
    );
    return res.status(200).json({ batches: rows });
  } catch (err) {
    console.error('List import batches error:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to load import history' });
  }
}

async function downloadBatchErrors(req, res) {
  const batchId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(batchId) || batchId <= 0) {
    return res.status(400).json({ error: 'Invalid batch ID' });
  }

  try {
    const [batches] = await pool.execute(
      'SELECT id, filename FROM import_batches WHERE id = ? LIMIT 1',
      [batchId]
    );
    if (batches.length === 0) {
      return res.status(404).json({ error: 'Import batch not found' });
    }

    const [rows] = await pool.execute(
      `SELECT excel_row_num, raw_name, raw_phone, normalized_phone, outcome, reason
       FROM import_batch_rows
       WHERE batch_id = ? AND outcome <> 'imported'
       ORDER BY excel_row_num ASC`,
      [batchId]
    );

    const csv = buildCsv(
      ['Row', 'Name', 'Raw Phone', 'Normalized Phone', 'Outcome', 'Reason'],
      rows.map((r) => [
        r.excel_row_num,
        r.raw_name || '',
        r.raw_phone || '',
        r.normalized_phone || '',
        r.outcome,
        r.reason || ''
      ])
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="import_batch_${batchId}_errors.csv"`
    );
    return res.status(200).send(csv);
  } catch (err) {
    console.error('Batch error report error:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to generate error report' });
  }
}

module.exports = {
  handleUploadMiddleware,
  downloadTemplate,
  previewUpload,
  confirmUpload,
  listBatches,
  downloadBatchErrors
};
