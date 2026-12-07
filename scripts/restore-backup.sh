#!/usr/bin/env bash
set -euo pipefail
umask 077

confirm_production=false
if [[ ${1:-} == --confirm-production ]]; then
  confirm_production=true
  shift
fi
if [[ $# -ne 1 ]]; then
  printf '%s\n' '用法：设置 RESTORE_DATABASE_URL 后运行 scripts/restore-backup.sh [--confirm-production] 备份.sql.age' >&2
  exit 2
fi
source "$(dirname -- "${BASH_SOURCE[0]}")/backup-common.sh"
target=$(backup_endpoint RESTORE_DATABASE_URL)
production=''
if [[ -n ${RESTORE_PRODUCTION_HOST:-} ]]; then
  production=$(backup_endpoint RESTORE_PRODUCTION_HOST host)
fi

temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/kismet-restore.XXXXXXXX")
trap 'rm -rf -- "$temp_dir"' EXIT
sql_file="$temp_dir/backup.sql"
age --decrypt --identity "$HOME/.kismet/backup.key" --output "$sql_file" -- "$1"

IFS= read -r header < "$sql_file" || header=''
origin=${header#"$backup_source_prefix"}
if [[ $header != "$backup_source_prefix"* || ! $origin =~ ^([a-z0-9.-]+|\[[0-9a-f:.]+\]):[0-9]+$ ]]; then
  printf '%s\n' '备份缺少有效的来源数据库标记，已停止恢复。' >&2
  exit 1
fi
if ! $confirm_production; then
  if [[ $target == "$origin" || ${target%:*} == "${production%:*}" ]]; then
    printf '%s\n' '拒绝向备份来源数据库恢复，也拒绝当前生产主机。确认生产恢复后才可使用 --confirm-production。' >&2
    exit 1
  fi
  if [[ $target != localhost:* && -z $production ]]; then
    printf '%s\n' '远程恢复前请设置 RESTORE_PRODUCTION_HOST 为当前生产库主机名。' >&2
    exit 2
  fi
fi

# 发送记录与替换链也使用同一个事务锁定、检查并恢复，避免与运行中的发送器交错。
table_list=$(IFS=,; printf '%s' "${backup_tables[*]}")
empty_check=''
for table in "${backup_tables[@]}"; do
  empty_check+="IF EXISTS (SELECT 1 FROM $table) THEN RAISE EXCEPTION '目标表 $table 必须为空'; END IF; "
done
psql --dbname="$RESTORE_DATABASE_URL" --no-password --no-psqlrc --quiet \
  --single-transaction --set=ON_ERROR_STOP=1 --set=VERBOSITY=terse \
  --command="SET LOCAL lock_timeout = '10s'; LOCK TABLE $table_list IN SHARE ROW EXCLUSIVE MODE" \
  --command="DO \$\$ BEGIN $empty_check END \$\$" \
  --file="$sql_file" >/dev/null
printf '%s\n' '备份已恢复。'
