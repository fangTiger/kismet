// 此文件由 pnpm --filter kismet-sdk generate 生成。
export const blitzDeployment = {
  "addresses": {
    "blitz": "0x7e9B06120D29ca75ABC99D0d451F69d7C37f3479",
  },
  "chainId": 5042002,
  "config": {
    "admin": "0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf",
    "assets": ["0x4254430000000000000000000000000000000000000000000000000000000000", "0x4554480000000000000000000000000000000000000000000000000000000000", "0x534f4c0000000000000000000000000000000000000000000000000000000000"],
    "bettingBuffer": 2,
    "claimDelay": 120,
    "genesis": 1796716680,
    "guardian": "0x1Bd00422D640F478482103C5A81AB702AE18735b",
    "initialSigner": "0x6f61fd0971BC930a2427B23668EB88b34f4Cb125",
    "integrator": "0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf",
    "period": 60,
    "pricePrecision": 100000000n,
    "priceUpperBound": 1000000000000000000n,
    "protocolTreasury": "0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf",
    "settleMinDelay": 10,
    "timeout": 21600,
    "usdc": "0x3600000000000000000000000000000000000000",
  },
  "deploymentTx": "0xba1462a575c0227193b50d8d82a1d7abcf3565f8fec986aa472320e9408789f5",
  "startBlock": 76218551,
} as const;
