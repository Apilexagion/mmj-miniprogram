-- 018: 统一「查看设计方案」加权标记；默认关闭（0），与新增用户表单默认不勾选一致。
-- 将历史 customer_design_access 已授权客户同步到新字段，保持既有授权兼容。
ALTER TABLE accounts ADD COLUMN can_view_designs TINYINT(1) NOT NULL DEFAULT 0;
UPDATE accounts a JOIN customer_design_access g ON g.account_id=a.id AND g.enabled=1 AND a.role='customer' SET a.can_view_designs=1;
