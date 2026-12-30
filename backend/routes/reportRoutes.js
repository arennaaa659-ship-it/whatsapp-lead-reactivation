const express = require('express');
const {
  getSectionReport,
  exportSectionReport
} = require('../controllers/reportsController');

const router = express.Router();

router.get('/:section/export', exportSectionReport);
router.get('/:section', getSectionReport);

module.exports = router;
