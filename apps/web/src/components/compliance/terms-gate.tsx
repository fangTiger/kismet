'use client';

import { getAccount, signMessage } from 'wagmi/actions';
import { useConfig } from 'wagmi';
import { useTranslations } from 'next-intl';
import { Dialog } from 'radix-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { isAddressEqual, type Address } from 'viem';
import { Link } from '../../i18n/navigation';
import { TradeFailure } from '../../lib/trade/errors';
import {
  requireTermsConsent,
  type EnsureTermsConsent,
} from '../../lib/trade/terms-consent';
import { walletChain } from '../../lib/wallet-config';
import type { OfficialTerms } from '../../server/users/terms';
import { Button } from '../ui/button';
import { useCircleWallet } from '../wallet/circle-wallet';

const TermsContext = createContext<EnsureTermsConsent>(async () => {
  throw new TradeFailure('termsUnavailable');
});

export function useTermsGate() {
  return useContext(TermsContext);
}

export function TermsGate({
  official,
  children,
}: {
  official?: OfficialTerms;
  children: ReactNode;
}) {
  const config = useConfig();
  const circle = useCircleWallet();
  const t = useTranslations('Compliance');
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const resolve = useRef<((accepted: boolean) => void) | undefined>(undefined);
  const { version, contentHash } = official ?? {};

  const ensure = useCallback(
    async (address: Address) => {
      if (!version || !contentHash) throw new TradeFailure('termsUnavailable');
      const circleSigner = circle?.address && isAddressEqual(circle.address, address) ? circle : undefined;
      function checkWallet() {
        if (circleSigner) return circleSigner.checkWallet(address);
        const wallet = getAccount(config);
        if (
          !wallet.isConnected ||
          !wallet.address ||
          !isAddressEqual(wallet.address, address)
        )
          throw new TradeFailure('walletChanged');
        if (wallet.chainId !== walletChain.id)
          throw new TradeFailure('wrongChain');
      }
      checkWallet();
      await requireTermsConsent(
        address,
        { version, contentHash },
        {
          checkWallet,
          confirm: () =>
            new Promise<boolean>((done) => {
              if (resolve.current) return done(false);
              resolve.current = done;
              setChecked(false);
              setOpen(true);
            }),
          sign: (message, chainId, nonce) => {
            if (chainId !== walletChain.id)
              throw new TradeFailure('wrongChain');
            if (circleSigner) return circleSigner.signMessage(address, message, nonce);
            const { connector } = getAccount(config);
            return signMessage(config, {
              account: address,
              connector,
              message,
            });
          },
        },
      );
    },
    [circle, config, version, contentHash],
  );

  useEffect(
    () => () => {
      resolve.current?.(false);
      resolve.current = undefined;
    },
    [],
  );

  function close(accepted: boolean) {
    resolve.current?.(accepted);
    resolve.current = undefined;
    setOpen(false);
  }

  return (
    <TermsContext.Provider value={ensure}>
      {children}
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close(false);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="trade-sheet-overlay consent-overlay" />
          <Dialog.Content className="consent-dialog surface">
            <Dialog.Title className="text-xl font-semibold">
              {t('consentTitle')}
            </Dialog.Title>
            <Dialog.Description>
              {t('consentPrompt', { version: version ?? '' })}
            </Dialog.Description>
            <p>
              <Link href="/terms" target="_blank" className="underline">
                {t('terms')}
              </Link>{' '}
              ·{' '}
              <Link href="/risk" target="_blank" className="underline">
                {t('risk')}
              </Link>
            </p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={checked}
                onChange={(event) => setChecked(event.target.checked)}
              />
              {t('consentCheck')}
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => close(false)}>
                {t('cancel')}
              </Button>
              <Button disabled={!checked} onClick={() => close(true)}>
                {t('sign')}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </TermsContext.Provider>
  );
}
