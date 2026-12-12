-- ESA缓存管理独立表，不变更现有业务记录和资源可见性。
CREATE TABLE esa_cache_settings (
 id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 config JSON NOT NULL,
 credentials MEDIUMTEXT CHARACTER SET ascii COLLATE ascii_bin NULL,
 capabilities JSON NULL,
 updated_by BIGINT UNSIGNED NULL,
 worker_owner CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 lease_until DATETIME(3) NULL,
 last_request_at DATETIME(3) NULL,
 last_scan_at DATETIME(3) NULL,
 worker_error VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CONSTRAINT ck_esa_settings_id CHECK (id=1 AND version>0),
 CONSTRAINT fk_esa_settings_actor FOREIGN KEY (updated_by) REFERENCES accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE esa_cache_resources (
 id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 site_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 url VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 plan_id BIGINT UNSIGNED NOT NULL,
 media_id BIGINT UNSIGNED NOT NULL,
 variant VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 metadata JSON NOT NULL,
 active BOOLEAN NOT NULL DEFAULT 1,
 last_success_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 last_success_at DATETIME(3) NULL,
 scanned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 KEY idx_esa_resources_site (site_id,domain,active),
 KEY idx_esa_resources_plan (plan_id,active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE esa_cache_jobs (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 action ENUM('preload','purge') NOT NULL,
 scope ENUM('all','incremental','plan','resources') NOT NULL,
 source ENUM('manual','automatic') NOT NULL,
 site_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 settings_version INT UNSIGNED NOT NULL,
 dependency_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 created_by BIGINT UNSIGNED NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_esa_job_operation (operation_id),
 KEY idx_esa_jobs_created (created_at,id),
 CONSTRAINT fk_esa_job_actor FOREIGN KEY (created_by) REFERENCES accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE esa_cache_batches (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 state ENUM('submitting','submitted','succeeded','failed','unknown') NOT NULL,
 url_count INT UNSIGNED NOT NULL,
 provider_task_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
 provider_request_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
 error_code VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
 sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 next_poll_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 poll_attempts INT UNSIGNED NOT NULL DEFAULT 0,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 KEY idx_esa_batches_due (state,next_poll_at),
 CONSTRAINT fk_esa_batch_job FOREIGN KEY (job_id) REFERENCES esa_cache_jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE esa_cache_items (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 resource_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 url VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 state ENUM('queued','submitting','submitted','succeeded','failed','unknown','skipped') NOT NULL DEFAULT 'queued',
 batch_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 attempts INT UNSIGNED NOT NULL DEFAULT 0,
 provider_progress VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
 error_code VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
 error_message VARCHAR(255) NULL,
 next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_esa_job_resource (job_id,resource_id),
 KEY idx_esa_items_pending (state,next_attempt_at,id),
 KEY idx_esa_items_batch (batch_id,state),
 KEY idx_esa_items_quota (created_at,state),
 KEY idx_esa_items_resource (resource_id,state),
 CONSTRAINT fk_esa_item_job FOREIGN KEY (job_id) REFERENCES esa_cache_jobs(id),
 CONSTRAINT fk_esa_item_batch FOREIGN KEY (batch_id) REFERENCES esa_cache_batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE esa_cache_logs (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 level ENUM('info','warning','error') NOT NULL,
 code VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 message VARCHAR(255) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 KEY idx_esa_logs_job (job_id,id),
 CONSTRAINT fk_esa_log_job FOREIGN KEY (job_id) REFERENCES esa_cache_jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
