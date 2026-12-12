-- 可选客户资料。手填电话未经微信验证，不新增手机号授权或第二套账户体系。
ALTER TABLE accounts
 ADD COLUMN profile_region JSON NULL,
 ADD COLUMN profile_gender ENUM('undisclosed','male','female') NOT NULL DEFAULT 'undisclosed',
 ADD COLUMN contact_phone VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN profile_completed_at DATETIME(3) NULL,
 ADD CONSTRAINT ck_accounts_profile_region CHECK (profile_region IS NULL OR (JSON_TYPE(profile_region)='ARRAY' AND JSON_LENGTH(profile_region)=3)),
 ADD CONSTRAINT ck_accounts_contact_phone CHECK (contact_phone IS NULL OR REGEXP_LIKE(contact_phone,'^[+]?[0-9]{7,15}$'));
