const {
  queryReportSection,
  exportReportSectionCsv
} = require('../services/reportingService');

async function getSectionReport(req, res) {
  try {
    const result = await queryReportSection(req.params.section, {
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      from: req.query.from,
      to: req.query.to,
      batchId: req.query.batchId,
      subFilter: req.query.subFilter
    });
    return res.status(200).json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Report query error:', err.code || err.message);
    return res.status(status).json({ error: err.message || 'Failed to load report' });
  }
}

async function exportSectionReport(req, res) {
  try {
    const section = req.params.section;
    const csv = await exportReportSectionCsv(section, {
      search: req.query.search,
      from: req.query.from,
      to: req.query.to,
      batchId: req.query.batchId,
      subFilter: req.query.subFilter
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="report_${section}.csv"`);
    return res.status(200).send(csv);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Report export error:', err.code || err.message);
    return res.status(status).json({ error: err.message || 'Failed to export report' });
  }
}

module.exports = {
  getSectionReport,
  exportSectionReport
};
