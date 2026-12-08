import { and, eq, gt, isNull, like, or } from 'drizzle-orm';
import { isAddress, keccak256, toBytes, type Address } from 'viem';
import { z } from 'zod';
import {
  circleBusinessKey,
  circleChallenge,
  circleEndpoints,
  circleInitialization,
  circleSession,
  circleTransaction,
  circleTransactionLookup,
  type CircleTransactionState,
} from 'kismet-api';
import { tradeError } from '../../lib/trade/errors';
import { ApiError, apiErrorResponse, contractJson } from '../api/http';
import { requestIp } from '../api/memory';
import type { Database } from '../db/client';
import { takeRateLimit } from '../db/rate-limit';
import {
  auditLog,
  circleAccounts,
  circleOperations,
  circleSessions,
  nonces,
} from '../db/schema';
import { checkWritePolicy, type WritePolicy } from '../users/write-policy';
import { CircleApiError, type CircleApi } from './api';
import {
  clearSession,
  digest,
  findSession,
  idempotencyKey,
  issueSession,
  newIdentity,
  requireWallet,
  type CircleAccount,
} from './identity';
import { contractPayload, type CircleChain } from './intents';

type UseDb = <T>(task: (db: Database) => Promise<T>) => Promise<T>;
type Operation =
  | 'session'
  | 'initialize'
  | 'contract'
  | 'signMessage'
  | 'transaction'
  | 'logout'
  | 'recover';
type Context = {
  db: Database;
  request: Request;
  now: Date;
  session?: Awaited<ReturnType<typeof findSession>>;
  actor?: CircleAccount;
  audited?: boolean;
};

const sessionRequired = () =>
  new ApiError(401, 'circle_session_required', '请登录 Circle 钱包');
const invalidRequest = () =>
  new ApiError(400, 'invalid_request', '请求参数无效');
const denied = () =>
  new ApiError(404, 'circle_transaction_missing', '交易不存在');
const conflict = () =>
  new ApiError(409, 'circle_intent_conflict', '该业务键已对应另一项操作');
const jsonBody = async <T extends z.ZodType>(
  request: Request,
  shape: T,
): Promise<z.output<T>> => {
  const parsed = shape.safeParse(
    request.body ? await request.json().catch(() => null) : {},
  );
  if (!parsed.success) throw invalidRequest();
  return parsed.data;
};
const initKey = '!initialize';
const transactionIssues: Partial<Record<CircleTransactionState, string>> = {
  FAILED: 'failed',
  DENIED: 'rejected',
  CANCELLED: 'rejected',
};

export function createCircleRoutes(
  useDb: UseDb,
  options: CircleChain & WritePolicy & { circle: CircleApi; now?: () => Date },
) {
  const {
    deployment: { chainId },
    circle,
    now = () => new Date(),
  } = options;

  async function take(
    ctx: Context,
    operation: Operation,
    kind: 'ip' | 'account',
    value: string,
  ) {
    const limits =
      operation === 'transaction'
        ? [120, 60]
        : operation === 'recover'
          ? [5, 5]
          : operation === 'session'
            ? [30, 20]
            : [45, 30];
    const limit = limits[kind === 'ip' ? 0 : 1];
    if (
      !(await takeRateLimit(
        ctx.db,
        `circle:${chainId}:${operation}:${kind}`,
        value,
        ctx.now,
        limit,
      ))
    )
      throw new ApiError(429, 'rate_limited', '请求过于频繁');
  }

  async function audit(ctx: Context, operation: Operation, status: number) {
    await ctx.db.insert(auditLog).values({
      chainId,
      actor: ctx.actor?.walletAddress,
      action: `circle.${operation}`,
      params: { status, account: ctx.actor && digest(ctx.actor.userId) },
      createdAt: ctx.now,
    });
  }

  function route(
    operation: Operation,
    requiresSession: boolean,
    handle: (ctx: Context, arg?: string) => Promise<Response>,
  ) {
    return async (request: Request, arg?: string) => {
      const failure = (error: unknown) => {
        if (error instanceof ApiError) return error;
        if (
          operation === 'transaction' &&
          error instanceof CircleApiError &&
          ([403, 404].includes(error.status) || error.code === 156003)
        )
          return denied();
        if (
          error instanceof CircleApiError &&
          [155103, 155104, 155105].includes(error.code ?? 0)
        )
          return new ApiError(
            503,
            'circle_token_expired',
            'Circle 凭据已过期，请重试',
          );
        const issue = tradeError(error);
        return issue !== 'failed' && issue !== 'network'
          ? new ApiError(400, issue, '链上调用校验失败')
          : new ApiError(503, 'circle_unavailable', 'Circle 钱包服务暂不可用');
      };
      try {
        try {
          checkWritePolicy(request, options);
        } catch (error) {
          await useDb((db) =>
            audit(
              { db, request, now: now() },
              operation,
              failure(error).status,
            ),
          ).catch(() => undefined);
          throw error;
        }
        return await useDb(async (db) => {
          const ctx: Context = { db, request, now: now() };
          try {
            const origin = request.headers.get('origin');
            // SameSite 之外拒绝其他来源发起的设备会话写入。
            if (
              request.headers.get('sec-fetch-site') === 'cross-site' ||
              (origin &&
                origin !== new URL(request.url).origin &&
                request.headers.get('sec-fetch-site') !== 'same-origin')
            )
              throw new ApiError(403, 'invalid_origin', '请求来源无效');
            await take(ctx, operation, 'ip', digest(requestIp(request)));
            ctx.session = await findSession(db, request, ctx.now);
            ctx.actor = ctx.session?.account;
            if (ctx.actor && operation !== 'recover')
              await take(ctx, operation, 'account', ctx.actor.userId);
            if (requiresSession && !ctx.actor) throw sessionRequired();
            const response = await handle(ctx, arg);
            if (!ctx.audited) await audit(ctx, operation, response.status);
            return response;
          } catch (error) {
            await audit(ctx, operation, failure(error).status).catch(
              () => undefined,
            );
            throw error;
          }
        });
      } catch (error) {
        const mapped = failure(error);
        // 只把固定诊断和状态交给公共日志工具。
        return apiErrorResponse(mapped, 'circle-api', operation);
      }
    };
  }

  async function sessionResponse(
    ctx: Context,
    account: CircleAccount,
    tokenHash: string,
  ) {
    const tokens = await circle.tokens(account.userId);
    let expiresAt = ctx.now.getTime() + 55 * 60_000;
    try {
      const payload = JSON.parse(
        Buffer.from(tokens.userToken.split('.')[1], 'base64url').toString(),
      ) as { exp?: number };
      if (Number.isSafeInteger(payload.exp)) expiresAt = payload.exp! * 1000;
    } catch {
      // Circle 令牌没有可读到期时间时，提前五分钟刷新。
    }
    await ctx.db
      .update(circleAccounts)
      .set({ lastSeenAt: ctx.now })
      .where(eq(circleAccounts.userId, account.userId));
    return {
      ...tokens,
      expiresAt,
      walletAddress: account.walletAddress,
      binding: circle.bindToken(tokens.userToken, tokenHash, expiresAt),
    };
  }

  async function sessionToken(ctx: Context) {
    const token = ctx.request.headers.get('x-kismet-circle-token');
    const binding = ctx.request.headers.get('x-kismet-circle-binding');
    if (token === null && binding === null)
      return (await circle.tokens(ctx.actor!.userId)).userToken;
    if (
      !token ||
      !binding ||
      !circle.acceptsToken(token, ctx.session!.tokenHash, binding, ctx.now)
    )
      throw new ApiError(
        401,
        'circle_token_expired',
        'Circle SDK 凭据无效或已过期',
      );
    return token;
  }

  async function syncWallet(
    ctx: Context,
    account: CircleAccount,
    userToken: string,
  ) {
    const { wallets } = await circle.wallets(userToken);
    const wallet = wallets.find(
      (entry) =>
        entry.blockchain === 'ARC-TESTNET' &&
        entry.accountType === 'EOA' &&
        isAddress(entry.address, { strict: false }),
    );
    if (!wallet) return;
    const walletAddress = wallet.address.toLowerCase() as Address;
    await ctx.db
      .update(circleAccounts)
      .set({ walletId: wallet.id, walletAddress })
      .where(eq(circleAccounts.userId, account.userId));
    return contractJson(circleInitialization, { walletAddress });
  }

  function transactionFields(
    transaction: Awaited<ReturnType<CircleApi['transaction']>>['transaction'],
  ) {
    // Circle 的原始错误文本可能包含上游请求细节。
    const errorReason = transactionIssues[transaction.state];
    const issue = transaction.errorReason
      ? tradeError(new Error(transaction.errorReason.replaceAll('_', ' ')))
      : 'failed';
    return {
      state: transaction.state,
      txHash: transaction.txHash ?? null,
      errorReason:
        errorReason && issue !== 'failed' ? issue : (errorReason ?? null),
    };
  }

  return {
    session: route('session', false, async (ctx) => {
      const { create } = await jsonBody(
        ctx.request,
        circleEndpoints.session.body,
      );
      if (ctx.actor)
        return contractJson(
          circleSession,
          await sessionResponse(ctx, ctx.actor, ctx.session!.tokenHash),
        );
      if (!create) throw sessionRequired();
      await take(
        ctx,
        'session',
        'ip',
        `create:${digest(requestIp(ctx.request))}`,
      );
      const { account, recoveryCode } = newIdentity(ctx.now);
      await circle.createUser(account.userId);
      const { data, cookie } = await ctx.db.transaction(async (db) => {
        const [inserted] = await db
          .insert(circleAccounts)
          .values(account)
          .returning();
        const { cookie, tokenHash } = await issueSession(
          db,
          inserted.userId,
          ctx.now,
        );
        const data = await sessionResponse({ ...ctx, db }, inserted, tokenHash);
        await audit({ ...ctx, db, actor: inserted }, 'session', 200);
        return { data, cookie };
      });
      ctx.audited = true;
      return contractJson(circleSession, { ...data, recoveryCode }, 200, {
        'Set-Cookie': cookie,
      });
    }),

    recover: route('recover', false, async (ctx) => {
      const { recoveryCode } = await jsonBody(
        ctx.request,
        circleEndpoints.recover.body,
      );
      const code = recoveryCode.replace(/[-\s]/g, '').toUpperCase();
      const hash = digest(code);
      if (!/^[A-Z2-7]{26}$/.test(code)) throw sessionRequired();
      const [account] = await ctx.db
        .select()
        .from(circleAccounts)
        .where(eq(circleAccounts.recoveryCodeHash, hash));
      if (!account) throw sessionRequired();
      ctx.actor = account;
      await take(ctx, 'recover', 'account', account.userId);
      const { data, cookie } = await ctx.db.transaction(async (db) => {
        if (ctx.session) {
          await db
            .update(circleSessions)
            .set({ revokedAt: ctx.now })
            .where(eq(circleSessions.tokenHash, ctx.session.tokenHash));
        }
        const { cookie, tokenHash } = await issueSession(
          db,
          account.userId,
          ctx.now,
        );
        const data = await sessionResponse({ ...ctx, db }, account, tokenHash);
        await audit({ ...ctx, db }, 'recover', 200);
        return { cookie, data };
      });
      ctx.audited = true;
      return contractJson(circleSession, data, 200, { 'Set-Cookie': cookie });
    }),

    logout: route('logout', false, async (ctx) => {
      await ctx.db.transaction(async (db) => {
        if (ctx.session) {
          await db
            .update(circleSessions)
            .set({ revokedAt: ctx.now })
            .where(eq(circleSessions.tokenHash, ctx.session.tokenHash));
        }
        await audit({ ...ctx, db }, 'logout', 200);
      });
      ctx.audited = true;
      return contractJson(circleEndpoints.logout.response, { ok: true }, 200, {
        'Set-Cookie': clearSession,
      });
    }),

    initialize: route('initialize', true, async (ctx) => {
      const { complete, expiredChallengeId } = await jsonBody(
        ctx.request,
        circleEndpoints.initialize.body,
      );
      const account = ctx.actor!;
      if (account.walletAddress)
        return contractJson(circleInitialization, {
          walletAddress: account.walletAddress,
        });
      const userToken = await sessionToken(ctx);
      const missingWallet = () =>
        new ApiError(409, 'circle_wallet_missing', 'Circle 钱包尚未同步');
      if (complete) {
        const synced = await syncWallet(ctx, account, userToken);
        if (!synced) throw missingWallet();
        return synced;
      }
      const condition = and(
        eq(circleOperations.userId, account.userId),
        eq(circleOperations.businessKey, initKey),
      );
      if (expiredChallengeId) {
        const synced = await syncWallet(ctx, account, userToken);
        if (synced) return synced;
      }
      await ctx.db
        .insert(circleOperations)
        .values({
          userId: account.userId,
          businessKey: initKey,
          intentHash: digest(initKey),
          payload: {},
        })
        .onConflictDoNothing();
      const prepared = await ctx.db.transaction(async (db) => {
        const [operation] = await db
          .select()
          .from(circleOperations)
          .where(condition)
          .for('update');
        if (
          !expiredChallengeId ||
          operation.challengeId !== expiredChallengeId ||
          (await circle.challengeStatus(userToken, expiredChallengeId)) !==
            'EXPIRED'
        )
          return operation;
        const [renewed] = await db
          .update(circleOperations)
          .set({
            attempt: operation.attempt + 1,
            challengeId: null,
          })
          .where(condition)
          .returning();
        return renewed;
      });
      try {
        // 即使预先持久化了挑战 ID，也允许 Circle 通过 155106 报告已完成的初始化。
        const challenge = await circle.initialize(
          userToken,
          idempotencyKey(account.userId, initKey, prepared.attempt),
        );
        await ctx.db
          .update(circleOperations)
          .set(challenge)
          .where(
            and(condition, eq(circleOperations.attempt, prepared.attempt)),
          );
        return contractJson(circleInitialization, challenge);
      } catch (error) {
        if (!(error instanceof CircleApiError && error.code === 155106))
          throw error;
        const synced = await syncWallet(ctx, account, userToken);
        if (!synced) throw missingWallet();
        return synced;
      }
    }),

    contract: route('contract', true, async (ctx) => {
      const account = ctx.actor!;
      const wallet = requireWallet(account);
      const { expiredChallengeId, ...intent } = await jsonBody(
        ctx.request,
        circleEndpoints.contract.body,
      );
      if (intent.account !== wallet.address.toLowerCase())
        throw new ApiError(403, 'walletChanged', '操作钱包与当前会话不一致');
      const intentHash = digest(
        JSON.stringify(intent, (_, value) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      );
      const condition = and(
        eq(circleOperations.userId, account.userId),
        eq(circleOperations.businessKey, intent.key),
      );
      const [stored] = await ctx.db
        .select()
        .from(circleOperations)
        .where(condition);
      if (!stored) {
        const payload = await contractPayload(
          ctx.db,
          intent,
          wallet.id,
          options,
        );
        await ctx.db
          .insert(circleOperations)
          .values({
            userId: account.userId,
            businessKey: intent.key,
            intentHash,
            payload,
          })
          .onConflictDoNothing();
      }
      const prepare = await ctx.db.transaction(async (db) => {
        const [operation] = await db
          .select()
          .from(circleOperations)
          .where(condition)
          .for('update');
        if (operation.intentHash !== intentHash) throw conflict();
        if (!expiredChallengeId || expiredChallengeId !== operation.challengeId)
          return operation;
        const userToken = await sessionToken(ctx);
        const status = await circle
          .challengeStatus(userToken, expiredChallengeId)
          .catch(() => {
            throw new ApiError(
              503,
              'circle_unavailable',
              '暂时无法验证原挑战状态',
            );
          });
        if (status !== 'EXPIRED') return operation;
        const { transactions } = await circle.transactionsByRef(
          userToken,
          intent.key,
          wallet.id,
        );
        if (transactions.length > 0) return operation;
        const payload = await contractPayload(db, intent, wallet.id, options);
        const [renewed] = await db
          .update(circleOperations)
          .set({
            attempt: operation.attempt + 1,
            payload,
            challengeId: null,
          })
          .where(condition)
          .returning();
        return renewed;
      });
      if (prepare.challengeId)
        return contractJson(circleChallenge, {
          challengeId: prepare.challengeId,
        });
      const userToken = await sessionToken(ctx);
      const challenge = await circle.contract(userToken, {
        ...prepare.payload,
        idempotencyKey: idempotencyKey(
          account.userId,
          intent.key,
          prepare.attempt,
        ),
      });
      await ctx.db
        .update(circleOperations)
        .set(challenge)
        .where(and(condition, eq(circleOperations.attempt, prepare.attempt)));
      return contractJson(circleChallenge, challenge);
    }),

    signMessage: route('signMessage', true, async (ctx) => {
      const account = ctx.actor!;
      const wallet = requireWallet(account);
      const { nonce, message } = await jsonBody(
        ctx.request,
        circleEndpoints.signMessage.body,
      );
      const [issued] = await ctx.db
        .select({ nonce: nonces.nonce })
        .from(nonces)
        .where(
          and(
            eq(nonces.nonce, nonce),
            eq(nonces.chainId, chainId),
            eq(nonces.address, wallet.address),
            eq(nonces.messageHash, keccak256(toBytes(message))),
            gt(nonces.expiresAt, ctx.now),
            isNull(nonces.consumedAt),
            or(
              like(nonces.purpose, 'user.invite_code:%'),
              like(nonces.purpose, 'user.invite_bind:%'),
              like(nonces.purpose, 'user.terms_consent:%'),
            ),
          ),
        );
      if (!issued)
        throw new ApiError(
          400,
          'invalid_nonce',
          '消息必须由服务端为当前钱包签发',
        );
      const userToken = await sessionToken(ctx);
      return contractJson(
        circleChallenge,
        await circle.signMessage(userToken, wallet.id, message),
      );
    }),

    transaction: route('transaction', true, async (ctx, id) => {
      const account = ctx.actor!;
      const wallet = requireWallet(account);
      if (id === 'by-ref') {
        const key = circleBusinessKey.safeParse(
          new URL(ctx.request.url).searchParams.get('refId'),
        );
        if (!key.success) throw invalidRequest();
        const [own] = await ctx.db
          .select({ key: circleOperations.businessKey })
          .from(circleOperations)
          .where(
            and(
              eq(circleOperations.userId, account.userId),
              eq(circleOperations.businessKey, key.data),
            ),
          );
        if (!own) throw denied();
        const userToken = await sessionToken(ctx);
        const { transactions } = await circle.transactionsByRef(
          userToken,
          key.data,
          wallet.id,
        );
        const tx = transactions.find(
          (entry) =>
            entry.walletId === wallet.id &&
            entry.id &&
            entry.refId === key.data,
        );
        if (!tx) throw denied();
        return contractJson(circleTransactionLookup, {
          id: tx.id,
          ...transactionFields(tx),
        });
      }
      if (!z.uuid().safeParse(id).success) throw invalidRequest();
      const userToken = await sessionToken(ctx);
      const { transaction } = await circle.transaction(userToken, id!);
      if (transaction.walletId !== wallet.id) throw denied();
      return contractJson(circleTransaction, transactionFields(transaction));
    }),
  };
}
