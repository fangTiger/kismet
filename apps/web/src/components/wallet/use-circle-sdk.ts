'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { circleTokens } from 'kismet-api';
import { TradeFailure } from '../../lib/trade/errors';

type Sdk = InstanceType<typeof import('@circle-fin/w3s-pw-web-sdk').W3SSdk>;
type QuestionType = NonNullable<
  Parameters<Sdk['setCustomSecurityQuestions']>[0]
>[number]['type'];
type TokenPair = z.output<typeof circleTokens>;
type ChallengeData = {
  signature?: string;
  transactionId?: string;
  txId?: string;
};

const sdkIssues = {
  155103: 'circleSessionExpired',
  155104: 'circleSessionExpired',
  155105: 'circleSessionExpired',
  155116: 'challengeExpired',
  155201: 'gas',
  155202: 'balance',
  155701: 'rejected',
  155706: 'network',
} as const;

export function useCircleSdk(
  active: boolean,
  appId: string | undefined,
  locale: string,
) {
  const pending = useRef<Promise<Sdk | undefined> | undefined>(undefined);
  const lock = useRef(false);
  const [sdkActive, setSdkActive] = useState(false);

  useEffect(() => {
    if (!active || !appId) return;
    pending.current = import('@circle-fin/w3s-pw-web-sdk')
      .then(({ W3SSdk }) => {
        const sdk = new W3SSdk({ appSettings: { appId } });
        const zh = locale === 'zh';
        sdk.setLocalizations(
          zh
            ? {
                common: {
                  continue: '继续',
                  confirm: '确认',
                  sign: '签名',
                  retry: '重试',
                  showPin: '显示 PIN',
                  hidePin: '隐藏 PIN',
                },
                initPincode: {
                  headline: '设置钱包 PIN',
                  subhead: '请设置用于确认钱包操作的 PIN。',
                },
                confirmInitPincode: {
                  headline: '确认钱包 PIN',
                  subhead: '请再次输入 PIN。',
                },
                enterPincode: {
                  headline: '输入钱包 PIN',
                  forgotPin: '忘记 PIN？',
                },
                securityConfirm: {
                  title: '确认安全问题',
                  headline: '请牢记安全问题与答案。',
                },
                securityIntros: {
                  headline: '设置安全问题',
                  description: '忘记 PIN 时，使用安全问题恢复。',
                },
                securityQuestions: {
                  title: '安全问题',
                  questionHeader: '问题',
                  questionPlaceholder: '选择问题',
                  answerHeader: '答案',
                  answerPlaceholder: '输入答案',
                  answerHintHeader: '答案提示',
                  answerHintPlaceholder: '输入提示',
                },
                securitySummary: { title: '检查安全问题', question: '问题' },
                recoverPincode: {
                  headline: '恢复钱包 PIN',
                  answerInputHeader: '答案',
                  answerInputPlaceholder: '输入答案',
                },
                signatureRequest: { title: '签名请求' },
                contractInteraction: { title: '确认合约操作' },
              }
            : {},
        );
        sdk.setCustomSecurityQuestions([
          {
            type: 'TEXT' as QuestionType,
            question: zh
              ? '你小时候最喜欢的书是什么？'
              : 'What was your favorite childhood book?',
          },
          {
            type: 'TEXT' as QuestionType,
            question: zh
              ? '你小时候最喜欢的活动是什么？'
              : 'What was your favorite childhood activity?',
          },
          {
            type: 'TEXT' as QuestionType,
            question: zh
              ? '你第一次学会做的菜是什么？'
              : 'What was the first meal you learned to cook?',
          },
        ]);
        return sdk;
      })
      .catch(() => undefined);
  }, [active, appId, locale]);

  const execute = useCallback(async (id: string, credentials: TokenPair) => {
    if (lock.current) throw new TradeFailure('busy');
    lock.current = true;
    try {
      const sdk = await pending.current;
      if (!sdk) throw new TradeFailure('failed');
      sdk.setAuthentication(credentials);
      setSdkActive(true);
      // 先让 React 释放应用弹窗的焦点，再打开 SDK iframe。
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return await new Promise<ChallengeData>((resolve, reject) => {
        let frame: HTMLIFrameElement | null = null;
        const origin = 'https://pw-auth.circle.com';
        const detach = () => {
          window.clearTimeout(timeout);
          window.removeEventListener('message', onClose);
        };
        const onClose = (event: MessageEvent) => {
          if (
            event.origin !== origin ||
            !frame?.contentWindow ||
            event.source !== frame.contentWindow ||
            !event.data?.onClose
          )
            return;
          // SDK 1.1.11 的关闭事件只拆除 iframe，没有调用执行回调。
          detach();
          reject(new TradeFailure('rejected'));
        };
        const timeout = window.setTimeout(() => {
          detach();
          frame?.remove();
          reject(new TradeFailure('network'));
        }, 5 * 60_000);
        window.addEventListener('message', onClose);
        try {
          sdk.execute(id, (error, result) => {
            detach();
            if (error) {
              frame?.remove();
              reject(
                new TradeFailure(
                  sdkIssues[error.code as keyof typeof sdkIssues] ?? 'failed',
                ),
              );
              return;
            }
            if (result?.status === 'EXPIRED')
              reject(new TradeFailure('challengeExpired'));
            else if (result?.status === 'FAILED')
              reject(new TradeFailure('failed'));
            else if (!result || result.status !== 'COMPLETE')
              reject(new TradeFailure('receiptPending'));
            else resolve((result as { data?: ChallengeData }).data ?? {});
          });
          frame = document.querySelector<HTMLIFrameElement>('#sdkIframe');
        } catch (error) {
          detach();
          reject(error);
        }
      });
    } finally {
      setSdkActive(false);
      lock.current = false;
    }
  }, []);

  const clear = useCallback(() => {
    void pending.current?.then((sdk) =>
      sdk?.setAuthentication({ userToken: '', encryptionKey: '' }),
    );
  }, []);
  return { execute, sdkActive, clear };
}
