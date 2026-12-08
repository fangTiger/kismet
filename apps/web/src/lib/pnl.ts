export function pnlReturn(value: bigint, cost: bigint): number | null {
  return cost === 0n ? null : (Number(value) / Number(cost)) * 100;
}
