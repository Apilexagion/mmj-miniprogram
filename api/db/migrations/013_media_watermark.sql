-- 上传时逐图选择是否叠加系统水印；历史记录和其他上传入口继续默认开启。
ALTER TABLE media_files
 ADD COLUMN watermark_enabled TINYINT(1) NOT NULL DEFAULT 1,
 ADD CONSTRAINT ck_media_watermark_enabled CHECK (watermark_enabled IN (0,1));
