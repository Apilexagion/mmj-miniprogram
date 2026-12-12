-- 公开简介与客户全方案授权；游客缩略图直接从既有封面生成，无独立游客媒体字段。
ALTER TABLE design_plans
 ADD COLUMN public_description VARCHAR(1000) NULL;

CREATE TABLE customer_design_access (
 account_id BIGINT UNSIGNED NOT NULL,
 enabled TINYINT(1) NOT NULL DEFAULT 0,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 granted_by BIGINT UNSIGNED NOT NULL,
 granted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (account_id),
 CONSTRAINT ck_design_access_enabled CHECK (enabled IN (0,1)),
 CONSTRAINT fk_plan_access_customer FOREIGN KEY (account_id) REFERENCES accounts(id),
 CONSTRAINT fk_plan_access_actor FOREIGN KEY (granted_by) REFERENCES accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
