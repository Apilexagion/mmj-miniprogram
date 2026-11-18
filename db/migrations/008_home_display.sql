-- 仅扩展首页显示配置；保留全部现有记录、媒体引用及001～007。单条原子DDL，无数据回填。
ALTER TABLE home_items
 MODIFY COLUMN kind ENUM('banner','recommendation','module') NOT NULL,
 ADD COLUMN module_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN cover_source ENUM('custom','random','top') NOT NULL DEFAULT 'custom',
 ADD COLUMN hide_button BOOLEAN NOT NULL DEFAULT 0,
 ADD UNIQUE KEY uq_home_module_key(module_key),
 DROP CHECK ck_home_target,
 ADD CONSTRAINT ck_home_hide_button CHECK (hide_button IN (0,1)),
 ADD CONSTRAINT ck_home_target CHECK (((
 (kind='module' AND module_key IS NOT NULL AND banner_type IS NULL AND custom_title IS NULL AND jump_type IS NULL AND material_id IS NULL AND plan_id IS NULL AND case_id IS NULL AND hide_button=0)
 OR (kind='recommendation' AND module_key IS NULL AND cover_source='custom' AND hide_button=0 AND banner_type IS NULL AND custom_title IS NULL AND jump_type IS NULL AND (material_id IS NOT NULL)+(plan_id IS NOT NULL)+(case_id IS NOT NULL)=1)
 OR (kind='banner' AND module_key IS NULL AND cover_source='custom' AND banner_type IS NOT NULL AND jump_type IS NOT NULL
 AND ((jump_type IN ('none','home','materials','plans') AND material_id IS NULL AND plan_id IS NULL AND case_id IS NULL)
 OR (jump_type='material' AND material_id IS NOT NULL AND plan_id IS NULL AND case_id IS NULL)
 OR (jump_type='plan' AND plan_id IS NOT NULL AND material_id IS NULL AND case_id IS NULL)
 OR (jump_type='case' AND case_id IS NOT NULL AND material_id IS NULL AND plan_id IS NULL))
 AND ((banner_type='custom' AND custom_title IS NOT NULL AND CHAR_LENGTH(TRIM(custom_title))>0)
 OR (banner_type='material' AND jump_type='material' AND custom_title IS NULL)
 OR (banner_type='plan' AND jump_type='plan' AND custom_title IS NULL)))
 )) IS TRUE);
