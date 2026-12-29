const express = require('express');
const {
  listLeads,
  addLead,
  triggerCampaign,
  resetLead
} = require('../controllers/leadsController');

const router = express.Router();

router.get('/', listLeads);
router.post('/', addLead);
router.post('/campaign', triggerCampaign);
router.post('/:id/reset', resetLead);

module.exports = router;
