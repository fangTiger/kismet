const defaultHosts = [
  'arweave.net',
  'cdn.discordapp.com',
  'cloudflare-ipfs.com',
  'gateway.pinata.cloud',
  'i.imgur.com',
  'images.unsplash.com',
  'ipfs.io',
  'pbs.twimg.com',
];

export const publicBlobHostname = '*.public.blob.vercel-storage.com';

export function isPublicBlobHost(host: string) {
  return /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/.test(host);
}

export function marketImageHosts(config?: string): string[] {
  if (config === undefined) return defaultHosts.slice();
  return [
    ...new Set(
      config
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter((host) =>
          /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(
            host,
          ),
        ),
    ),
  ];
}

export function httpsMarketImage(value: string): URL | undefined {
  const url = URL.parse(value);
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port)
    return url;
}

export function allowedMarketImage(
  value: string,
  hosts = marketImageHosts(),
): string | undefined {
  const url = httpsMarketImage(value);
  if (url && (hosts.includes(url.hostname) || isPublicBlobHost(url.hostname))) return url.href;
}

export function chainMarketImage(
  value: string,
  hosts = marketImageHosts(),
): string | undefined {
  const ipfs = /^ipfs:\/\/(?:ipfs\/)?([a-z0-9]+)(\/[^\s]*)?$/i.exec(value);
  const ar = /^ar:\/\/([a-z0-9_-]+)(\/[^\s]*)?$/i.exec(value);
  const url = ipfs
    ? `https://ipfs.io/ipfs/${ipfs[1]}${ipfs[2] ?? ''}`
    : ar
      ? `https://arweave.net/${ar[1]}${ar[2] ?? ''}`
      : value;
  return allowedMarketImage(url, hosts);
}
