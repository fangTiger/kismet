import {
  apiErrorSchema,
  userWriteEndpoints,
  type UserWriteRequest,
  type UserWriteResponse,
} from 'kismet-api';
import type { Hex } from 'viem';
import { TradeFailure } from '../trade/errors';

export class UserApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`HTTP ${status}`);
  }
}

export async function postUser<Name extends keyof typeof userWriteEndpoints>(
  name: Name,
  body: UserWriteRequest<Name>,
): Promise<UserWriteResponse<Name>> {
  const endpoint = userWriteEndpoints[name];
  const response = await fetch(endpoint.path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new UserApiError(
      response.status,
      apiErrorSchema.safeParse(data).data?.error,
    );
  return endpoint.response.parse(data) as UserWriteResponse<Name>;
}

type InviteChallenge = Exclude<
  UserWriteRequest<'requestNonce'>,
  { purpose: 'terms_consent' }
>;

export async function inviteAction(
  challenge: InviteChallenge,
  sign: (message: string, chainId: number, nonce: string) => Promise<Hex>,
  {
    post = postUser,
    waiting = () => {},
    sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    checkWallet = () => {},
  }: {
    post?: typeof postUser;
    waiting?: () => void;
    sleep?: (ms: number) => Promise<void>;
    checkWallet?: () => void;
  } = {},
) {
  const { address } = challenge;
  const { message, nonce, chainId, expiresAt } = await post(
    'requestNonce',
    challenge,
  );
  checkWallet();
  const signature = await sign(message, chainId, nonce);
  const authorization = { address, nonce, chainId, signature };
  checkWallet();
  if (challenge.purpose === 'invite_code')
    return post('generateInviteCode', authorization);

  const payload = { ...authorization, code: challenge.code };
  const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000];
  for (const delay of [...delays, 0]) {
    checkWallet();
    try {
      return await post('bindInvite', payload);
    } catch (error) {
      // 绑定失败会回滚 nonce 消耗，原签名可在有效期内重试。
      if (
        !(error instanceof UserApiError) ||
        error.status !== 409 ||
        !['index_lag', 'index_busy'].includes(error.code ?? '') ||
        !delay ||
        Date.now() + delay >= Date.parse(expiresAt)
      )
        throw error;
      waiting();
      await sleep(delay);
    }
  }
  throw new TradeFailure('failed');
}
