-- 公司水印与员工限时清图是独立权限，不变更账号角色或既有资源可见性。
-- 仅创建独立表；生产必须通过010迁移器、完整备份、维护停写和另行授权。
CREATE TABLE watermark_settings (
 id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
 version INT UNSIGNED NOT NULL,
 rule JSON NOT NULL,
 template_png MEDIUMBLOB NULL,
 template_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 updated_by BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CONSTRAINT fk_watermark_settings_actor FOREIGN KEY (updated_by) REFERENCES accounts(id),
 CONSTRAINT ck_watermark_settings_singleton CHECK (id=1 AND version>0),
 CONSTRAINT ck_watermark_settings_rule CHECK (JSON_TYPE(rule)='OBJECT'),
 CONSTRAINT ck_watermark_template_pair CHECK ((template_png IS NULL AND template_sha256 IS NULL) OR (template_png IS NOT NULL AND template_sha256 IS NOT NULL AND OCTET_LENGTH(template_png)<=2097152))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE watermark_grants (
 account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 enabled BOOLEAN NOT NULL DEFAULT 0,
 starts_at DATETIME(3) NULL,
 ends_at DATETIME(3) NULL,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 created_by BIGINT UNSIGNED NOT NULL,
 updated_by BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 KEY idx_watermark_grants_window (enabled,starts_at,ends_at),
 CONSTRAINT fk_watermark_grant_account FOREIGN KEY (account_id) REFERENCES accounts(id),
 CONSTRAINT fk_watermark_grant_creator FOREIGN KEY (created_by) REFERENCES accounts(id),
 CONSTRAINT fk_watermark_grant_updater FOREIGN KEY (updated_by) REFERENCES accounts(id),
 CONSTRAINT ck_watermark_grant_version CHECK (version>0 AND enabled IN (0,1)),
 CONSTRAINT ck_watermark_grant_window CHECK ((starts_at IS NULL AND ends_at IS NULL AND enabled=0) OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND starts_at<ends_at))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
