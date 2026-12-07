import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { userWriteEndpoints, type UserWriteResponse } from 'kismet-api';
import type { Address, Hex } from 'viem';
import type { z } from 'zod';
import { ApiError, apiErrorResponse, contractJson } from '../api/http';
import type { Database, DatabaseTransaction } from '../db/client';
import { tryAdvisoryXactLock } from '../db/locks';
import {
  auditLog,
  indexCursor,
  invitations,
  inviteCodes,
  nonces,
  termsConsents,
  trades,
} from '../db/schema';
import { readOfficialTerms, type OfficialTerms } from './terms';
import { checkWritePolicy, limitWrite, type WritePolicy } from './write-policy';

const {
  requestNonce,
  generateInviteCode,
  bindInvite,
  acceptTerms,
  claimBadge,
} = userWriteEndpoints;
const nonceLifetimeMs = 5 * 60_000;
const indexDelayMs = 30 * 60_000;

type UseDb = <T>(task: (db: Database) => Promise<T>) => Promise<T>;
type Challenge = z.output<typeof requestNonce.body>;
type Authorization = z.output<typeof generateInviteCode.body>;

interface UserWriteOptions extends WritePolicy {
  chainId: number;
  controller: Address;
  now?: () => Date;
  currentTerms?: () => { version?: string; contentHash?: string };
  headBlock: () => Promise<bigint>;
  verifyMessage: (input: {
    address: Address;
    message: string;
    signature: Hex;
  }) => Promise<boolean>;
  badgeClaim: (
    db: Database,
    recipient: Address,
  ) => Promise<UserWriteResponse<'claimBadge'>>;
}

function messageFields(challenge: Challenge) {
  switch (challenge.purpose) {
    case 'invite_code':
      return ['Purpose: Generate invitation code'];
    case 'invite_bind':
      return ['Purpose: Bind invitation', `Invitation code: ${challenge.code}`];
    case 'terms_consent':
      return [
        'Purpose: Consent to terms',
        `Terms version: ${challenge.version}`,
        `Terms content hash: ${challenge.contentHash}`,
      ];
  }
}

function purposeKey(controller: Address, challenge: Challenge) {
  const hash = createHash('sha256')
    .update([controller.toLowerCase(), ...messageFields(challenge)].join('\n'))
    .digest('hex');
  return `user.${challenge.purpose}:${hash}`;
}

function authorizationMessage(
  controller: Address,
  chainId: number,
  challenge: Challenge,
  nonce: string,
  expiresAt: Date,
) {
  return [
    'Kismet user authorization',
    ...messageFields(challenge),
    `Address: ${challenge.address.toLowerCase()}`,
    `Chain ID: ${chainId}`,
    `Kismet controller: ${controller.toLowerCase()}`,
    `Nonce: ${nonce}`,
    `Expires at: ${expiresAt.toISOString()}`,
  ].join('\n');
}

function nonceConflict() {
  return new ApiError(409, 'invalid_nonce', '签名凭据无效、已过期或已使用');
}

export function createUserWriteHandlers(
  useDb: UseDb,
  options: UserWriteOptions,
) {
  const { chainId, controller, now = () => new Date(), currentTerms } = options;

  function requireOfficialTerms(input: OfficialTerms) {
    const official = readOfficialTerms(currentTerms?.());
    if (!official)
      throw new ApiError(503, 'terms_unavailable', '官方条款暂未配置');
    if (
      input.version !== official.version ||
      input.contentHash !== official.contentHash
    )
      throw new ApiError(400, 'invalid_terms', '条款版本或内容哈希无效');
  }

  async function log(
    db: Database,
    actor: Address,
    action: string,
    params: Record<string, unknown> = {},
  ) {
    await db
      .insert(auditLog)
      .values({ chainId, actor, action, params, createdAt: now() });
  }

  function route<
    I extends z.ZodType<{ address: Address }>,
    O extends z.ZodType,
  >(
    scope: string,
    endpoint: { body: I; response: O },
    action: (db: Database, input: z.output<I>) => Promise<z.output<O>>,
  ) {
    return async (request: Request): Promise<Response> => {
      try {
        checkWritePolicy(request, options);
        const parsed = endpoint.body.safeParse(
          await request.json().catch(() => undefined),
        );
        if (!parsed.success)
          throw new ApiError(400, 'invalid_request', '写入参数无效');
        const input = parsed.data;
        return await useDb(async (db) => {
          const timestamp = now();
          await limitWrite(db, chainId, scope, { request }, timestamp, options);
          return contractJson(endpoint.response, await action(db, input));
        });
      } catch (error) {
        return apiErrorResponse(error, 'user-api', scope);
      }
    };
  }

  async function authorizedWrite<T>(
    db: Database,
    input: Authorization,
    challenge: Challenge,
    action: (tx: DatabaseTransaction) => Promise<T>,
  ) {
    if (input.chainId !== chainId)
      throw new ApiError(400, 'invalid_chain_id', '签名链 ID 无效');
    if (challenge.purpose === 'terms_consent') requireOfficialTerms(challenge);
    const nonceConditions = [
      eq(nonces.nonce, input.nonce),
      eq(nonces.chainId, chainId),
      eq(nonces.address, input.address),
      eq(nonces.purpose, purposeKey(controller, challenge)),
      isNull(nonces.consumedAt),
    ];
    const [stored] = await db
      .select({ expiresAt: nonces.expiresAt })
      .from(nonces)
      .where(and(...nonceConditions, gt(nonces.expiresAt, now())));
    if (!stored) throw nonceConflict();
    const message = authorizationMessage(
      controller,
      chainId,
      challenge,
      input.nonce,
      stored.expiresAt,
    );
    if (
      !(await options.verifyMessage({
        address: input.address,
        message,
        signature: input.signature,
      }))
    )
      throw new ApiError(401, 'invalid_signature', '签名与请求地址不匹配');

    await limitWrite(
      db,
      chainId,
      challenge.purpose,
      { address: input.address },
      now(),
      options,
    );

    return db.transaction(async (tx) => {
      const consumedAt = now();
      const used = await tx
        .update(nonces)
        .set({ consumedAt })
        .where(and(...nonceConditions, gt(nonces.expiresAt, consumedAt)))
        .returning({ nonce: nonces.nonce });
      if (used.length !== 1) throw nonceConflict();
      return action(tx);
    });
  }

  return {
    nonce: route('nonce', requestNonce, async (db, input) => {
      if (input.purpose === 'terms_consent') requireOfficialTerms(input);
      const nonce = randomBytes(16).toString('hex');
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + nonceLifetimeMs);
      await db.transaction(async (tx) => {
        await tx.insert(nonces).values({
          nonce,
          chainId,
          purpose: purposeKey(controller, input),
          address: input.address,
          createdAt,
          expiresAt,
        });
        await log(tx, input.address, 'user.nonce', { purpose: input.purpose });
      });
      return {
        nonce,
        chainId,
        expiresAt: expiresAt.toISOString(),
        message: authorizationMessage(
          controller,
          chainId,
          input,
          nonce,
          expiresAt,
        ),
      };
    }),

    generateInviteCode: route('invite_code', generateInviteCode, (db, input) =>
      authorizedWrite(
        db,
        input,
        { purpose: 'invite_code', address: input.address },
        async (tx) => {
          const generated = randomBytes(10).toString('base64url');
          const [inserted] = await tx
            .insert(inviteCodes)
            .values({
              chainId,
              code: generated,
              owner: input.address,
              createdAt: now(),
            })
            .onConflictDoNothing()
            .returning({ code: inviteCodes.code });
          const existing =
            inserted ??
            (
              await tx
                .select({ code: inviteCodes.code })
                .from(inviteCodes)
                .where(
                  and(
                    eq(inviteCodes.chainId, chainId),
                    eq(inviteCodes.owner, input.address),
                  ),
                )
            )[0];
          if (!existing)
            throw new ApiError(
              503,
              'invite_code_unavailable',
              '邀请码暂不可生成，请重试',
            );
          await log(tx, input.address, 'user.invite_code', {
            code: existing.code,
          });
          return { code: existing.code };
        },
      ),
    ),

    bindInvite: route('invite_bind', bindInvite, (db, input) =>
      authorizedWrite(
        db,
        input,
        { purpose: 'invite_bind', address: input.address, code: input.code },
        async (tx) => {
          // 与索引器共用事务锁。绑定提交后再发现的同块或更早成交由索引器作废。
          if (!(await tryAdvisoryXactLock(tx, `indexer-write:${chainId}`)))
            throw new ApiError(409, 'index_busy', '索引正在更新，请稍后重试');
          const [cursor] = await tx
            .select()
            .from(indexCursor)
            .where(
              and(
                eq(indexCursor.chainId, chainId),
                eq(indexCursor.controller, controller),
              ),
            );
          const timestamp = now();
          if (
            cursor?.blockTimestamp == null ||
            BigInt(timestamp.getTime() - indexDelayMs) >=
              cursor.blockTimestamp * 1_000n
          )
            throw new ApiError(
              409,
              'index_lag',
              '索引滞后，请稍后重试',
              cursor?.blockNumber.toString() ?? null,
            );
          const [invite] = await tx
            .select({ owner: inviteCodes.owner })
            .from(inviteCodes)
            .where(
              and(
                eq(inviteCodes.chainId, chainId),
                eq(inviteCodes.code, input.code),
              ),
            );
          if (!invite)
            throw new ApiError(404, 'invite_code_not_found', '邀请码不存在');
          const { owner } = invite;
          if (owner === input.address)
            throw new ApiError(409, 'self_invitation', '不能使用自己的邀请码');
          const [trade] = await tx
            .select({ blockNumber: trades.blockNumber })
            .from(trades)
            .where(
              and(eq(trades.chainId, chainId), eq(trades.user, input.address)),
            )
            .limit(1);
          if (trade)
            throw new ApiError(
              409,
              'invitee_has_traded',
              '已有成交记录，无法绑定邀请码',
            );
          const bindingBlock = await options.headBlock();
          if (bindingBlock < cursor.blockNumber)
            throw new ApiError(
              409,
              'index_lag',
              '链上水位暂不可用，请稍后重试',
              cursor.blockNumber.toString(),
            );
          const [bound] = await tx
            .insert(invitations)
            .values({
              chainId,
              invitee: input.address,
              inviter: owner,
              code: input.code,
              bindingBlock,
              signature: input.signature,
              boundAt: timestamp,
            })
            .onConflictDoNothing()
            .returning({ invitee: invitations.invitee });
          if (!bound)
            throw new ApiError(
              409,
              'invite_already_bound',
              '该地址已经绑定过邀请码',
            );
          await log(tx, input.address, 'user.invite_bind', {
            inviter: owner,
            code: input.code,
            bindingBlock: bindingBlock.toString(),
          });
          return {
            code: input.code,
            inviter: owner,
            bindingBlock: bindingBlock.toString(),
          };
        },
      ),
    ),

    acceptTerms: route('terms_consent', acceptTerms, (db, input) =>
      authorizedWrite(
        db,
        input,
        {
          purpose: 'terms_consent',
          address: input.address,
          version: input.version,
          contentHash: input.contentHash,
        },
        async (tx) => {
          const { version, contentHash } = input;
          const acceptedAt = now();
          const [inserted] = await tx
            .insert(termsConsents)
            .values({
              chainId,
              address: input.address,
              version,
              contentHash,
              signature: input.signature,
              acceptedAt,
            })
            .onConflictDoUpdate({
              target: [
                termsConsents.chainId,
                termsConsents.address,
                termsConsents.version,
              ],
              // 旧流程允许错误哈希占位。以新收到的官方版本签名修复该记录。
              set: { contentHash, signature: input.signature, acceptedAt },
              setWhere: ne(termsConsents.contentHash, contentHash),
            })
            .returning();
          const consent =
            inserted ??
            (
              await tx
                .select()
                .from(termsConsents)
                .where(
                  and(
                    eq(termsConsents.chainId, chainId),
                    eq(termsConsents.address, input.address),
                    eq(termsConsents.version, version),
                  ),
                )
            )[0];
          if (!consent || consent.contentHash !== contentHash)
            throw new ApiError(
              409,
              'terms_version_conflict',
              '该条款版本已对应其他内容哈希',
            );
          await log(tx, input.address, 'user.terms_consent', {
            version,
            contentHash,
          });
          return {
            version,
            contentHash,
            acceptedAt: consent.acceptedAt.toISOString(),
          };
        },
      ),
    ),

    claimBadge: route('badge_claim', claimBadge, async (db, { address }) => {
      await limitWrite(db, chainId, 'badge_claim', { address }, now(), options);
      const result = await options.badgeClaim(db, address);
      await log(db, address, 'user.badge_claim', {
        badgeType: result.badgeType,
        expiry: result.expiry,
      });
      return result;
    }),
  };
}
