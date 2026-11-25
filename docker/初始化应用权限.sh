#!/bin/bash
set -euo pipefail
[[ "$MYSQL_DATABASE" =~ ^[a-z][a-z0-9_]*$ ]] || exit 1
[[ "$MYSQL_USER" =~ ^[a-z][a-z0-9_]*$ && "$MYSQL_USER" != root ]] || exit 1
MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --protocol=socket --user=root <<SQL
# 新环境默认无业务权限；维护入口建表并逐表授权、核验后才启动API。
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$MYSQL_USER'@'%';
GRANT USAGE ON *.* TO '$MYSQL_USER'@'%';
SQL
