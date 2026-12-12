-- 保留首页项ID、关联和业务文件；只在受控维护入口执行，不初始化商业内容。
ALTER TABLE home_items ADD COLUMN banner_type ENUM('custom','material','plan') NULL, ADD COLUMN custom_title VARCHAR(160) NULL, ADD COLUMN jump_type ENUM('none','home','materials','plans','material','plan','case') NULL;
UPDATE home_items h SET banner_type='custom',custom_title=COALESCE((SELECT title FROM materials WHERE id=h.material_id),(SELECT title FROM design_plans WHERE id=h.plan_id),(SELECT title FROM renovation_cases WHERE id=h.case_id),'历史轮播'),jump_type=CASE WHEN material_id IS NOT NULL THEN 'material' WHEN plan_id IS NOT NULL THEN 'plan' ELSE 'case' END WHERE kind='banner';
ALTER TABLE home_items DROP CHECK ck_home_target, ADD CONSTRAINT ck_home_target CHECK ((
 (kind='recommendation' AND banner_type IS NULL AND custom_title IS NULL AND jump_type IS NULL AND (material_id IS NOT NULL)+(plan_id IS NOT NULL)+(case_id IS NOT NULL)=1)
 OR (kind='banner' AND banner_type IS NOT NULL AND jump_type IS NOT NULL
  AND ((jump_type IN ('none','home','materials','plans') AND material_id IS NULL AND plan_id IS NULL AND case_id IS NULL)
   OR (jump_type='material' AND material_id IS NOT NULL AND plan_id IS NULL AND case_id IS NULL)
   OR (jump_type='plan' AND plan_id IS NOT NULL AND material_id IS NULL AND case_id IS NULL)
   OR (jump_type='case' AND case_id IS NOT NULL AND material_id IS NULL AND plan_id IS NULL))
  AND ((banner_type='custom' AND custom_title IS NOT NULL AND CHAR_LENGTH(TRIM(custom_title))>0)
   OR (banner_type='material' AND jump_type='material' AND custom_title IS NULL)
   OR (banner_type='plan' AND jump_type='plan' AND custom_title IS NULL)))
 ) IS TRUE);
