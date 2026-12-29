CREATE DATABASE IF NOT EXISTS wp_lead_reactivation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE wp_lead_reactivation;

CREATE TABLE IF NOT EXISTS leads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  opted_in BOOLEAN NOT NULL DEFAULT TRUE,
  status ENUM('pending', 'sent', 'interested', 'submitted', 'not_interested', 'opted_out') NOT NULL DEFAULT 'pending',
  flow_token VARCHAR(128) NULL,
  claim_token VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_leads_phone (phone),
  INDEX idx_leads_status_opted_in (status, opted_in),
  INDEX idx_leads_claim_token (claim_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lead_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NOT NULL,
  category VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lead_categories_lead_category (lead_id, category),
  CONSTRAINT fk_lead_categories_lead
    FOREIGN KEY (lead_id) REFERENCES leads (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NULL,
  wa_message_id VARCHAR(191) NOT NULL,
  direction ENUM('outbound', 'inbound') NOT NULL,
  message_type VARCHAR(50) NOT NULL,
  delivery_status ENUM('queued', 'sent', 'delivered', 'read', 'failed', 'received') NOT NULL DEFAULT 'queued',
  error_code VARCHAR(64) NULL,
  error_message TEXT NULL,
  processed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_message_log_wa_message_id (wa_message_id),
  INDEX idx_message_log_lead_id (lead_id),
  INDEX idx_message_log_delivery_status (delivery_status),
  CONSTRAINT fk_message_log_lead
    FOREIGN KEY (lead_id) REFERENCES leads (id)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
