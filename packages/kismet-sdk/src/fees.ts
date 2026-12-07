import { parseGwei } from 'viem';

export const ARC_PRIORITY_FEE = parseGwei('1');
export const ARC_MAX_FEE_FLOOR = parseGwei('40');
export const ARC_BASE_FEE_MULTIPLIER = 2n;

export interface TransactionFees {
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

export function arcTransactionFees(
  baseFee: bigint,
  {
    priority = ARC_PRIORITY_FEE,
    floor = ARC_MAX_FEE_FLOOR,
    multiplier = ARC_BASE_FEE_MULTIPLIER,
  } = {},
): TransactionFees {
  const scaled = baseFee * multiplier;
  const minimum = floor > priority ? floor : priority;
  return {
    maxPriorityFeePerGas: priority,
    maxFeePerGas: scaled > minimum ? scaled : minimum,
  };
}
