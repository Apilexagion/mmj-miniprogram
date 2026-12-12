-- Node受控维护器补齐历史编号并设为NOT NULL后，才将006记为applied。
ALTER TABLE accounts
 ADD COLUMN account_code VARCHAR(6) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD UNIQUE KEY uq_accounts_code (account_code),
 ADD CONSTRAINT ck_accounts_code CHECK (account_code IS NULL OR REGEXP_LIKE(account_code,'^[0-9]{6}$','c'));
