const { pool } = require('../config/database');
const { sendReactivationCampaign } = require('../services/campaignService');
const { isDryRun } = require('../services/whatsappService');

const VALID_STATUSES = new Set([
  'pending',
  'sent',
  'interested',
  'submitted',
  'not_interested',
  'opted_out'
]);

function normalizePhone(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^\d]/g, '');
}

async function listLeads(req, res) {
  try {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;

    if (statusParam && !VALID_STATUSES.has(statusParam)) {
      return res.status(400).json({ error: 'Invalid status filter' });
    }

    const whereClauses = [];
    const params = [];

    if (statusParam) {
      whereClauses.push('l.status = ?');
      params.push(statusParam);
    }

    if (searchParam) {
      whereClauses.push('(l.name LIKE ? OR l.phone LIKE ?)');
      const likeTerm = `%${searchParam}%`;
      params.push(likeTerm, likeTerm);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS total FROM leads l ${whereSql}`,
      params
    );
    const total = Number(countRows[0]?.total || 0);

    const [leadRows] = await pool.execute(
      `SELECT
         l.id,
         l.name,
         l.phone,
         l.opted_in,
         l.status,
         l.created_at,
         l.updated_at,
         GROUP_CONCAT(DISTINCT lc.category ORDER BY lc.category SEPARATOR ',') AS categories_csv,
         (
           SELECT ml.delivery_status
           FROM message_log ml
           WHERE ml.lead_id = l.id AND ml.direction = 'outbound'
           ORDER BY ml.id DESC
           LIMIT 1
         ) AS delivery_status,
         (
           SELECT ml.error_code
           FROM message_log ml
           WHERE ml.lead_id = l.id AND ml.direction = 'outbound'
           ORDER BY ml.id DESC
           LIMIT 1
         ) AS error_code,
         (
           SELECT ml.error_message
           FROM message_log ml
           WHERE ml.lead_id = l.id AND ml.direction = 'outbound'
           ORDER BY ml.id DESC
           LIMIT 1
         ) AS error_message
       FROM leads l
       LEFT JOIN lead_categories lc ON lc.lead_id = l.id
       ${whereSql}
       GROUP BY l.id, l.name, l.phone, l.opted_in, l.status, l.created_at, l.updated_at
       ORDER BY l.id DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    const [statusCountRows] = await pool.execute(
      `SELECT status, COUNT(*) AS cnt FROM leads GROUP BY status`
    );

    const counts = {
      total: 0,
      pending: 0,
      sent: 0,
      interested: 0,
      submitted: 0,
      not_interested: 0,
      opted_out: 0
    };
    for (const row of statusCountRows) {
      const cnt = Number(row.cnt || 0);
      counts.total += cnt;
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) {
        counts[row.status] = cnt;
      }
    }

    const [eligibleRows] = await pool.execute(
      `SELECT COUNT(*) AS cnt
       FROM leads
       WHERE status = 'pending' AND opted_in = TRUE AND claim_token IS NULL`
    );

    const leads = leadRows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      opted_in: Boolean(row.opted_in),
      status: row.status,
      categories: row.categories_csv ? row.categories_csv.split(',') : [],
      delivery_status: row.delivery_status || null,
      error_code: row.error_code || null,
      error_message: row.error_message || null,
      created_at: row.created_at,
      updated_at: row.updated_at
    }));

    return res.status(200).json({
      leads,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      counts,
      eligibleForCampaign: Number(eligibleRows[0]?.cnt || 0),
      dryRun: isDryRun()
    });
  } catch (err) {
    console.error('Error listing leads:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to load leads' });
  }
}

async function addLead(req, res) {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const phone = normalizePhone(req.body?.phone);

    if (!rawName || rawName.length > 150) {
      return res.status(400).json({ error: 'Name is required (max 150 characters)' });
    }
    if (!/^\d{8,15}$/.test(phone)) {
      return res.status(400).json({ error: 'Phone number must contain 8 to 15 digits' });
    }

    const userId = req.session?.userId || null;
    const [result] = await pool.execute(
      `INSERT INTO leads (name, phone, opted_in, status, created_by, updated_by)
       VALUES (?, ?, TRUE, 'pending', ?, ?)`,
      [rawName, phone, userId, userId]
    );

    return res.status(201).json({
      id: result.insertId,
      name: rawName,
      phone,
      opted_in: true,
      status: 'pending'
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'A lead with this phone number already exists' });
    }
    console.error('Error adding lead:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to add lead' });
  }
}

async function triggerCampaign(_req, res) {
  try {
    const result = await sendReactivationCampaign();
    return res.status(200).json({
      ...result,
      dryRun: isDryRun()
    });
  } catch (err) {
    console.error('Error running campaign:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to run campaign' });
  }
}

async function resetLead(req, res) {
  const leadId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(leadId) || leadId <= 0) {
    return res.status(400).json({ error: 'Invalid lead ID' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT id, status, opted_in FROM leads WHERE id = ? LIMIT 1 FOR UPDATE',
      [leadId]
    );

    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Lead not found' });
    }

    const lead = rows[0];
    if (lead.status === 'opted_out' || !Boolean(lead.opted_in)) {
      await conn.rollback();
      return res.status(403).json({
        error: 'Cannot reset an opted-out lead (STOP is permanent)'
      });
    }

    await conn.execute('DELETE FROM lead_categories WHERE lead_id = ?', [leadId]);
    await conn.execute(
      `UPDATE leads
       SET status = 'pending', flow_token = NULL, claim_token = NULL
       WHERE id = ? AND status <> 'opted_out' AND opted_in = TRUE`,
      [leadId]
    );

    await conn.commit();
    return res.status(200).json({ ok: true, id: leadId, status: 'pending' });
  } catch (err) {
    await conn.rollback();
    console.error('Error resetting lead:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to reset lead' });
  } finally {
    conn.release();
  }
}

async function convertLead(req, res) {
  const leadId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(leadId) || leadId <= 0) {
    return res.status(400).json({ error: 'Invalid lead ID' });
  }

  const rawDate = typeof req.body?.converted_at === 'string' ? req.body.converted_at.trim() : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

  if (note.length > 1000) {
    return res.status(400).json({ error: 'Conversion note must be 1000 characters or fewer' });
  }

  let convertedAtSql = null;
  if (rawDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      convertedAtSql = `${rawDate} 00:00:00`;
    } else {
      const parsed = new Date(rawDate);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: 'Invalid conversion date (use YYYY-MM-DD)' });
      }
      convertedAtSql = parsed.toISOString().slice(0, 19).replace('T', ' ');
    }
  } else {
    convertedAtSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
  }

  try {
    const userId = req.session?.userId || null;
    const [existing] = await pool.execute(
      'SELECT id, name FROM leads WHERE id = ? LIMIT 1',
      [leadId]
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    await pool.execute(
      `UPDATE leads
       SET converted_at = ?, converted_by = ?, converted_note = ?, updated_by = ?
       WHERE id = ?`,
      [convertedAtSql, userId, note || null, userId, leadId]
    );

    return res.status(200).json({
      ok: true,
      id: leadId,
      converted_at: convertedAtSql,
      converted_note: note || null
    });
  } catch (err) {
    console.error('Error converting lead:', err.code || err.message);
    return res.status(500).json({ error: 'Failed to mark lead as converted' });
  }
}

module.exports = {
  listLeads,
  addLead,
  triggerCampaign,
  resetLead,
  convertLead
};
