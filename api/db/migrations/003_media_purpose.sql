-- 仅增加可信用途；未确认的旧记录默认不可用于业务。历史回填由受控迁移器核实文件后执行。
ALTER TABLE media_files
 ADD COLUMN purpose ENUM('unclassified','business','avatar') NOT NULL DEFAULT 'unclassified',
 ADD INDEX ix_media_purpose_id (purpose,id);
