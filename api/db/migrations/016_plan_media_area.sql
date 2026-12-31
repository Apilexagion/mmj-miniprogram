-- 016: 方案效果图逐图区域标签。tags.kind新增area；media_refs记录每张方案图片的区域标签（仅方案使用）。

ALTER TABLE tags
 MODIFY COLUMN kind ENUM('label','scene','style','area') NOT NULL;

ALTER TABLE media_refs
 ADD COLUMN area_tag_id BIGINT UNSIGNED NULL AFTER is_cover,
 ADD KEY idx_media_refs_area_tag (area_tag_id),
 ADD CONSTRAINT fk_media_refs_area_tag FOREIGN KEY (area_tag_id) REFERENCES tags(id);

INSERT INTO tags(kind,name,enabled,sort_order) VALUES
 ('area','单人间',1,10),
 ('area','双人间',1,20),
 ('area','三人间',1,30),
 ('area','大厅',1,40)
ON DUPLICATE KEY UPDATE name=VALUES(name);
