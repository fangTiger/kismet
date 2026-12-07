import { receiptEndpoints } from 'kismet-api';
import type { Address, Hash } from 'viem';
import { rememberUserMinBlock } from '../read-api';

const pollInterval = 5_000;
const indexBudget = 5 * 60_000;

export async function indexTradeReceipt(hash: Hash, account: Address) {
  const submit = receiptEndpoints.submit;
  const statusUrl = receiptEndpoints.status.path.replace('{hash}', hash);
  const deadline = Date.now() + indexBudget;
  let accepted = false;
  let shouldPost = true;
  while (Date.now() < deadline) {
    const response: Response = await (
      shouldPost
        ? fetch(submit.path, {
            method: submit.method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ txHash: hash }),
          })
        : fetch(statusUrl, { cache: 'no-store' })
    ).catch(() => new Response(null, { status: 503 }));
    if (response.ok) {
      const result = submit.response.parse(await response.json());
      if (result.status === 'indexed') {
        const block = BigInt(result.blockNumber);
        rememberUserMinBlock(account, block);
        return block;
      }
      accepted = true;
    } else if (
      response.status !== 404 &&
      response.status !== 429 &&
      response.status < 500
    ) {
      throw new Error('回执入库请求失败');
    }
    // 只有无法确认首次 POST 是否到达时，才重新提交同一个已确认的哈希。
    shouldPost = !accepted && !shouldPost && response.status === 404;
    await new Promise<void>((resolve) => setTimeout(resolve, pollInterval));
  }
  throw new Error('回执入库等待超时');
}
