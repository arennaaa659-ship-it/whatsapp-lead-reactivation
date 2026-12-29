USE wp_lead_reactivation;

ALTER TABLE leads
  ADD COLUMN claim_token VARCHAR(64) NULL AFTER flow_token,
  ADD INDEX idx_leads_claim_token (claim_token);

ALTER TABLE message_log
  ADD COLUMN error_code VARCHAR(64) NULL AFTER delivery_status,
  ADD COLUMN processed_at TIMESTAMP NULL AFTER error_message;
