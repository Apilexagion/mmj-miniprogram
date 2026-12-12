-- 设计方案新增展示字段：面积与地址。可空，历史方案保持 NULL，卡片展示为空占位。
ALTER TABLE design_plans
 ADD COLUMN area VARCHAR(80) NULL AFTER description,
 ADD COLUMN address VARCHAR(200) NULL AFTER area;
