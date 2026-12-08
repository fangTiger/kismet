import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import { circleAccounts, circleSessions } from '../db/schema';

const cookieName = '__Host-kismet-circle';
const lifetime = 180 * 24 * 60 * 60;
const attributes = 'Path=/; HttpOnly; Secure; SameSite=Lax';

function base32(bytes: Buffer) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let value = 0;
  let bits = 0;
  let result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

export function digest(value: string): `0x${string}` {
  return `0x${createHash('sha256').update(value).digest('hex')}`;
}

export function idempotencyKey(...parts: (string | number)[]) {
  const bytes = Buffer.from(digest(JSON.stringify(parts)).slice(2, 34), 'hex');
  // Circle 要求 UUID v4 形式。随机位由业务键哈希稳定派生。
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export type CircleAccount = typeof circleAccounts.$inferSelect;

export function newIdentity(now: Date) {
  const code = base32(randomBytes(16)).toUpperCase();
  return {
    recoveryCode: code.replace(
      /^(.{5})(.{5})(.{5})(.{5})(.{6})$/,
      '$1-$2-$3-$4-$5',
    ),
    account: {
      userId: `kismet_${base32(randomBytes(16))}`,
      recoveryCodeHash: digest(code),
      createdAt: now,
      lastSeenAt: now,
    },
  };
}

export async function issueSession(db: Database, userId: string, now: Date) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = digest(token);
  await db.insert(circleSessions).values({
    userId,
    tokenHash,
    expiresAt: new Date(now.getTime() + lifetime * 1000),
  });
  return {
    tokenHash,
    cookie: `${cookieName}=${token}; ${attributes}; Max-Age=${lifetime}`,
  };
}

export const clearSession = `${cookieName}=; ${attributes}; Max-Age=0`;

export async function findSession(db: Database, request: Request, now: Date) {
  const token = request.headers
    .get('cookie')
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return;
  const [session] = await db
    .select({
      account: circleAccounts,
      tokenHash: circleSessions.tokenHash,
    })
    .from(circleSessions)
    .innerJoin(circleAccounts, eq(circleAccounts.userId, circleSessions.userId))
    .where(
      and(
        eq(circleSessions.tokenHash, digest(token)),
        gt(circleSessions.expiresAt, now),
        isNull(circleSessions.revokedAt),
      ),
    );
  return session;
}

export function requireWallet(account?: CircleAccount) {
  if (!account?.walletId || !account.walletAddress)
    throw new ApiError(
      409,
      'circle_wallet_missing',
      '请先完成 Circle 钱包初始化',
    );
  return { id: account.walletId, address: account.walletAddress };
}
