import { randomUUID } from 'node:crypto';
import { withDb } from '../src/server/db/client';
import { acquireLease, releaseLease } from '../src/server/db/locks';
import { createArcIndexer } from '../src/server/indexer/indexer';
import { indexLeaseName } from '../src/server/indexer/receipts';

try {
  await withDb(async (db) => {
    const indexer = createArcIndexer(db);
    const holder = randomUUID();
    const name = indexLeaseName(indexer.deployment);
    if (!(await acquireLease(db, name, holder, 30_000))) {
      throw new Error('当前存在运行中的索引任务，稍后重试');
    }
    try {
      const block = await indexer.rebuild();
      if (block < BigInt(indexer.deployment.startBlock)) {
        console.log('尚无原始事件游标可重建');
      } else {
        console.log(`已重建截至区块 ${block} 的索引派生数据`);
      }
    } finally {
      await releaseLease(db, name, holder);
    }
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : '索引重建失败');
  process.exitCode = 1;
}
