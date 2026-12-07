import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { createArcTestnet } from 'kismet-sdk';
import { classifyRpcError } from 'kismet-sdk/server';
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  isHash,
  isHex,
  toHex,
  type EIP1193RequestFn,
  type Hex,
  type TypedDataDefinition,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const chain = createArcTestnet({ env: {} });
const chainHex = toHex(chain.id);
const readMethods = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
  'eth_syncing',
]);

export async function sendWithNonceRetry(
  pendingNonce: () => Promise<number>,
  send: (nonce: number) => Promise<Hex>,
  backoff: (ms: number) => Promise<unknown> = delay,
) {
  try {
    const nonce = await pendingNonce();
    for (let retry = 0; ; retry++) {
      try {
        return await send(nonce);
      } catch (error) {
        const kind = classifyRpcError(error);
        if (retry >= 3 || (kind !== 'transient' && kind !== 'rate-limit'))
          throw error;
        await backoff(500 * 2 ** retry);
        if ((await pendingNonce()) !== nonce) throw error;
      }
    }
  } catch {
    throw new Error('测试钱包 RPC 请求失败。');
  }
}

export async function injectWallet(
  page: Page,
  key = process.env.E2E_WALLET_PRIVATE_KEY,
  { failFirstSend }: { failFirstSend?: () => void } = {},
) {
  const rpc = process.env.E2E_RPC_URL;
  if (!key || !isHash(key) || !rpc)
    throw new Error('需要有效的 E2E 钱包私钥和 RPC 环境变量。');
  const account = privateKeyToAccount(key);
  const publicClient = createPublicClient({
    chain,
    transport: http(rpc, { retryCount: 0 }),
  });
  const wallet = createWalletClient({
    chain,
    account,
    transport: http(rpc, { retryCount: 0 }),
  });
  let networkId: number;
  try {
    networkId = await publicClient.getChainId();
  } catch {
    throw new Error('无法连接到配置的 E2E RPC。');
  }
  if (networkId !== chain.id) throw new Error('E2E RPC 必须连接 Arc 测试网。');

  let connected = false;
  const isAccount = (value: unknown) =>
    typeof value === 'string' &&
    isAddress(value) &&
    isAddressEqual(value, account.address);

  await page.exposeFunction(
    '__kismetWalletRequest',
    async (method: string, params: unknown[] = []) => {
      try {
        switch (method) {
          case 'eth_requestAccounts':
            connected = true;
            return { result: [account.address] };
          case 'eth_accounts':
            return { result: connected ? [account.address] : [] };
          case 'eth_chainId':
            return { result: chainHex };
          case 'net_version':
            return { result: String(chain.id) };
          case 'wallet_switchEthereumChain':
          case 'wallet_addEthereumChain': {
            const { chainId } = (params[0] ?? {}) as { chainId?: string };
            return chainId === chainHex
              ? { result: null }
              : {
                  error: { code: 4902, message: '测试钱包只支持 Arc 测试网。' },
                };
          }
          case 'wallet_requestPermissions':
            connected = true;
            return {
              result: [
                {
                  parentCapability: 'eth_accounts',
                  caveats: [
                    {
                      type: 'restrictReturnedAccounts',
                      value: [account.address],
                    },
                  ],
                },
              ],
            };
          case 'wallet_sendTransaction':
            // viem 在注入钱包报告 -32601 后会尝试此备用方法。
            return { error: { code: -32601, message: 'Method not found' } };
          case 'eth_sendTransaction': {
            const tx = (params[0] ?? {}) as Record<string, string | undefined>;
            if (
              !connected ||
              !isAccount(tx.from) ||
              !tx.to ||
              !isAddress(tx.to) ||
              (tx.chainId && BigInt(tx.chainId) !== BigInt(chain.id))
            )
              break;
            const quantity = (value: string | undefined) =>
              value === undefined ? undefined : BigInt(value);
            const data = tx.data ?? tx.input ?? '0x';
            if (!isHex(data)) break;
            if (failFirstSend) {
              failFirstSend();
              failFirstSend = undefined;
              return { error: { code: -32601, message: 'Method not found' } };
            }
            const requestedNonce = tx.nonce === undefined ? undefined : Number(BigInt(tx.nonce));
            const to = getAddress(tx.to);
            let raw: Hex | undefined;
            const hash = await sendWithNonceRetry(
              () =>
                publicClient.getTransactionCount({
                  address: account.address,
                  blockTag: 'pending',
                }),
              async (nonce) => {
                if (requestedNonce !== undefined && nonce !== requestedNonce)
                  throw new Error('测试钱包收到与待处理 nonce 不同的交易');
                // 首次准备并签名，重试时重发相同的原始交易。
                if (!raw) {
                  const prepared = await wallet.prepareTransactionRequest({
                    type: 'eip1559',
                    to,
                    data,
                    nonce,
                    value: quantity(tx.value),
                    gas: quantity(tx.gas),
                    maxFeePerGas: quantity(tx.maxFeePerGas),
                    maxPriorityFeePerGas: quantity(tx.maxPriorityFeePerGas),
                  });
                  raw = await account.signTransaction({
                    ...prepared,
                    type: 'eip1559',
                    chainId: chain.id,
                  });
                }
                return wallet.sendRawTransaction({
                  serializedTransaction: raw,
                });
              },
            );
            return { result: hash };
          }
          case 'personal_sign': {
            const [message, signer] = params;
            if (!connected || !isAccount(signer) || typeof message !== 'string')
              break;
            return {
              result: await account.signMessage({
                message: isHex(message) ? { raw: message as Hex } : message,
              }),
            };
          }
          case 'eth_signTypedData_v4': {
            const [signer, raw] = params;
            if (!connected || !isAccount(signer) || typeof raw !== 'string')
              break;
            const data = JSON.parse(raw) as TypedDataDefinition;
            if (
              data.domain?.chainId !== undefined &&
              BigInt(data.domain.chainId) !== BigInt(chain.id)
            )
              break;
            return { result: await account.signTypedData(data) };
          }
          default:
            if (readMethods.has(method))
              return {
                result: await (publicClient.request as EIP1193RequestFn)({
                  method,
                  params,
                }),
              };
            return { error: { code: 4200, message: '测试钱包不支持该方法。' } };
        }
        return {
          error: { code: 4100, message: '请求与测试钱包账户或网络不匹配。' },
        };
      } catch (error) {
        if (process.env.E2E_VERBOSE === '1')
          console.info(`测试钱包 ${method} 失败（${error instanceof Error ? error.name : '未知类型'}）`);
        // 不把 RPC URL、签名输入或上游错误详情交给浏览器或测试日志。
        return { error: { code: -32603, message: '测试钱包 RPC 请求失败。' } };
      }
    },
  );

  // 直接加载浏览器脚本，避免 TypeScript 转译助手被序列化进页面。
  const script = await readFile(
    new URL('./injected-provider.js', import.meta.url),
    'utf8',
  );
  const args = JSON.stringify({
    selectedAddress: account.address,
    chainId: chainHex,
  });
  await page.addInitScript({
    content: `(() => { ${script}
installWallet(${args}); })();`,
  });
  return account.address;
}
