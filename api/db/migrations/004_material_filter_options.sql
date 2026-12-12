-- 两级分类保持原样；仅增加规格下的受控属性候选，不生成材料商品。
CREATE TABLE material_filter_options (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 category_id BIGINT UNSIGNED NOT NULL,
 slot ENUM('filter1','filter2') NOT NULL,
 name VARCHAR(100) NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 sort_order INT NOT NULL DEFAULT 0,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CONSTRAINT fk_material_option_category FOREIGN KEY (category_id) REFERENCES material_categories(id) ON DELETE RESTRICT,
 CONSTRAINT uq_material_option UNIQUE (category_id,slot,name),
 CONSTRAINT ck_material_option_version CHECK (version >= 1),
 INDEX ix_material_option_page (category_id,slot,enabled,sort_order,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
