import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  getAddress,
  isAddress,
  recoverMessageAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { createSiweMessage, parseSiweMessage } from 'viem/siwe';
import { z } from 'zod';
import type { Database } from '../db/client';
import { adminSessions, auditLog, nonces } from '../db/schema';

const challengeLifetimeMs = 5 * 60_000;
const sessionLifetimeMs = 8 * 60 * 60_000;
const cookieName = '__Host-kismet_admin';
const noncePurpose = 'admin.siwe';
const bodyAddress = z.object({
  address: z.string().refine((value) => isAddress(value)),
});
const bodyLogin = z.object({
  message: z.string().min(1).max(4096),
  signature: z.custom<Hex>(
    (value) =>
      typeof value === 'string' &&
      /^0x(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/.test(value),
  ),
});
const tokenPattern = /^[0-9a-f]{64}$/;
const noncePattern = /^[0-9a-f]{32}$/;

interface AdminAuthOptions {
  uri: string;
  chainId: number;
  allowlist: readonly Address[];
  getCode(address: Address): Promise<Hex | undefined>;
  now?: () => Date;
}

export interface AdminContext {
  db: Database;
  actor: Address;
  chainId: number;
}

type UseDb = <T>(task: (db: Database) => Promise<T>) => Promise<T>;
type AdminAction = (context: AdminContext) => Promise<Response>;

export function adminJson(body: object, status = 200, cookie?: string) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  if (cookie !== undefined) headers.set('Set-Cookie', cookie);
  return new Response(
    JSON.stringify(body, (_, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
    { status, headers },
  );
}

export function adminError(status: number, message: string) {
  return adminJson({ error: message }, status);
}

async function readBody(request: Request) {
  return request.json().catch(() => undefined);
}

function tokenHash(token: string): Hash {
  return `0x${createHash('sha256').update(token).digest('hex')}`;
}

function sessionCookie(token: string, maxAge: number) {
  return `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function readSessionToken(request: Request): string | undefined {
  const cookies = (request.headers.get('Cookie') ?? '').split(';');
  const matching = cookies
    .map((value) => value.trim())
    .filter((value) => value.startsWith(`${cookieName}=`));
  if (matching.length !== 1) return undefined;
  const token = matching[0].slice(cookieName.length + 1);
  return tokenPattern.test(token) ? token : undefined;
}

export function createAdminAuth(
  useDb: UseDb,
  {
    uri,
    chainId,
    allowlist,
    getCode,
    now = () => new Date(),
  }: AdminAuthOptions,
) {
  const url = new URL(uri);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('后台 SIWE URI 必须为不带凭据或片段的 HTTPS URL');
  const allowed = new Set(allowlist.map((address) => address.toLowerCase()));

  function messageFor(
    address: Address,
    nonce: string,
    issuedAt: Date,
    expirationTime: Date,
  ) {
    return createSiweMessage({
      address: getAddress(address),
      domain: url.host,
      scheme: 'https',
      uri,
      version: '1',
      chainId,
      nonce,
      issuedAt,
      expirationTime,
    });
  }

  function checkOrigin(request: Request) {
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin)
      return adminError(403, '后台写入请求来源无效');
  }

  // 只返回可对外展示的错误，避免将数据库参数或 RPC 错误内容带到响应。
  async function run(action: () => Promise<Response>) {
    try {
      return await action();
    } catch {
      return adminError(503, '后台服务暂时不可用');
    }
  }

  function invalidLogin() {
    return adminError(401, 'SIWE 签名无效、已过期或已使用');
  }

  function forbidden() {
    return adminError(403, '此地址无后台权限');
  }

  function requireSession(
    request: Request,
    action: (context: AdminContext, hash: Hash) => Promise<Response>,
  ) {
    const rejected = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
      ? undefined
      : checkOrigin(request);
    if (rejected) return Promise.resolve(rejected);
    const token = readSessionToken(request);
    if (!token) return Promise.resolve(adminError(401, '请先登录后台'));

    const hash = tokenHash(token);
    return run(() =>
      useDb(async (db) => {
        const [session] = await db
          .select({ address: adminSessions.address })
          .from(adminSessions)
          .where(
            and(
              eq(adminSessions.tokenHash, hash),
              eq(adminSessions.chainId, chainId),
              gt(adminSessions.expiresAt, now()),
              isNull(adminSessions.revokedAt),
            ),
          );
        if (!session) return adminError(401, '后台会话无效或已过期');
        if (!allowed.has(session.address.toLowerCase())) return forbidden();
        return action({ db, actor: session.address, chainId }, hash);
      }),
    );
  }

  return {
    nonce(request: Request) {
      return run(async () => {
        const rejected = checkOrigin(request);
        if (rejected) return rejected;
        const input = bodyAddress.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '后台地址无效');
        const address = input.data.address.toLowerCase() as Address;
        if (!allowed.has(address)) return forbidden();

        const nonce = randomBytes(16).toString('hex');
        const createdAt = now();
        const expiresAt = new Date(createdAt.getTime() + challengeLifetimeMs);
        const message = messageFor(address, nonce, createdAt, expiresAt);
        await useDb((db) =>
          db.transaction(async (tx) => {
            await tx.insert(nonces).values({
              nonce,
              chainId,
              purpose: noncePurpose,
              address,
              createdAt,
              expiresAt,
            });
            await tx.insert(auditLog).values({
              chainId,
              action: 'admin.nonce',
              params: { address },
              createdAt,
            });
          }),
        );
        return adminJson({
          message,
          nonce,
          issuedAt: createdAt,
          expiresAt,
          chainId,
        });
      });
    },

    login(request: Request) {
      return run(async () => {
        const rejected = checkOrigin(request);
        if (rejected) return rejected;
        const input = bodyLogin.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '请提供 SIWE 报文和签名');
        const { message, signature } = input.data;
        const parsed = parseSiweMessage(message);
        if (
          !parsed.address ||
          !isAddress(parsed.address) ||
          !parsed.nonce ||
          !noncePattern.test(parsed.nonce)
        )
          return invalidLogin();
        const nonce = parsed.nonce;
        const actor = parsed.address.toLowerCase() as Address;
        if (!allowed.has(actor)) return forbidden();

        return useDb(async (db) => {
          const challengeCriteria = [
            eq(nonces.nonce, nonce),
            eq(nonces.chainId, chainId),
            eq(nonces.purpose, noncePurpose),
            eq(nonces.address, actor),
            isNull(nonces.consumedAt),
          ];
          const [challenge] = await db
            .select()
            .from(nonces)
            .where(and(...challengeCriteria, gt(nonces.expiresAt, now())));
          // 使用服务端原始字段重建报文，逐字验证域、URI、链和两个时间字段。
          if (
            !challenge ||
            challenge.createdAt > now() ||
            message !==
              messageFor(actor, nonce, challenge.createdAt, challenge.expiresAt)
          )
            return invalidLogin();

          const signer = await recoverMessageAddress({
            message,
            signature,
          }).catch(() => undefined);
          if (signer?.toLowerCase() !== actor) return invalidLogin();
          const code = await getCode(actor);
          if (code && code !== '0x') return forbidden();

          const token = randomBytes(32).toString('hex');
          const createdAt = now();
          const expiresAt = new Date(createdAt.getTime() + sessionLifetimeMs);
          const accepted = await db.transaction(async (tx) => {
            // 原子消耗 nonce，阻止每个并发请求分别完成登录。
            const [consumed] = await tx
              .update(nonces)
              .set({ consumedAt: createdAt })
              .where(and(...challengeCriteria, gt(nonces.expiresAt, createdAt)))
              .returning({ nonce: nonces.nonce });
            if (!consumed) return false;
            await tx.insert(adminSessions).values({
              tokenHash: tokenHash(token),
              chainId,
              address: actor,
              createdAt,
              expiresAt,
            });
            await tx.insert(auditLog).values({
              chainId,
              actor,
              action: 'admin.login',
              params: {},
              createdAt,
            });
            return true;
          });
          if (!accepted) return invalidLogin();
          return adminJson(
            { address: actor, expiresAt },
            200,
            sessionCookie(token, sessionLifetimeMs / 1000),
          );
        });
      });
    },

    logout(request: Request) {
      return requireSession(request, async ({ db, actor }, hash) => {
        const revokedAt = now();
        await db.transaction(async (tx) => {
          const [revoked] = await tx
            .update(adminSessions)
            .set({ revokedAt })
            .where(
              and(
                eq(adminSessions.tokenHash, hash),
                isNull(adminSessions.revokedAt),
              ),
            )
            .returning({ tokenHash: adminSessions.tokenHash });
          if (revoked)
            await tx.insert(auditLog).values({
              chainId,
              actor,
              action: 'admin.logout',
              params: {},
              createdAt: revokedAt,
            });
        });
        return adminJson({ revoked: true }, 200, sessionCookie('', 0));
      });
    },

    protect(request: Request, action: AdminAction) {
      return requireSession(request, action);
    },
  };
}
