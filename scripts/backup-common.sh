#!/usr/bin/env bash

# 只保留无法从链上重新取得的数据及其外键依赖。
backup_tables=(
  public.question_bank
  public.invite_code
  public.invitation
  public.terms_consent
  public.audit_log
  public.rule_version
  public.xp_week_snapshot
  public.xp_week_result
  public.alert
  public.pending_tx
  public.transaction_attempt
)

backup_source_prefix='-- kismet-backup-source '

# 确保 libpq 实际连接的地址与检查的 URL 一致。
unset PGHOSTADDR PGSERVICE
export PGCONNECT_TIMEOUT=10

backup_endpoint() {
  node - "$@" <<'JS'
const [variable, mode] = process.argv.slice(2);
try {
  const value = process.env[variable] ?? '';
  const hostname = /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/i;
  if (mode === 'host' && !hostname.test(value)) throw new Error();
  const url = new URL(mode === 'host' ? `postgresql://${value}/backup` : value);
  const forbidden = ['host', 'hostaddr', 'port', 'service', 'dbname'];
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !hostname.test(url.hostname) ||
    !/^\/[^/]+$/.test(url.pathname) ||
    url.hash ||
    forbidden.some((name) => url.searchParams.has(name))
  ) throw new Error();

  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.endsWith('.neon.tech')) {
    if (mode === 'direct' && /^[^.]+-pooler\./.test(host)) throw new Error();
    host = host.replace(/^([^.]+)-pooler\./, '$1.');
  }
  if (host === '127.0.0.1' || host === '[::1]') host = 'localhost';
  console.log(`${host}:${Number(url.port || '5432')}`);
} catch {
  const expected = mode === 'host' ? '生产数据库的主机名' : '包含单个主机和数据库名的 PostgreSQL URL';
  console.error(`${variable} 必须是${expected}。备份须使用直连地址。`);
  process.exitCode = 1;
}
JS
}
