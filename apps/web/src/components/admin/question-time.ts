export function localInput(iso: string) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19);
}

export function utcInput(value: string, original?: string) {
  const input = value.length === 16 ? `${value}:00` : value;
  // 本地时间在夏令时回拨时可重复出现，未改动的字段保留原始 UTC。
  if (original && localInput(original) === input) return original;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) &&
    localInput(date.toISOString()) === input
    ? date.toISOString()
    : '';
}
