import { execFile, spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createArcTestnet,
  ARC_TESTNET_CHAIN_ID,
  ftControllerV2Abi,
  ftDisputeRegistryAbi,
  ftMarketV2Abi,
  getDeployment,
  kismetAdaptorAbi,
  kismetBadgeAbi,
  kismetRouterAbi,
} from 'kismet-sdk';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  http,
  maxUint256,
  parseAbi,
  parseEventLogs,
  parseEther,
  toHex,
  type Address,
  type Hash,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

const CONTRACTS = fileURLToPath(
  new URL('../../../contracts/', import.meta.url),
);
const TEST_MNEMONIC =
  'test test test test test test test test test test test junk';
const exec = promisify(execFile);
const DISPUTE_WINDOW = 60;
const SEED = parseEther('10000');
const BUY = parseEther('10000');
const SELL = parseEther('2000');
const EXTERNAL_TRANSFER = 314159n;
const YES = 1n;
const NO = 2n;
const mockCollateralAbi = [
  ...erc20Abi,
  ...parseAbi(['function mint(address, uint256)']),
];
const ARC_USDC = '0x3600000000000000000000000000000000000000';
const MULTISEND = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2';

export async function startAnvil(chainId: number = foundry.id) {
  const child = spawn(
    'anvil',
    [
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--chain-id',
      chainId.toString(),
      '--hardfork',
      'cancun',
      '--mnemonic',
      TEST_MNEMONIC,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  const stop = async () => {
    child.kill();
    await closed;
  };
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (data: string) => {
    stderr = (stderr + data).slice(-4000);
  });
  try {
    const rpcUrl = await new Promise<string>((resolve, reject) => {
      let output = '';
      const cleanup = () => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
      };
      const onData = (data: string) => {
        output = (output + data).slice(-4000);
        const host = /Listening on (127\.0\.0\.1:\d+)\r?\n/.exec(output)?.[1];
        if (host) {
          cleanup();
          resolve(`http://${host}`);
        }
      };
      const timer = setTimeout(
        () => reject(new Error('等待本地 Anvil 启动超时')),
        10_000,
      );
      child.stdout.setEncoding('utf8').on('data', onData);
      child.once('error', (error) => {
        cleanup();
        reject(error);
      });
      child.once('close', (code) => {
        cleanup();
        reject(new Error(`本地 Anvil 提前退出（${code}）\n${stderr}`));
      });
    });
    child.stdout.resume();
    return { rpcUrl, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export function testAccount(addressIndex: number) {
  return mnemonicToAccount(TEST_MNEMONIC, { addressIndex });
}

export function testAccountKey(addressIndex: number) {
  const key = testAccount(addressIndex).getHdKey().privateKey;
  if (!key) throw new Error('本地 Anvil 测试账户缺少私钥');
  return toHex(key);
}

interface DeploymentManifest {
  chainId: number;
  startBlock: number;
  addresses: Record<
    | 'controller'
    | 'controllerProxyAdmin'
    | 'router'
    | 'routerProxyAdmin'
    | 'adaptor'
    | 'disputeRegistry'
    | 'badge'
    | 'curve'
    | 'lens',
    Address
  >;
}

async function deploy(rpcUrl: string, chainId: number = foundry.id) {
  const root = await mkdtemp(join(tmpdir(), 'kismet-indexer-forge-'));
  const deployer = testAccount(0);
  const hotWallet = testAccount(1).address;
  let highPriv = testAccount(2).address;
  const arc = chainId === ARC_TESTNET_CHAIN_ID;
  const treasury = testAccount(4).address;
  const integrator = testAccount(5).address;
  const signer = testAccount(6);
  try {
    // 在临时工程运行发布脚本，且只复制编译需要的文件。
    const paths = [
      'src',
      'foundry.toml',
      'remappings.txt',
      'script/Deploy.s.sol',
      'script/Deployment.s.sol',
      'test/utils/MockCollateral.sol',
      ...(arc ? ['test/utils/DrillSafeFixture.sol'] : []),
      'lib/forge-std/src',
      'lib/solady/src',
      'lib/openzeppelin-contracts/contracts',
      'lib/openzeppelin-contracts-upgradeable/contracts',
    ];
    await Promise.all(
      paths.map((path) =>
        cp(join(CONTRACTS, path), join(root, path), { recursive: true }),
      ),
    );
    const localEnv = {
      PATH: process.env.PATH,
      NODE_ENV: 'test' as const,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    };
    const options = {
      cwd: root,
      env: localEnv,
      timeout: 90_000,
      maxBuffer: 2 * 1024 * 1024,
    };
    const rpcOptions = ['--offline', '--use', '0.8.30', '--rpc-url', rpcUrl];
    async function create(contract: string, ...args: string[]) {
      const { stdout } = await exec('forge', [
        'create', contract, ...rpcOptions, '--broadcast', '--unlocked',
        '--from', deployer.address, '--json',
        ...(args.length ? ['--constructor-args', ...args] : []),
      ], options);
      return getAddress((JSON.parse(stdout) as { deployedTo: string }).deployedTo);
    }

    let collateral = await create('test/utils/MockCollateral.sol:MockCollateral', 'Mock USDC', 'mUSDC', '6');
    if (arc) {
      const chain = createArcTestnet({ rpcUrl, env: {} });
      const rpc = createPublicClient({ chain, transport: http(rpcUrl) });
      const anvil = createTestClient({ chain, mode: 'anvil', transport: http(rpcUrl) });
      async function copyRuntime(from: Address, address: Address) {
        const bytecode = await rpc.getCode({ address: from });
        if (!bytecode || bytecode === '0x') throw new Error(`本地夹具缺少合约代码：${from}`);
        await anvil.setCode({ address, bytecode });
      }
      // Arc 部署入口核对抵押品及 Safe；只在本地链布置这些夹具。
      await copyRuntime(collateral, ARC_USDC);
      collateral = ARC_USDC;
      const owners = [5, 8, 9].map((index) => testAccount(index).address);
      highPriv = await create('test/utils/DrillSafeFixture.sol:DrillSafeFixture', `[${owners.join(',')}]`);
      const multisend = await create('test/utils/DrillSafeFixture.sol:MultiSendCallOnlyFixture');
      await copyRuntime(multisend, MULTISEND);
    }
    const localDeployment = {
      ...options,
      env: {
        ...localEnv,
        PRIVATE_KEY: testAccountKey(0),
        HIGH_PRIV: highPriv,
        HOT_WALLET: hotWallet,
        TREASURY: treasury,
        INTEGRATOR: integrator,
        BADGE_SIGNER: signer.address,
        DRILL_DEPLOYMENT: 'true',
        DISPUTE_WINDOW: DISPUTE_WINDOW.toString(),
        COLLATERAL: collateral,
      },
    };
    const script = [
      'script',
      'script/Deploy.s.sol:Deploy',
      ...rpcOptions,
      '--no-storage-caching',
      '--color',
      'never',
    ];
    await exec('forge', [...script, '--broadcast', '--slow'], localDeployment);
    await exec('forge', [...script, '--sig', 'record()'], localDeployment);
    const record = await readFile(join(root, 'deployments', `${chainId}.drill.json`), 'utf8');
    const manifest = JSON.parse(record) as DeploymentManifest;
    const { curveParams } = getDeployment('release').config;
    const deployment = {
      ...manifest,
      config: {
        collateral,
        treasury,
        curveParams,
        disputeWindow: DISPUTE_WINDOW,
      },
    };
    return {
      deployment,
      record,
      deployer: deployer.address,
      hotWallet,
      highPriv,
      signer,
    };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

export async function createArcAnvilFixture() {
  const { rpcUrl, stop } = await startAnvil(ARC_TESTNET_CHAIN_ID);
  try {
    const { record, deployment, deployer, hotWallet, highPriv } = await deploy(rpcUrl, ARC_TESTNET_CHAIN_ID);
    const chain = createArcTestnet({ rpcUrl, env: {} });
    const rpc = createPublicClient({ chain, transport: http(rpcUrl) });
    const wallet = createWalletClient({ chain, transport: http(rpcUrl) });
    const trader = testAccount(7).address;
    for (const account of [hotWallet, trader]) {
      const hash = await wallet.writeContract({
        account: deployer, address: deployment.config.collateral,
        abi: mockCollateralAbi, functionName: 'mint',
        args: [account, 10_000_000_000n],
      });
      const receipt = await rpc.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('本地测试账户注资失败');
    }
    // 保留 Foundry JSON 中超过 JS 安全整数范围的原始十进制字面量。
    const manifest = JSON.parse(record, (key, value, context?: { source: string }) => {
      if (typeof value !== 'number') return value;
      if (Number.isSafeInteger(value)) return key === 'protocolFeeRate' ? String(value) : value;
      if (!context) throw new Error('当前 Node.js 无法精确保留 Foundry 部署记录的大整数');
      return context.source;
    });
    manifest.config.curveParams = manifest.config.curveParams.map(String);
    return { rpcUrl, stop, manifest: JSON.stringify(manifest), safe: highPriv };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function createAnvilFixture({ portfolioClaims = false } = {}) {
  const { rpcUrl, stop } = await startAnvil();
  try {
    const { deployment, deployer, hotWallet, highPriv, signer } =
      await deploy(rpcUrl);
    const { controller, adaptor, router, disputeRegistry, badge, curve } =
      deployment.addresses;
    const { treasury, collateral } = deployment.config;
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl),
    });
    const wallet = createWalletClient({
      chain: foundry,
      transport: http(rpcUrl),
    });
    const testClient = createTestClient({
      chain: foundry,
      mode: 'anvil',
      transport: http(rpcUrl),
    });
    const trader = testAccount(7).address;
    const recipient = testAccount(8).address;
    const token = { address: collateral, abi: mockCollateralAbi } as const;
    const adaptorContract = {
      address: adaptor,
      abi: kismetAdaptorAbi,
    } as const;
    const routerContract = { address: router, abi: kismetRouterAbi } as const;
    const badgeContract = { address: badge, abi: kismetBadgeAbi } as const;

    async function confirm(hash: Promise<Hash>) {
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await hash,
      });
      if (receipt.status !== 'success')
        throw new Error(`Anvil 夹具交易失败：${receipt.transactionHash}`);
      return receipt;
    }

    const marketContract = (address: Address) =>
      ({ address, abi: ftMarketV2Abi }) as const;
    const now = (await publicClient.getBlock()).timestamp;
    const end = now + 600n;
    async function moveTime(timestamp: bigint) {
      await testClient.setNextBlockTimestamp({ timestamp });
      await testClient.mine({ blocks: 1 });
    }
    async function openMarket(title: string, outcomeNames = ['是', '否']) {
      const receipt = await confirm(
        wallet.writeContract({
          ...adaptorContract,
          account: hotWallet,
          functionName: 'createMarket',
          args: [
            {
              timestampEnd: end,
              title,
              ancillaryData: '0x',
              imageUri: '',
              outcomeNames,
              outcomeImageUris: outcomeNames.map(() => ''),
            },
            { timestampStart: now, parentTokenId: 0n, collateral, curve },
            SEED,
          ],
        }),
      );
      const [created] = parseEventLogs({
        abi: ftControllerV2Abi,
        eventName: 'CreateNewMarket',
        logs: receipt.logs,
      });
      if (!created || getAddress(created.address) !== getAddress(controller))
        throw new Error('Anvil 开市交易缺少 Controller CreateNewMarket 事件');
      return {
        address: created.args.market,
        questionId: created.args.questionId,
        receipt,
      };
    }
    async function approveOperator(market: Address, account: Address) {
      await confirm(
        wallet.writeContract({
          ...marketContract(market),
          account,
          functionName: 'setOperator',
          args: [router, true],
        }),
      );
    }
    function buyOt(market: Address, tokenId: bigint) {
      return confirm(
        wallet.writeContract({
          ...routerContract,
          account: trader,
          functionName: 'buyExactOt',
          args: [market, trader, tokenId, BUY, maxUint256, '0x'],
        }),
      );
    }
    function sellOt(market: Address, account: Address, amount: bigint) {
      return confirm(
        wallet.writeContract({
          ...routerContract,
          account,
          functionName: 'sellExactOt',
          args: [market, account, YES, amount, 1n, '0x'],
        }),
      );
    }
    function resolve(question: Hash, answer: bigint, evidence: string) {
      return confirm(
        wallet.writeContract({
          ...adaptorContract,
          account: hotWallet,
          functionName: 'resolve',
          args: [question, answer, evidence],
        }),
      );
    }
    function finalise(question: Hash) {
      return confirm(
        wallet.writeContract({
          ...adaptorContract,
          account: highPriv,
          functionName: 'finalise',
          args: [question],
        }),
      );
    }

    for (const [account, spender] of [
      [hotWallet, adaptor],
      [trader, router],
    ] as const) {
      await confirm(
        wallet.writeContract({
          ...token,
          account: deployer,
          functionName: 'mint',
          args: [account, 100_000_000_000n],
        }),
      );
      await confirm(
        wallet.writeContract({
          ...token,
          account,
          functionName: 'approve',
          args: [spender, maxUint256],
        }),
      );
    }
    const normal = await openMarket('正常终裁市场');
    const timeout = await openMarket('超时结算市场');
    const zeroSupply = await openMarket('零获胜供应市场');
    const portfolio = portfolioClaims ? {
      normal: await openMarket('投资组合正常领奖'),
      timeout: await openMarket('投资组合超时领奖', ['甲', '乙', '丙']),
    } : undefined;
    if (portfolio) {
      for (const tokenId of [1n, 2n]) await buyOt(portfolio.normal.address, tokenId);
      for (const tokenId of [1n, 2n, 4n]) await buyOt(portfolio.timeout.address, tokenId);
    }
    await approveOperator(normal.address, trader);
    const buy = await buyOt(normal.address, YES);
    const sell = await sellOt(normal.address, trader, SELL);
    const zeroSupplyBuy = await buyOt(zeroSupply.address, NO);
    await approveOperator(zeroSupply.address, treasury);
    const zeroSupplySell = await sellOt(zeroSupply.address, treasury, SEED);
    const externalIn = await confirm(
      wallet.writeContract({
        ...token,
        account: trader,
        functionName: 'transfer',
        args: [normal.address, EXTERNAL_TRANSFER],
      }),
    );
    const skim = await confirm(
      wallet.writeContract({
        ...marketContract(normal.address),
        account: trader,
        functionName: 'skim',
      }),
    );

    const expiry = end + 900n;
    const signature = await signer.signTypedData({
      domain: {
        name: 'KismetBadge',
        version: '1',
        chainId: foundry.id,
        verifyingContract: badge,
      },
      types: {
        Claim: [
          { name: 'recipient', type: 'address' },
          { name: 'badgeType', type: 'uint256' },
          { name: 'expiry', type: 'uint256' },
        ],
      },
      primaryType: 'Claim',
      message: { recipient: trader, badgeType: 1n, expiry },
    });
    const badgeClaim = await confirm(
      wallet.writeContract({
        ...badgeContract,
        account: trader,
        functionName: 'claim',
        args: [1n, expiry, signature],
      }),
    );

    await moveTime(end);
    const firstResolve = await resolve(
      normal.questionId,
      YES,
      'ipfs://initial',
    );
    const dispute = await confirm(
      wallet.writeContract({
        address: disputeRegistry,
        abi: ftDisputeRegistryAbi,
        account: trader,
        functionName: 'postDispute',
        args: [normal.questionId, '0x1234', NO],
      }),
    );
    const unresolve = await confirm(
      wallet.writeContract({
        ...adaptorContract,
        account: hotWallet,
        functionName: 'unresolve',
        args: [normal.questionId],
      }),
    );
    const correction = await resolve(normal.questionId, NO, 'ipfs://corrected');
    const emergency = await confirm(
      wallet.writeContract({
        ...adaptorContract,
        account: highPriv,
        functionName: 'emergencyResolve',
        args: [normal.questionId, YES, 'ipfs://emergency'],
      }),
    );
    await resolve(zeroSupply.questionId, YES, 'ipfs://zero-supply');
    if (portfolio) await resolve(portfolio.normal.questionId, YES, 'ipfs://portfolio');
    await moveTime(
      (await publicClient.getBlock()).timestamp + BigInt(DISPUTE_WINDOW),
    );
    const normalFinalise = await finalise(normal.questionId);
    await finalise(zeroSupply.questionId);
    if (portfolio) await finalise(portfolio.normal.questionId);

    const claim = await confirm(
      wallet.writeContract({
        ...routerContract,
        account: trader,
        functionName: 'claimAllSimple',
        args: [normal.address, recipient],
      }),
    );
    const zeroSupplyClaim = await confirm(
      wallet.writeContract({
        ...marketContract(zeroSupply.address),
        account: trader,
        functionName: 'claim',
        args: [recipient, [NO], [BUY]],
      }),
    );
    await moveTime(end + 7n * 86_400n);
    const timeoutSettlement = await confirm(
      wallet.writeContract({
        ...adaptorContract,
        account: trader,
        functionName: 'settleTimeout',
        args: [timeout.questionId],
      }),
    );

    if (portfolio) {
      await confirm(wallet.writeContract({
        ...adaptorContract,
        account: trader,
        functionName: 'settleTimeout',
        args: [portfolio.timeout.questionId],
      }));
    }

    return {
      rpcUrl,
      stop,
      deployment,
      portfolio: portfolio && { normal: portfolio.normal.address, timeout: portfolio.timeout.address },
      curve,
      trader,
      recipient,
      seed: SEED,
      hotWalletPrivateKey: toHex(testAccount(1).getHdKey().privateKey!),
      moveTime,
      buy,
      sell,
      claim,
      unresolve,
      normal,
      timeout,
      zeroSupply,
      externalIn,
      skim,
      zeroSupplyClaim,
      zeroSupplyBuy,
      zeroSupplySell,
      firstResolve,
      correction,
      emergency,
      normalFinalise,
      timeoutSettlement,
      badgeClaim,
      dispute,
      externalAmount: EXTERNAL_TRANSFER,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
