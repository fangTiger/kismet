import { z } from 'zod';
import { addressSchema, hashSchema, hexData, type Endpoint } from './common.js';

export const rpcQuantity = z
  .string()
  .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/);
export const RPC_MAX_BLOCK_AGE = 1_000n;
// 公共 RPC 负载均衡节点之间存在少量同步差，客户端从较快节点取得的区块可能略高于代理看到的链头
export const RPC_MAX_BLOCK_LEAD = 64n;
const RPC_MAX_CALL_DATA_BYTES = 8_192;
const block = z.union([
  rpcQuantity.describe(
    `仅接受链头之前 ${RPC_MAX_BLOCK_AGE} 个区块至链头之后 ${RPC_MAX_BLOCK_LEAD} 个区块`,
  ),
  z.enum(['latest', 'pending', 'safe', 'finalized']),
]);
const callData = hexData.max(2 + RPC_MAX_CALL_DATA_BYTES * 2);
export const RPC_CALL_GAS_LIMIT = 10_000_000n;
const call = z.strictObject({
  to: addressSchema,
  from: addressSchema.optional(),
  data: callData.optional(),
  input: callData.optional(),
  value: rpcQuantity.optional(),
  gas: rpcQuantity
    .pipe(z.string().refine((value) => BigInt(value) <= RPC_CALL_GAS_LIMIT))
    .optional(),
});
const id = z.union([z.string().max(128), z.int(), z.null()]);
const envelope = { jsonrpc: z.literal('2.0'), id };
const accountParams = z.union([
  z.tuple([addressSchema]),
  z.tuple([addressSchema, block]),
]);

export const rpcRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({
    ...envelope,
    method: z.literal('eth_call'),
    params: z.union([z.tuple([call]), z.tuple([call, block])]),
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_getBalance'),
    params: accountParams,
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_getCode'),
    params: accountParams,
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_getTransactionCount'),
    params: accountParams,
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_blockNumber'),
    params: z.tuple([]).default([]),
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_getBlockByNumber'),
    params: z.tuple([z.literal('latest'), z.literal(false)]),
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_chainId'),
    params: z.tuple([]).default([]),
  }),
  z.strictObject({
    ...envelope,
    method: z.literal('eth_getTransactionReceipt'),
    params: z.tuple([hashSchema]),
  }),
]);

const receiptLog = z.object({
  address: addressSchema,
  topics: z.array(hashSchema),
  data: hexData,
  blockNumber: rpcQuantity,
  blockHash: hashSchema,
  transactionIndex: rpcQuantity,
  transactionHash: hashSchema,
  logIndex: rpcQuantity,
  removed: z.boolean().optional(),
});
const rpcReceipt = z
  .object({
    transactionHash: hashSchema,
    transactionIndex: rpcQuantity,
    blockHash: hashSchema,
    blockNumber: rpcQuantity,
    from: addressSchema,
    to: addressSchema.nullable(),
    cumulativeGasUsed: rpcQuantity,
    gasUsed: rpcQuantity,
    effectiveGasPrice: rpcQuantity.optional(),
    contractAddress: addressSchema.nullable(),
    status: z.enum(['0x0', '0x1']),
    type: rpcQuantity.optional(),
    logs: z.array(receiptLog),
    logsBloom: hexData,
  })
  .nullable();

const latestBlock = z.object({
  number: rpcQuantity,
  timestamp: rpcQuantity,
  baseFeePerGas: rpcQuantity,
});

export const rpcResultSchemas = {
  eth_call: hexData,
  eth_getBalance: rpcQuantity,
  eth_getCode: hexData,
  eth_getTransactionCount: rpcQuantity,
  eth_blockNumber: rpcQuantity,
  eth_chainId: rpcQuantity,
  eth_getBlockByNumber: latestBlock,
  eth_getTransactionReceipt: rpcReceipt,
} as const satisfies Record<
  z.output<typeof rpcRequestSchema>['method'],
  z.ZodType
>;

export const rpcErrorSchema = z.object({
  ...envelope,
  error: z.object({
    code: z.int(),
    message: z.string(),
    data: callData.optional(),
  }),
});

export const rpcEndpoint = {
  path: '/api/rpc',
  method: 'post',
  body: rpcRequestSchema,
  response: z.union([
    z.object({
      ...envelope,
      result: z.union([hexData, rpcQuantity, rpcReceipt, latestBlock]),
    }),
    rpcErrorSchema,
  ]),
  errors: [400, 429, 503],
} as const satisfies Endpoint;
