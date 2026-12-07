import { formatUnits, parseUnits } from 'viem';

export const USDC_DECIMALS = 6;
export const NATIVE_USDC_DECIMALS = 18;
export const OT_DECIMALS = 18;

const USDC_SCALE = 10n ** BigInt(NATIVE_USDC_DECIMALS - USDC_DECIMALS);

function parseAmount(value: string, decimals: number): bigint {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
    throw new RangeError('金额必须是非负十进制数');
  }
  const fractional = value.split('.')[1]?.replace(/0+$/, '') ?? '';
  if (fractional.length > decimals) {
    throw new RangeError(`金额最多支持 ${decimals} 位小数`);
  }
  return parseUnits(value, decimals);
}

export const parseUsdc = (value: string) => parseAmount(value, USDC_DECIMALS);
export const parseNativeUsdc = (value: string) =>
  parseAmount(value, NATIVE_USDC_DECIMALS);
export const parseOt = (value: string) => parseAmount(value, OT_DECIMALS);

export const formatUsdc = (value: bigint) => formatUnits(value, USDC_DECIMALS);
export const formatNativeUsdc = (value: bigint) =>
  formatUnits(value, NATIVE_USDC_DECIMALS);
export const formatOt = (value: bigint) => formatUnits(value, OT_DECIMALS);

export function usdcErc20ToNative(amount: bigint): bigint {
  if (amount < 0n) throw new RangeError('金额必须为非负数');
  return amount * USDC_SCALE;
}

export function nativeUsdcToErc20(amount: bigint): bigint {
  if (amount < 0n) throw new RangeError('金额必须为非负数');
  return amount / USDC_SCALE;
}

export function roundDownToTick(amount: bigint, tick: bigint): bigint {
  if (amount < 0n || tick <= 0n)
    throw new RangeError('OT 数量必须非负且 tick 必须为正数');
  return amount - (amount % tick);
}
