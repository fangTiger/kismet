#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 1 || $1 != *.sql.age ]]; then
  printf '%s\n' '用法：scripts/export-backup.sh 输出.sql.age' >&2
  exit 2
fi
output=$1
source "$(dirname -- "${BASH_SOURCE[0]}")/backup-common.sh"
endpoint=$(backup_endpoint BACKUP_DATABASE_URL direct)
if [[ ${BACKUP_AGE_RECIPIENT:-} != age1pq1* ]]; then
  printf '%s\n' '请设置 age 后量子混合公钥 BACKUP_AGE_RECIPIENT。' >&2
  exit 2
fi

table_args=()
for table in "${backup_tables[@]}"; do
  table_args+=(--table="$table")
done

temp_dir=$(mktemp -d "$(dirname -- "$output")/.kismet-backup.XXXXXXXX")
trap 'rm -rf -- "$temp_dir"' EXIT
if ! {
  printf '%s%s\n' "$backup_source_prefix" "$endpoint" &&
    pg_dump --dbname="$BACKUP_DATABASE_URL" --no-password --data-only --no-owner \
      --no-privileges --strict-names --lock-wait-timeout=10s "${table_args[@]}"
} 2>/dev/null | age -r "$BACKUP_AGE_RECIPIENT" -o "$temp_dir/backup.sql.age" 2>/dev/null; then
  printf '%s\n' '备份失败。请核对数据库连接、客户端版本、表权限和 age 公钥。' >&2
  exit 1
fi
mv -- "$temp_dir/backup.sql.age" "$output"
printf '%s\n' '已生成加密备份。'
