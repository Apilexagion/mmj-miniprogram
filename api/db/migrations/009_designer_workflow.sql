-- 管理员开通设计师、私稿审核发布与公开署名；不回填历史作品归属/姓名，不修改既有公开引用CHECK。
-- DDL不是整体事务；仅在完整备份、维护停写及显式批准后由受控迁移器顺序执行，失败保留现场。
ALTER TABLE accounts
 MODIFY COLUMN role ENUM('customer','employee','admin','super_admin','designer') NOT NULL,
 DROP CHECK ck_accounts_identity,
 ADD CONSTRAINT ck_accounts_identity CHECK (
  (role='customer' AND wx_appid IS NOT NULL AND wx_openid IS NOT NULL AND login_name IS NULL AND password_hash IS NULL)
  OR (role IN ('employee','admin','super_admin','designer') AND wx_appid IS NULL AND wx_openid IS NULL AND login_name IS NOT NULL AND password_hash IS NOT NULL)
 );

ALTER TABLE design_plans
 ADD COLUMN owner_account_id BIGINT UNSIGNED NULL,
 ADD COLUMN designer_name VARCHAR(40) NULL,
 ADD KEY idx_design_plans_owner (owner_account_id,state,sort_order,id),
 ADD CONSTRAINT fk_design_plans_owner FOREIGN KEY (owner_account_id) REFERENCES accounts(id);

CREATE TABLE design_plan_drafts (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 owner_account_id BIGINT UNSIGNED NULL,
 plan_id BIGINT UNSIGNED NULL,
 payload JSON NOT NULL,
 state ENUM('draft','submitted','returned','published') NOT NULL DEFAULT 'draft',
 version INT UNSIGNED NOT NULL DEFAULT 1,
 base_plan_version INT UNSIGNED NULL,
 created_by BIGINT UNSIGNED NOT NULL,
 updated_by BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_design_draft_plan (plan_id),
 KEY idx_design_draft_owner_state (owner_account_id,state,updated_at,id),
 KEY idx_design_draft_creator (created_by),
 KEY idx_design_draft_updater (updated_by),
 CONSTRAINT fk_design_draft_owner FOREIGN KEY (owner_account_id) REFERENCES accounts(id),
 CONSTRAINT fk_design_draft_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
 CONSTRAINT fk_design_draft_creator FOREIGN KEY (created_by) REFERENCES accounts(id),
 CONSTRAINT fk_design_draft_updater FOREIGN KEY (updated_by) REFERENCES accounts(id),
 CONSTRAINT ck_design_draft_payload CHECK (JSON_TYPE(payload)='OBJECT'),
 CONSTRAINT ck_design_draft_version CHECK (version>0),
 CONSTRAINT ck_design_draft_base_version CHECK (base_plan_version IS NULL OR base_plan_version>0),
 CONSTRAINT ck_design_draft_plan_version CHECK ((plan_id IS NULL AND base_plan_version IS NULL) OR (plan_id IS NOT NULL AND base_plan_version IS NOT NULL)),
 CONSTRAINT ck_design_draft_published CHECK (state<>'published' OR plan_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE design_plan_submissions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 draft_id BIGINT UNSIGNED NOT NULL,
 draft_version INT UNSIGNED NOT NULL,
 base_plan_version INT UNSIGNED NULL,
 owner_account_id BIGINT UNSIGNED NULL,
 submitted_by BIGINT UNSIGNED NOT NULL,
 snapshot JSON NOT NULL,
 snapshot_hash BINARY(32) NOT NULL,
 state ENUM('pending','returned','approved') NOT NULL DEFAULT 'pending',
 version INT UNSIGNED NOT NULL DEFAULT 1,
 reviewed_by BIGINT UNSIGNED NULL,
 reviewed_at DATETIME(3) NULL,
 return_reason VARCHAR(1000) NULL,
 published_plan_id BIGINT UNSIGNED NULL,
 published_plan_version INT UNSIGNED NULL,
 pending_draft_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN state='pending' THEN draft_id ELSE NULL END) STORED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_design_submission_version (draft_id,draft_version),
 UNIQUE KEY uq_design_submission_pending (pending_draft_id),
 KEY idx_design_submission_state (state,created_at,id),
 KEY idx_design_submission_owner (owner_account_id,id),
 KEY idx_design_submission_submitter (submitted_by),
 KEY idx_design_submission_reviewer (reviewed_by),
 KEY idx_design_submission_published (published_plan_id),
 CONSTRAINT fk_design_submission_draft FOREIGN KEY (draft_id) REFERENCES design_plan_drafts(id),
 CONSTRAINT fk_design_submission_owner FOREIGN KEY (owner_account_id) REFERENCES accounts(id),
 CONSTRAINT fk_design_submission_submitter FOREIGN KEY (submitted_by) REFERENCES accounts(id),
 CONSTRAINT fk_design_submission_reviewer FOREIGN KEY (reviewed_by) REFERENCES accounts(id),
 CONSTRAINT fk_design_submission_published FOREIGN KEY (published_plan_id) REFERENCES design_plans(id),
 CONSTRAINT ck_design_submission_payload CHECK (JSON_TYPE(snapshot)='OBJECT'),
 CONSTRAINT ck_design_submission_version CHECK (version>0 AND draft_version>0 AND (base_plan_version IS NULL OR base_plan_version>0) AND (published_plan_version IS NULL OR published_plan_version>0)),
 CONSTRAINT ck_design_submission_review CHECK (
  (state='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND return_reason IS NULL AND published_plan_id IS NULL AND published_plan_version IS NULL)
  OR (state='returned' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND return_reason IS NOT NULL AND CHAR_LENGTH(TRIM(return_reason))>0 AND published_plan_id IS NULL AND published_plan_version IS NULL)
  OR (state='approved' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND return_reason IS NULL AND published_plan_id IS NOT NULL AND published_plan_version IS NOT NULL)
 )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE design_plan_work_refs (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 draft_id BIGINT UNSIGNED NULL,
 submission_id BIGINT UNSIGNED NULL,
 media_id BIGINT UNSIGNED NULL,
 material_id BIGINT UNSIGNED NULL,
 tag_id BIGINT UNSIGNED NULL,
 sort_order INT NOT NULL DEFAULT 0,
 is_cover BOOLEAN NOT NULL DEFAULT 0,
 UNIQUE KEY uq_design_work_draft_media (draft_id,media_id),
 UNIQUE KEY uq_design_work_draft_material (draft_id,material_id),
 UNIQUE KEY uq_design_work_draft_tag (draft_id,tag_id),
 UNIQUE KEY uq_design_work_submission_media (submission_id,media_id),
 UNIQUE KEY uq_design_work_submission_material (submission_id,material_id),
 UNIQUE KEY uq_design_work_submission_tag (submission_id,tag_id),
 KEY idx_design_work_draft_sort (draft_id,sort_order,id),
 KEY idx_design_work_submission_sort (submission_id,sort_order,id),
 KEY idx_design_work_media (media_id),
 KEY idx_design_work_material (material_id),
 KEY idx_design_work_tag (tag_id),
 CONSTRAINT fk_design_work_draft FOREIGN KEY (draft_id) REFERENCES design_plan_drafts(id),
 CONSTRAINT fk_design_work_submission FOREIGN KEY (submission_id) REFERENCES design_plan_submissions(id),
 CONSTRAINT fk_design_work_media FOREIGN KEY (media_id) REFERENCES media_files(id),
 CONSTRAINT fk_design_work_material FOREIGN KEY (material_id) REFERENCES materials(id),
 CONSTRAINT fk_design_work_tag FOREIGN KEY (tag_id) REFERENCES tags(id),
 CONSTRAINT ck_design_work_target CHECK ((draft_id IS NOT NULL)+(submission_id IS NOT NULL)=1),
 CONSTRAINT ck_design_work_resource CHECK ((media_id IS NOT NULL)+(material_id IS NOT NULL)+(tag_id IS NOT NULL)=1),
 CONSTRAINT ck_design_work_cover CHECK (is_cover IN (0,1) AND (is_cover=0 OR media_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
