const express = require('express');
const {
  listLeads,
  addLead,
  triggerCampaign,
  resetLead,
  convertLead
} = require('../controllers/leadsController');
const {
  handleUploadMiddleware,
  downloadTemplate,
  previewUpload,
  confirmUpload,
  listBatches,
  downloadBatchErrors
} = require('../controllers/importController');

const router = express.Router();

router.get('/import/template', downloadTemplate);
router.post('/import/preview', handleUploadMiddleware, previewUpload);
router.post('/import/confirm', confirmUpload);
router.get('/import/batches', listBatches);
router.get('/import/batches/:id/errors', downloadBatchErrors);

router.get('/', listLeads);
router.post('/', addLead);
router.post('/campaign', triggerCampaign);
router.post('/:id/reset', resetLead);
router.post('/:id/convert', convertLead);

module.exports = router;
