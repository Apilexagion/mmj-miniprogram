-- 材料扩展参数与全站展示设置，保持既有业务表及字段不变。
CREATE TABLE material_parameter_values (
 material_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 schema_version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
 parameters JSON NOT NULL,
 updated_by BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CONSTRAINT fk_material_parameters_material FOREIGN KEY (material_id) REFERENCES materials(id),
 CONSTRAINT fk_material_parameters_actor FOREIGN KEY (updated_by) REFERENCES accounts(id),
 CONSTRAINT ck_material_parameters_object CHECK (schema_version=1 AND JSON_TYPE(parameters)='OBJECT' AND OCTET_LENGTH(CAST(parameters AS CHAR))<=20000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE material_parameter_settings (
 id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
 version INT UNSIGNED NOT NULL,
 visible_keys JSON NOT NULL,
 updated_by BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CONSTRAINT fk_material_parameter_settings_actor FOREIGN KEY (updated_by) REFERENCES accounts(id),
 CONSTRAINT ck_material_parameter_settings CHECK (id=1 AND version>0 AND JSON_TYPE(visible_keys)='ARRAY' AND JSON_LENGTH(visible_keys)<=30)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
