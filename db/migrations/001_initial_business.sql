-- 依据第一阶段13号设计T01-T15。仅建表；不插入账号/演示业务数据，不删除任何对象。
-- 层级、角色授权、封面唯一性及可见性由后续API事务校验，不用跨表CHECK冒充。
CREATE TABLE accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  role ENUM('customer','employee','admin','super_admin') NOT NULL,
  status ENUM('active','disabled') NOT NULL DEFAULT 'active',
  wx_appid VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
  wx_openid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  login_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  password_hash VARCHAR(255) NULL,
  display_name VARCHAR(80) NOT NULL DEFAULT '',
  must_change_password BOOLEAN NOT NULL DEFAULT 0,
  failed_login_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_accounts_wx (wx_appid,wx_openid),
  UNIQUE KEY uq_accounts_login (login_name),
  KEY idx_accounts_role_status (role,status,id),
  CONSTRAINT ck_accounts_boolean CHECK (must_change_password IN (0,1)),
  CONSTRAINT ck_accounts_identity CHECK ((role='customer' AND wx_appid IS NOT NULL AND wx_openid IS NOT NULL AND login_name IS NULL AND password_hash IS NULL) OR (role IN ('employee','admin','super_admin') AND wx_appid IS NULL AND wx_openid IS NULL AND login_name IS NOT NULL AND password_hash IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE auth_sessions (
  token_hash BINARY(32) NOT NULL PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  channel ENUM('mini','web') NOT NULL,
  csrf_token BINARY(32) NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_sessions_account (account_id),
  KEY idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_account FOREIGN KEY (account_id) REFERENCES accounts(id),
  CONSTRAINT ck_sessions_csrf CHECK ((channel='web' AND csrf_token IS NOT NULL) OR (channel='mini' AND csrf_token IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE material_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NULL,
  parent_key BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(parent_id,0)) STORED,
  name VARCHAR(80) NOT NULL,
  filter_1_label VARCHAR(40) NULL,
  filter_2_label VARCHAR(40) NULL,
  enabled BOOLEAN NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_categories_parent_name (parent_key,name),
  KEY idx_categories_parent_sort (parent_id,sort_order,id),
  CONSTRAINT fk_categories_parent FOREIGN KEY (parent_id) REFERENCES material_categories(id),
  CONSTRAINT ck_categories_enabled CHECK (enabled IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE brands (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_brands_name (name),
  CONSTRAINT ck_brands_enabled CHECK (enabled IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE tags (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('label','scene','style') NOT NULL,
  name VARCHAR(80) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_tags_kind_name (kind,name),
  CONSTRAINT ck_tags_enabled CHECK (enabled IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE materials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  description TEXT NULL,
  state ENUM('normal','archived','deleted') NOT NULL DEFAULT 'normal',
  sort_order INT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  category_id BIGINT UNSIGNED NOT NULL,
  brand_id BIGINT UNSIGNED NULL,
  filter_1_value VARCHAR(100) NULL,
  filter_2_value VARCHAR(100) NULL,
  KEY idx_materials_category (category_id,state,sort_order,id),
  KEY idx_materials_brand (brand_id,state,sort_order,id),
  CONSTRAINT fk_materials_category FOREIGN KEY (category_id) REFERENCES material_categories(id),
  CONSTRAINT fk_materials_brand FOREIGN KEY (brand_id) REFERENCES brands(id),
  KEY idx_materials_state (state,sort_order,id),
  KEY idx_materials_creator (created_by),
  KEY idx_materials_updater (updated_by),
  CONSTRAINT fk_materials_creator FOREIGN KEY (created_by) REFERENCES accounts(id),
  CONSTRAINT fk_materials_updater FOREIGN KEY (updated_by) REFERENCES accounts(id),
  CONSTRAINT ck_materials_version CHECK (version>0),
  CONSTRAINT ck_materials_title CHECK (CHAR_LENGTH(TRIM(title))>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE design_plans (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  description TEXT NULL,
  state ENUM('normal','archived','deleted') NOT NULL DEFAULT 'normal',
  sort_order INT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_design_plans_state (state,sort_order,id),
  KEY idx_design_plans_creator (created_by),
  KEY idx_design_plans_updater (updated_by),
  CONSTRAINT fk_design_plans_creator FOREIGN KEY (created_by) REFERENCES accounts(id),
  CONSTRAINT fk_design_plans_updater FOREIGN KEY (updated_by) REFERENCES accounts(id),
  CONSTRAINT ck_design_plans_version CHECK (version>0),
  CONSTRAINT ck_design_plans_title CHECK (CHAR_LENGTH(TRIM(title))>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE renovation_cases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  description TEXT NULL,
  state ENUM('normal','archived','deleted') NOT NULL DEFAULT 'normal',
  sort_order INT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_renovation_cases_state (state,sort_order,id),
  KEY idx_renovation_cases_creator (created_by),
  KEY idx_renovation_cases_updater (updated_by),
  CONSTRAINT fk_renovation_cases_creator FOREIGN KEY (created_by) REFERENCES accounts(id),
  CONSTRAINT fk_renovation_cases_updater FOREIGN KEY (updated_by) REFERENCES accounts(id),
  CONSTRAINT ck_renovation_cases_version CHECK (version>0),
  CONSTRAINT ck_renovation_cases_title CHECK (CHAR_LENGTH(TRIM(title))>0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE content_tags (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tag_id BIGINT UNSIGNED NOT NULL,
  material_id BIGINT UNSIGNED NULL,
  plan_id BIGINT UNSIGNED NULL,
  case_id BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_content_tags_material (material_id,tag_id),
  UNIQUE KEY uq_content_tags_plan (plan_id,tag_id),
  UNIQUE KEY uq_content_tags_case (case_id,tag_id),
  KEY idx_content_tags_tag (tag_id),
  CONSTRAINT fk_content_tags_tag FOREIGN KEY (tag_id) REFERENCES tags(id),
  CONSTRAINT fk_content_tags_material FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_content_tags_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
  CONSTRAINT fk_content_tags_case FOREIGN KEY (case_id) REFERENCES renovation_cases(id),
  CONSTRAINT ck_content_tags_target CHECK ((material_id IS NOT NULL) + (plan_id IS NOT NULL) + (case_id IS NOT NULL) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE plan_materials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  plan_id BIGINT UNSIGNED NOT NULL,
  material_id BIGINT UNSIGNED NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_plan_materials_pair (plan_id,material_id),
  KEY idx_plan_materials_material (material_id),
  KEY idx_plan_materials_sort (plan_id,sort_order,id),
  CONSTRAINT fk_plan_materials_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
  CONSTRAINT fk_plan_materials_material FOREIGN KEY (material_id) REFERENCES materials(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE favorites (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  material_id BIGINT UNSIGNED NULL,
  plan_id BIGINT UNSIGNED NULL,
  case_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_favorites_material (account_id,material_id),
  UNIQUE KEY uq_favorites_plan (account_id,plan_id),
  UNIQUE KEY uq_favorites_case (account_id,case_id),
  KEY idx_favorites_account_time (account_id,created_at,id),
  KEY idx_favorites_material (material_id),
  KEY idx_favorites_plan (plan_id),
  KEY idx_favorites_case (case_id),
  CONSTRAINT fk_favorites_account FOREIGN KEY (account_id) REFERENCES accounts(id),
  CONSTRAINT fk_favorites_material FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_favorites_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
  CONSTRAINT fk_favorites_case FOREIGN KEY (case_id) REFERENCES renovation_cases(id),
  CONSTRAINT ck_favorites_target CHECK ((material_id IS NOT NULL) + (plan_id IS NOT NULL) + (case_id IS NOT NULL) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE media_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  storage_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  kind ENUM('image','video') NOT NULL,
  mime_type VARCHAR(64) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  video_codec VARCHAR(32) NULL,
  audio_codec VARCHAR(32) NULL,
  state ENUM('ready','deleted') NOT NULL DEFAULT 'ready',
  uploaded_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_media_storage (storage_key),
  KEY idx_media_kind_state (kind,state,id),
  KEY idx_media_uploader (uploaded_by),
  CONSTRAINT fk_media_uploader FOREIGN KEY (uploaded_by) REFERENCES accounts(id),
  CONSTRAINT ck_media_size CHECK (size_bytes>0 AND ((kind='image' AND size_bytes<=15000000) OR (kind='video' AND size_bytes<=200000000)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE home_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('banner','recommendation') NOT NULL,
  material_id BIGINT UNSIGNED NULL,
  plan_id BIGINT UNSIGNED NULL,
  case_id BIGINT UNSIGNED NULL,
  enabled BOOLEAN NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_home_kind_enabled_sort (kind,enabled,sort_order,id),
  KEY idx_home_material (material_id),
  KEY idx_home_plan (plan_id),
  KEY idx_home_case (case_id),
  CONSTRAINT fk_home_material FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_home_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
  CONSTRAINT fk_home_case FOREIGN KEY (case_id) REFERENCES renovation_cases(id),
  CONSTRAINT ck_home_enabled CHECK (enabled IN (0,1)),
  CONSTRAINT ck_home_target CHECK ((material_id IS NOT NULL) + (plan_id IS NOT NULL) + (case_id IS NOT NULL) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE media_refs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  media_id BIGINT UNSIGNED NOT NULL,
  material_id BIGINT UNSIGNED NULL,
  plan_id BIGINT UNSIGNED NULL,
  case_id BIGINT UNSIGNED NULL,
  home_item_id BIGINT UNSIGNED NULL,
  is_cover BOOLEAN NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_media_refs_material (media_id,material_id),
  UNIQUE KEY uq_media_refs_plan (media_id,plan_id),
  UNIQUE KEY uq_media_refs_case (media_id,case_id),
  UNIQUE KEY uq_media_refs_home (media_id,home_item_id),
  KEY idx_media_refs_material_sort (material_id,sort_order,id),
  KEY idx_media_refs_plan_sort (plan_id,sort_order,id),
  KEY idx_media_refs_case_sort (case_id,sort_order,id),
  KEY idx_media_refs_home_sort (home_item_id,sort_order,id),
  CONSTRAINT fk_media_refs_file FOREIGN KEY (media_id) REFERENCES media_files(id),
  CONSTRAINT fk_media_refs_material FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_media_refs_plan FOREIGN KEY (plan_id) REFERENCES design_plans(id),
  CONSTRAINT fk_media_refs_case FOREIGN KEY (case_id) REFERENCES renovation_cases(id),
  CONSTRAINT fk_media_refs_home FOREIGN KEY (home_item_id) REFERENCES home_items(id),
  CONSTRAINT ck_media_refs_cover CHECK (is_cover IN (0,1)),
  CONSTRAINT ck_media_refs_target CHECK ((material_id IS NOT NULL)+(plan_id IS NOT NULL)+(case_id IS NOT NULL)+(home_item_id IS NOT NULL)=1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_account_id BIGINT UNSIGNED NULL,
  action VARCHAR(64) NOT NULL,
  target_type VARCHAR(32) NOT NULL,
  target_id BIGINT UNSIGNED NULL,
  result ENUM('success','failure') NOT NULL,
  request_id CHAR(36) NOT NULL,
  ip VARBINARY(16) NULL,
  details JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_audit_time (created_at,id),
  KEY idx_audit_actor_time (actor_account_id,created_at,id),
  KEY idx_audit_target_time (target_type,target_id,created_at),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_account_id) REFERENCES accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
