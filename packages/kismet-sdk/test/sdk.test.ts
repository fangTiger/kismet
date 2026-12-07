import { describe, expect, it } from 'vitest';
import {
  createArcPublicClient,
  createArcTestnet,
  formatNativeUsdc,
  formatOt,
  formatUsdc,
  fromUnixSeconds,
  getAllOutcomeMask,
  getDeployment,
  getDeploymentFromEnv,
  impliedProbabilities,
  isWinner,
  nativeUsdcToErc20,
  parseNativeUsdc,
  parseOt,
  parseUsdc,
  powerCurveAbi,
  roundDownToTick,
  toTokenId,
  toUnixSeconds,
  usdcErc20ToNative,
} from '../src/index.js';

describe('Arc 测试网与部署记录', () => {
  it('使用 Arc 默认 RPC 和原生 USDC 的 18 位精度', () => {
    const chain = createArcTestnet({ env: {} });
    expect(chain).toMatchObject({
      id: 5042002,
      nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
      rpcUrls: { default: { http: ['https://rpc.testnet.arc.io'] } },
      blockExplorers: { default: { url: 'https://explorer.testnet.arc.io' } },
    });
  });

  it('显式 RPC 优先于环境变量，环境变量可独立提供备用端点', () => {
    const chain = createArcTestnet({
      rpcUrl: 'http://127.0.0.1:8545',
      env: {
        ARC_TESTNET_RPC_URL: 'https://primary.example',
        ARC_TESTNET_FALLBACK_RPC_URL: 'https://backup.example',
      },
    });
    expect(chain.rpcUrls.default.http).toEqual([
      'http://127.0.0.1:8545',
      'https://backup.example',
    ]);
    expect(
      createArcTestnet({
        fallbackRpcUrl: 'https://fallback.example',
        env: { ARC_TESTNET_RPC_URL: 'https://primary.example' },
      }).rpcUrls.default.http,
    ).toEqual(['https://primary.example', 'https://fallback.example']);
    const client = createArcPublicClient({
      rpcUrl: 'https://primary.example',
      fallbackRpcUrl: 'https://backup.example',
      env: {},
    });
    expect(
      client.transport.transports.map((transport) => transport.value?.url),
    ).toEqual(['https://primary.example', 'https://backup.example']);
  });

  it('按环境选择部署，并完整保留超出安全整数范围的曲线参数', () => {
    const release = getDeployment('release');
    const drill = getDeployment('drill');
    expect(release.addresses.curve).toBe(
      '0xB658b30119bf6f4B39699c72a92342690eD61923',
    );
    expect(drill.addresses.curve).toBe(
      '0x46Be2902d4366c1504217C77BdF3A3A4F13b17A3',
    );
    expect(release.config.curveParams).toHaveLength(8);
    expect(release.config.curveParams[2]).toBe(8_888_888_888_888_888_888n);
    expect(release.config.curveParams[1]).toBe(
      2_000_000_000_000_000_000_000_000n,
    );
    expect(drill.config.curveParams).toEqual(release.config.curveParams);
    expect(getDeploymentFromEnv({ KISMET_DEPLOYMENT: 'drill' })).toBe(drill);
    expect(getDeploymentFromEnv({})).toBe(release);
    expect(() =>
      getDeploymentFromEnv({ KISMET_DEPLOYMENT: 'other' }),
    ).toThrow();
    expect(powerCurveAbi).toContainEqual(
      expect.objectContaining({ name: 'simMarginalPrice', type: 'function' }),
    );
  });

  it('本地部署只能用于未托管的回环 RPC，并保留曲线精度', () => {
    const drill = getDeployment('drill');
    const env = {
      KISMET_DEPLOYMENT: 'local',
      ARC_RPC_URL: 'http://127.0.0.1:8545',
      KISMET_LOCAL_DEPLOYMENT: JSON.stringify(drill, (_, value) =>
        typeof value === 'bigint' ? value.toString() : value),
    };
    expect(getDeploymentFromEnv(env)).toEqual(drill);
    expect(() => getDeploymentFromEnv({ ...env, VERCEL_ENV: 'production' })).toThrow();
    expect(() => getDeploymentFromEnv({ ...env, ARC_RPC_URL: 'https://public.example' })).toThrow();
    expect(() => getDeploymentFromEnv({ ...env, ARC_RPC_FALLBACK_URL: 'https://public.example' })).toThrow();
    expect(() => getDeploymentFromEnv({ ...env, KISMET_LOCAL_DEPLOYMENT: '{}' })).toThrow();
  });
});

describe('USDC、OT 与结果工具', () => {
  it('精确转换 ERC-20 与原生 USDC，并向下舍弃不足一个最小单位的余额', () => {
    const erc20 = parseUsdc('12.345678');
    const native = parseNativeUsdc('12.345678000000000001');
    expect(erc20).toBe(12_345_678n);
    expect(native).toBe(12_345_678_000_000_000_001n);
    expect(usdcErc20ToNative(erc20)).toBe(native - 1n);
    expect(nativeUsdcToErc20(native)).toBe(erc20);
    expect(formatUsdc(erc20)).toBe('12.345678');
    expect(formatNativeUsdc(native)).toBe('12.345678000000000001');
    expect(() => parseUsdc('1.1234567')).toThrow();
    expect(() => parseUsdc('1e6')).toThrow();
    expect(() => nativeUsdcToErc20(-1n)).toThrow();
  });

  it('使用 18 位 OT 并向下取到 tick 倍数', () => {
    const tick = parseOt('0.01');
    expect(parseOt('1')).toBe(10n ** 18n);
    expect(
      formatOt(roundDownToTick(parseOt('0.123456789012345678'), tick)),
    ).toBe('0.12');
    expect(roundDownToTick(tick, tick)).toBe(tick);
    expect(roundDownToTick(1n, tick)).toBe(0n);
    expect(() => roundDownToTick(1n, 0n)).toThrow();
  });

  it('按 uint256 位掩码确定任意一个对应结果是否命中', () => {
    const answer = toTokenId(0) | toTokenId(7);
    expect(toTokenId(7)).toBe(128n);
    expect(isWinner(answer, toTokenId(7))).toBe(true);
    expect(isWinner(answer, toTokenId(1))).toBe(false);
    expect(getAllOutcomeMask(8)).toBe(255n);
    expect(getAllOutcomeMask(0)).toBe(0n);
    expect(getAllOutcomeMask(256) & toTokenId(255)).toBe(toTokenId(255));
    expect(() => toTokenId(256)).toThrow();
    expect(() => toTokenId(-1)).toThrow();
  });

  it('归一化价格并按指定精度向下取整', () => {
    expect(impliedProbabilities([2n, 3n], 100n)).toEqual([40n, 60n]);
    expect(impliedProbabilities([1n, 1n, 1n], 100n)).toEqual([33n, 33n, 33n]);
    expect(impliedProbabilities([0n, 0n])).toEqual([0n, 0n]);
    expect(impliedProbabilities([1n])).toEqual([10n ** 18n]);
    expect(() => impliedProbabilities([-1n])).toThrow();
  });

  it('在 Date 与链上秒级时间戳间转换', () => {
    const date = new Date('2026-12-07T12:34:56.987Z');
    expect(fromUnixSeconds(toUnixSeconds(date)).toISOString()).toBe(
      '2026-12-07T12:34:56.000Z',
    );
    expect(toUnixSeconds(new Date(-1))).toBe(-1n);
    expect(() => toUnixSeconds(new Date(NaN))).toThrow();
  });
});
