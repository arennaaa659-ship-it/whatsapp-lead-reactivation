USE wp_lead_reactivation;

ALTER TABLE leads
  MODIFY COLUMN status ENUM(
    'pending',
    'sent',
    'interested',
    'submitted',
    'not_interested',
    'opted_out'
  ) NOT NULL DEFAULT 'pending',
  ADD COLUMN flow_token VARCHAR(128) NULL AFTER status;
