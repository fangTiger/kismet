import type { Address, Hex } from 'viem';
import type { OfficialTerms } from '../../server/users/terms';
import { postUser } from '../portfolio/user-api';
import { readApi } from '../read-api';
import { TradeFailure } from './errors';

export type EnsureTermsConsent = (address: Address) => Promise<void>;

export async function requireTermsConsent(
  address: Address,
  official: OfficialTerms,
  {
    read = readApi,
    post = postUser,
    confirm,
    sign,
    checkWallet,
  }: {
    read?: typeof readApi;
    post?: typeof postUser;
    confirm: () => Promise<boolean>;
    sign: (message: string, chainId: number, nonce: string) => Promise<Hex>;
    checkWallet: () => void;
  },
) {
  const version = official.version;
  const contentHash = official.contentHash;
  const current = await read('userTerms', {
    params: { address },
    query: { version, contentHash },
  });
  checkWallet();
  let acceptedAt = current.acceptedAt;
  if (!current.accepted || current.contentHash?.toLowerCase() !== contentHash) {
    if (!(await confirm())) throw new TradeFailure('termsDeclined');
    checkWallet();
    const { nonce, chainId, message } = await post('requestNonce', {
      address,
      purpose: 'terms_consent',
      ...official,
    });
    checkWallet();
    const signature = await sign(message, chainId, nonce);
    checkWallet();
    const saved = await post('acceptTerms', {
      address,
      ...official,
      nonce,
      chainId,
      signature,
    });
    if (saved.version !== version || saved.contentHash !== contentHash)
      throw new TradeFailure('termsUnavailable');
    acceptedAt = saved.acceptedAt;
    checkWallet();
  }

  try {
    localStorage.setItem(
      `kismet:terms:${address.toLowerCase()}:${version}`,
      JSON.stringify({ contentHash, acceptedAt }),
    );
  } catch {
    // 存储不可用时，服务端签名记录仍是同意凭据。
  }
}
