import { isIP } from 'node:net';

interface BucketOptions {
  capacity?: number;
  refillPerSecond?: number;
  now?: () => number;
  maxKeys?: number;
}

export class MemoryTokenBucket {
  private readonly keys = new Map<
    string,
    { timestamp: number; tokens: number }
  >();
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly now: () => number;
  private readonly maxKeys: number;
  private lastPrune = -Infinity;

  constructor({
    capacity = 100,
    refillPerSecond = 10,
    now = Date.now,
    maxKeys = 4096,
  }: BucketOptions = {}) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.now = now;
    this.maxKeys = maxKeys;
  }

  take(key: string) {
    const now = this.now();
    const fullAfter = (1000 * this.capacity) / this.refillPerSecond;
    if (now - this.lastPrune >= fullAfter) {
      for (const [id, state] of this.keys) {
        if (now - state.timestamp >= fullAfter) this.keys.delete(id);
      }
      this.lastPrune = now;
    }
    const previous = this.keys.get(key);
    if (!previous && this.keys.size >= this.maxKeys) return false;
    const tokens = previous
      ? Math.min(
          this.capacity,
          previous.tokens +
            (Math.max(0, now - previous.timestamp) * this.refillPerSecond) /
              1000,
        )
      : this.capacity;
    if (tokens < 1) return false;
    this.keys.set(key, { timestamp: now, tokens: tokens - 1 });
    return true;
  }
}

export function requestIp(request: Request) {
  // Vercel 注入专用来源头；本地代理可以提供单一来源地址。
  const source = process.env.VERCEL
    ? request.headers.get('x-vercel-forwarded-for')
    : process.env.TRUST_PROXY === 'true'
      ? request.headers.get('x-real-ip')
      : null;
  const candidate = source?.trim();
  return candidate && isIP(candidate) ? candidate.toLowerCase() : 'unknown';
}
