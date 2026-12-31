-- 材料新增第三筛选维度：规格/尺寸（filter1）+ 材质/类型（filter2）+ 系列（filter3）。
-- 仅新增可空列与第 3 个候选槽位；历史材料 filter3 为 NULL，不影响既有筛选与展示。
ALTER TABLE materials ADD COLUMN filter_3_value VARCHAR(100) NULL AFTER filter_2_value, ADD KEY idx_materials_filter3 (category_id,filter_3_value,state,sort_order,id);
ALTER TABLE material_categories ADD COLUMN filter_3_label VARCHAR(40) NULL AFTER filter_2_label;
ALTER TABLE material_filter_options MODIFY COLUMN slot ENUM('filter1','filter2','filter3') NOT NULL;
