#!/bin/bash
set -euo pipefail
[[ "$MYSQL_DATABASE" =~ ^[a-z][a-z0-9_]*$ ]] || exit 1
[[ "$MYSQL_USER" =~ ^[a-z][a-z0-9_]*$ && "$MYSQL_USER" != root ]] || exit 1
MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --protocol=socket --user=root <<SQL
# 当前仅基础库；第三阶段应改为逐表授权，审计表仅SELECT/INSERT，不能用单表REVOKE覆盖库级授权。
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$MYSQL_USER'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON \`$MYSQL_DATABASE\`.* TO '$MYSQL_USER'@'%';
SQL
