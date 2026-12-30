const { pool } = require('../config/database');
const { buildCsv } = require('../utils/csvExport');

const VALID_SECTIONS = new Set([
  'all',
  'imported',
  'messages_sent',
  'replies',
  'interested_submitted',
  'converted',
  'opted_out'
]);

function parseDateBounds(fromRaw, toRaw) {
  const from = typeof fromRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw.trim())
    ? `${fromRaw.trim()} 00:00:00`
    : null;
  const to = typeof toRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(toRaw.trim())
    ? `${toRaw.trim()} 23:59:59`
    : null;
  return { from, to };
}

async function getSectionCounts() {
  const [[leadAgg]] = await pool.execute(`
    SELECT
      COUNT(*) AS all_count,
      SUM(CASE WHEN import_batch_id IS NOT NULL THEN 1 ELSE 0 END) AS imported_count,
      SUM(CASE WHEN status IN ('interested', 'submitted') THEN 1 ELSE 0 END) AS interested_submitted_count,
      SUM(CASE WHEN converted_at IS NOT NULL THEN 1 ELSE 0 END) AS converted_count,
      SUM(CASE WHEN status = 'opted_out' OR opted_in = FALSE THEN 1 ELSE 0 END) AS opted_out_count
    FROM leads
  `);

  const [[msgAgg]] = await pool.execute(`
    SELECT
      SUM(CASE WHEN direction = 'outbound' THEN 1 ELSE 0 END) AS messages_sent_count,
      SUM(CASE WHEN direction = 'inbound' THEN 1 ELSE 0 END) AS replies_count
    FROM message_log
  `);

  return {
    all: Number(leadAgg?.all_count || 0),
    imported: Number(leadAgg?.imported_count || 0),
    messages_sent: Number(msgAgg?.messages_sent_count || 0),
    replies: Number(msgAgg?.replies_count || 0),
    interested_submitted: Number(leadAgg?.interested_submitted_count || 0),
    converted: Number(leadAgg?.converted_count || 0),
    opted_out: Number(leadAgg?.opted_out_count || 0)
  };
}

function buildSectionQuery(section, filters = {}) {
  const search = typeof filters.search === 'string' ? filters.search.trim() : '';
  const { from, to } = parseDateBounds(filters.from, filters.to);
  const batchId = Number.parseInt(filters.batchId, 10);
  const subFilter = typeof filters.subFilter === 'string' ? filters.subFilter.trim() : '';
  const where = [];
  const params = [];

  if (section === 'messages_sent') {
    where.push("ml.direction = 'outbound'");
    if (subFilter && ['sent', 'delivered', 'read', 'failed', 'queued'].includes(subFilter)) {
      where.push('ml.delivery_status = ?');
      params.push(subFilter);
    }
    if (search) {
      where.push('(l.name LIKE ? OR l.phone LIKE ? OR ml.error_message LIKE ? OR ml.error_code LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    if (from) {
      where.push('ml.created_at >= ?');
      params.push(from);
    }
    if (to) {
      where.push('ml.created_at <= ?');
      params.push(to);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    return {
      countSql: `SELECT COUNT(*) AS total FROM message_log ml LEFT JOIN leads l ON l.id = ml.lead_id ${whereSql}`,
      dataSql: `
        SELECT
          ml.id,
          ml.lead_id,
          l.name AS lead_name,
          l.phone AS lead_phone,
          ml.wa_message_id,
          ml.message_type,
          ml.delivery_status,
          ml.error_code,
          ml.error_message,
          ml.created_at
        FROM message_log ml
        LEFT JOIN leads l ON l.id = ml.lead_id
        ${whereSql}
        ORDER BY ml.id DESC
      `,
      params
    };
  }

  if (section === 'replies') {
    where.push("ml.direction = 'inbound'");
    if (subFilter && ['yes', 'no', 'stop', 'flow', 'other'].includes(subFilter)) {
      where.push('ml.reply_category = ?');
      params.push(subFilter);
    }
    if (search) {
      where.push('(l.name LIKE ? OR l.phone LIKE ? OR ml.reply_text LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like);
    }
    if (from) {
      where.push('ml.created_at >= ?');
      params.push(from);
    }
    if (to) {
      where.push('ml.created_at <= ?');
      params.push(to);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    return {
      countSql: `SELECT COUNT(*) AS total FROM message_log ml LEFT JOIN leads l ON l.id = ml.lead_id ${whereSql}`,
      dataSql: `
        SELECT
          ml.id,
          ml.lead_id,
          l.name AS lead_name,
          l.phone AS lead_phone,
          l.status AS lead_status,
          ml.message_type,
          ml.reply_category,
          ml.reply_text,
          ml.created_at
        FROM message_log ml
        LEFT JOIN leads l ON l.id = ml.lead_id
        ${whereSql}
        ORDER BY ml.id DESC
      `,
      params
    };
  }

  // Lead-based sections: all, imported, interested_submitted, converted, opted_out
  let dateColumn = 'l.created_at';
  if (section === 'imported') {
    where.push('l.import_batch_id IS NOT NULL');
    if (Number.isInteger(batchId) && batchId > 0) {
      where.push('l.import_batch_id = ?');
      params.push(batchId);
    }
  } else if (section === 'interested_submitted') {
    where.push("l.status IN ('interested', 'submitted')");
    dateColumn = 'l.updated_at';
  } else if (section === 'converted') {
    where.push('l.converted_at IS NOT NULL');
    dateColumn = 'l.converted_at';
  } else if (section === 'opted_out') {
    where.push("(l.status = 'opted_out' OR l.opted_in = FALSE)");
    dateColumn = 'l.updated_at';
  }

  if (section === 'all' && subFilter && ['pending', 'sent', 'interested', 'submitted', 'not_interested', 'opted_out'].includes(subFilter)) {
    where.push('l.status = ?');
    params.push(subFilter);
  }

  if (search) {
    where.push('(l.name LIKE ? OR l.phone LIKE ? OR COALESCE(l.email, "") LIKE ? OR COALESCE(l.source, "") LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }
  if (from) {
    where.push(`${dateColumn} >= ?`);
    params.push(from);
  }
  if (to) {
    where.push(`${dateColumn} <= ?`);
    params.push(to);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return {
    countSql: `SELECT COUNT(*) AS total FROM leads l ${whereSql}`,
    dataSql: `
      SELECT
        l.id,
        l.name,
        l.phone,
        l.email,
        l.source,
        l.segment,
        l.opted_in,
        l.status,
        l.import_batch_id,
        ib.filename AS import_filename,
        l.converted_at,
        l.converted_note,
        cu.username AS converted_by_username,
        l.created_at,
        l.updated_at,
        GROUP_CONCAT(DISTINCT COALESCE(pc.name COLLATE utf8mb4_unicode_ci, lc.category) ORDER BY lc.category SEPARATOR ', ') AS categories_display,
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
      LEFT JOIN import_batches ib ON ib.id = l.import_batch_id
      LEFT JOIN users cu ON cu.id = l.converted_by
      LEFT JOIN lead_categories lc ON lc.lead_id = l.id
      LEFT JOIN product_categories pc ON pc.code COLLATE utf8mb4_unicode_ci = lc.category
      ${whereSql}
      GROUP BY
        l.id, l.name, l.phone, l.email, l.source, l.segment, l.opted_in, l.status,
        l.import_batch_id, ib.filename, l.converted_at, l.converted_note,
        cu.username, l.created_at, l.updated_at
      ORDER BY l.id DESC
    `,
    params
  };
}

async function queryReportSection(section, filters = {}) {
  if (!VALID_SECTIONS.has(section)) {
    const err = new Error('Invalid report section');
    err.status = 400;
    throw err;
  }

  const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const { countSql, dataSql, params } = buildSectionQuery(section, filters);
  const [countRows] = await pool.execute(countSql, params);
  const total = Number(countRows[0]?.total || 0);
  const [rows] = await pool.execute(`${dataSql} LIMIT ${limit} OFFSET ${offset}`, params);
  const sectionCounts = await getSectionCounts();

  return {
    section,
    rows,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    },
    sectionCounts
  };
}

async function exportReportSectionCsv(section, filters = {}) {
  if (!VALID_SECTIONS.has(section)) {
    const err = new Error('Invalid report section');
    err.status = 400;
    throw err;
  }

  const { dataSql, params } = buildSectionQuery(section, filters);
  const [rows] = await pool.execute(dataSql, params);

  if (section === 'messages_sent') {
    return buildCsv(
      ['ID', 'Lead Name', 'Phone', 'Message ID', 'Type', 'Delivery Status', 'Error Code', 'Error Message', 'Sent At'],
      rows.map((r) => [
        r.id,
        r.lead_name || '',
        r.lead_phone || '',
        r.wa_message_id,
        r.message_type,
        r.delivery_status,
        r.error_code || '',
        r.error_message || '',
        r.created_at ? new Date(r.created_at).toISOString() : ''
      ])
    );
  }

  if (section === 'replies') {
    return buildCsv(
      ['ID', 'Lead Name', 'Phone', 'Lead Status', 'Message Type', 'Reply Category', 'Reply Text', 'Received At'],
      rows.map((r) => [
        r.id,
        r.lead_name || '',
        r.lead_phone || '',
        r.lead_status || '',
        r.message_type,
        r.reply_category || 'other',
        r.reply_text || '',
        r.created_at ? new Date(r.created_at).toISOString() : ''
      ])
    );
  }

  return buildCsv(
    ['ID', 'Name', 'Phone', 'Email', 'Source', 'Segment', 'Status', 'Opted In', 'Categories', 'Delivery Status', 'Error', 'Import Batch', 'Converted At', 'Converted By', 'Conversion Note', 'Created At'],
    rows.map((r) => [
      r.id,
      r.name,
      r.phone,
      r.email || '',
      r.source || '',
      r.segment || '',
      r.status,
      r.opted_in ? 'Yes' : 'No',
      r.categories_display || '',
      r.delivery_status || '',
      [r.error_code, r.error_message].filter(Boolean).join(' '),
      r.import_filename || '',
      r.converted_at ? new Date(r.converted_at).toISOString() : '',
      r.converted_by_username || '',
      r.converted_note || '',
      r.created_at ? new Date(r.created_at).toISOString() : ''
    ])
  );
}

module.exports = {
  VALID_SECTIONS,
  getSectionCounts,
  queryReportSection,
  exportReportSectionCsv
};
