export function isRestrictedRegion(
  request: { headers: Pick<Headers, 'get'> },
  countries?: readonly string[],
) {
  if (!process.env.VERCEL && process.env.TRUST_PROXY !== 'true') return false;
  const country = request.headers
    .get('x-vercel-ip-country')
    ?.trim()
    .toUpperCase();
  if (!country || !/^[A-Z]{2}$/.test(country)) return false;

  const configured = (process.env.RESTRICTED_COUNTRIES ?? 'US').trim();
  const restricted =
    countries ??
    (configured
      ? configured.split(',').map((value) => value.trim().toUpperCase())
      : []);
  if (restricted.some((value) => !/^[A-Z]{2}$/.test(value)))
    throw new RangeError('RESTRICTED_COUNTRIES 必须是逗号分隔的两位国家代码');
  return restricted.includes(country);
}
