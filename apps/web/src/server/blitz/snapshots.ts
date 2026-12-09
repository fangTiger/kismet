import { and, asc, eq } from 'drizzle-orm';
import {
  blitzDomain,
  snapshotTypedData,
  voidSnapshotTypedData,
  type BlitzDeployment,
} from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import type { Address, Hash, Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { Database } from '../db/client';
import { tryAdvisoryXactLock } from '../db/locks';
import { blitzPayload, blitzSignature } from '../db/schema';
import type { ReportAlert } from '../operations/sender';
import { archiveBoundary } from './archive';
import { buildEvidence } from './evidence';
import type { PriceOptions } from './prices';

export function readBlitzSigner(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const key = env.BLITZ_SIGNER_PRIVATE_KEY?.toLowerCase();
  if (!key) return undefined;
  if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error('Blitz 签名密钥格式无效');
  if (
    [env.HOT_WALLET_PRIVATE_KEY, env.BADGE_SIGNER_PRIVATE_KEY].some(
      (other) => other?.toLowerCase().replace(/^0x/, '') === key.slice(2),
    )
  )
    throw new Error('Blitz 签名必须使用独立密钥');
  try {
    return privateKeyToAccount(key as Hex);
  } catch {
    throw new Error('Blitz 签名密钥无效');
  }
}

type Payload = typeof blitzPayload.$inferSelect;
type Signature = { signer: Address; signature: Hex };
type BundleBase = {
  t: number;
  evidence: string;
  evidenceHash: Hash;
  domain: ReturnType<typeof blitzDomain>;
  signatures: Signature[];
};
export type BlitzBundle = BundleBase &
  ({ kind: 'snapshot'; prices: [string, string, string] } | { kind: 'void' });
export type SnapshotResult =
  | { status: 'ready'; bundle: BlitzBundle }
  | { status: 'pending'; retryAfter: number }
  | { status: 'invalid' | 'unavailable' };

export type SignerDenial = 'quarantined' | 'mismatch' | 'chain-behind';
type Authorization = (
  t: number,
  signer: Address,
) => Promise<SignerDenial | undefined>;
const pending = { status: 'pending', retryAfter: 10 } as const;

export function isBlitzMinute(t: number) {
  return Number.isSafeInteger(t) && t >= 0 && t % 60 === 0;
}

export function createSnapshotService({
  db,
  deployment,
  account,
  authorize,
  report,
  now = () => Math.floor(Date.now() / 1000),
  fetcher,
  deadline = Infinity,
}: PriceOptions & {
  db: Database;
  deployment: BlitzDeployment;
  account?: PrivateKeyAccount;
  authorize?: Authorization;
  report?: ReportAlert;
}) {
  const { chainId, config } = deployment;
  const verifyingContract = deployment.addresses.blitz.toLowerCase() as Address;
  const domain = blitzDomain(chainId, verifyingContract);
  const signer = account?.address.toLowerCase() as Address | undefined;

  async function readPayload(
    tx: Database,
    t: number,
  ): Promise<Payload | undefined> {
    const [payload] = await tx
      .select()
      .from(blitzPayload)
      .where(
        and(
          eq(blitzPayload.chainId, chainId),
          eq(blitzPayload.verifyingContract, verifyingContract),
          eq(blitzPayload.t, t),
        ),
      );
    return payload;
  }

  function readSignatures(tx: Database, id: string) {
    return tx
      .select({
        signer: blitzSignature.signer,
        signature: blitzSignature.signature,
      })
      .from(blitzSignature)
      .where(eq(blitzSignature.payloadId, id))
      .orderBy(asc(blitzSignature.signer));
  }

  function published(
    payload: Payload,
    signatures: Signature[],
  ): SnapshotResult {
    if (!signatures.length) return { status: 'unavailable' };
    const { t, evidenceHash, evidence } = payload;
    const base = { t, evidenceHash, evidence, signatures, domain };
    return {
      status: 'ready',
      bundle: payload.prices
        ? { ...base, kind: 'snapshot', prices: payload.prices }
        : { ...base, kind: 'void' },
    };
  }

  return {
    async getOrCreateSnapshot(t: number): Promise<SnapshotResult> {
      if (!isBlitzMinute(t) || t < config.genesis + config.period)
        return { status: 'invalid' };
      const lock = `blitz-snapshot:${chainId}:${verifyingContract}:${t}`;
      let payload = await readPayload(db, t);
      if (!payload) {
        const age = now() - t;
        if (age < 10 || age > config.timeout + 2 * config.period)
          return { status: 'invalid' };
        if (!account || !authorize) return { status: 'unavailable' };
        payload = await db.transaction(async (tx) => {
          if (!(await tryAdvisoryXactLock(tx, lock))) return undefined;
          const winner = await readPayload(tx, t);
          if (winner) return winner;
          const sources = await archiveBoundary(tx, t, {
            fetcher,
            now,
            deadline,
          });
          if (Date.now() >= deadline) return undefined;
          const evidence = buildEvidence(deployment, t, now(), sources);
          if (!evidence) return undefined;
          const [created] = await tx
            .insert(blitzPayload)
            .values({ chainId, verifyingContract, t, ...evidence })
            .onConflictDoNothing({
              target: [
                blitzPayload.chainId,
                blitzPayload.verifyingContract,
                blitzPayload.t,
              ],
            })
            .returning();
          return created ?? readPayload(tx, t);
        });
        if (!payload) return pending;
      }

      const stored = payload;
      const signatures = await readSignatures(db, stored.id);
      if (
        !account ||
        !signer ||
        !authorize ||
        signatures.some((row) => row.signer === signer)
      )
        return published(stored, signatures);
      if (Date.now() >= deadline)
        return signatures.length ? published(stored, signatures) : pending;

      // 独立事务提交后才调用链读和签名，以便中断后补签同一负载。
      let denied: SignerDenial | undefined;
      try {
        denied = await authorize(t, signer);
      } catch (error) {
        logServerError('blitz', 'authorize-signer', error, { level: 'warn' });
        return published(stored, signatures);
      }
      if (denied) {
        const message =
          denied === 'quarantined'
            ? 'Blitz 签名者已被隔离'
            : denied === 'mismatch'
              ? 'Blitz 签名者与关联轮配置不匹配'
              : 'Blitz 链头尚未到达签名边界';
        if (report) {
          await report({
            level: 'warning',
            type: `blitz-signer-${denied}`,
            subject: lock,
            details: { message, signer },
          }).catch((error: unknown) =>
            logServerError('blitz', 'report-signer', error, { level: 'warn' }),
          );
        } else {
          logServerError('blitz', 'snapshot-signer', new Error(message), {
            level: 'warn',
          });
        }
        return published(stored, signatures);
      }

      const signed = await db.transaction(async (tx) => {
        if (!(await tryAdvisoryXactLock(tx, lock))) return undefined;
        const current = await readSignatures(tx, stored.id);
        if (current.some((row) => row.signer === signer)) return current;
        if (Date.now() >= deadline) return undefined;
        const message = { t: BigInt(t), evidenceHash: stored.evidenceHash };
        const prices = stored.prices;
        const signature = prices
          ? await account.signTypedData(
              snapshotTypedData(domain, {
                ...message,
                prices: [
                  BigInt(prices[0]),
                  BigInt(prices[1]),
                  BigInt(prices[2]),
                ],
              }),
            )
          : await account.signTypedData(voidSnapshotTypedData(domain, message));
        await tx
          .insert(blitzSignature)
          .values({ payloadId: stored.id, signer, signature })
          .onConflictDoNothing();
        return readSignatures(tx, stored.id);
      });
      return signed || signatures.length
        ? published(stored, signed ?? signatures)
        : pending;
    },
  };
}
