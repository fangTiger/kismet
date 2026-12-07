import { execFile, spawn } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getAddress } from 'viem';
import type { Address } from 'viem';
import type { TestProject } from 'vitest/node';
import { getDeployment } from '../src/deployment.js';

declare module 'vitest' {
  export interface ProvidedContext {
    anvilRpcUrl: string;
    powerCurve: Address;
    powerMarket: Address;
  }
}

const run = promisify(execFile);
const contracts = fileURLToPath(
  new URL('../../../contracts/', import.meta.url),
);
const deployer = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const deploymentScript = 'script/SdkPowerCurve.s.sol';

async function startAnvil() {
  const anvil = spawn(
    'anvil',
    [
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--chain-id',
      '31337',
      '--hardfork',
      'cancun',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const closed = new Promise<void>((resolve) =>
    anvil.once('close', () => resolve()),
  );
  const stop = async () => {
    anvil.kill();
    await closed;
  };
  let stderr = '';
  anvil.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  try {
    const address = await new Promise<string>((resolve, reject) => {
      let output = '';
      const cleanup = () => {
        clearTimeout(timer);
        anvil.stdout.off('data', onData);
        anvil.off('close', onClose);
      };
      const onClose = (code: number | null) => {
        cleanup();
        reject(new Error(`Anvil 在启动时退出（${code}）：${stderr.trim()}`));
      };
      const onData = (chunk: string) => {
        output += chunk;
        const address = /Listening on (127\.0\.0\.1:\d+)\r?\n/.exec(
          output,
        )?.[1];
        if (address) {
          cleanup();
          resolve(address);
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`等待 Anvil 启动超时：${stderr.trim()}`));
      }, 10_000);
      anvil.once('error', (error) => {
        cleanup();
        reject(error);
      });
      anvil.once('close', onClose);
      anvil.stdout.setEncoding('utf8').on('data', onData);
    });
    // 持续消耗 stdout，避免 RPC 日志填满管道。
    anvil.stdout.resume();
    return { rpcUrl: `http://${address}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function deployPowerCurve(rpcUrl: string) {
  const root = await mkdtemp(join(tmpdir(), 'kismet-sdk-forge-'));
  try {
    // Forge 在独立的临时工程中工作，只复制编译所需的源码和配置。
    const paths = [
      'src',
      'lib/forge-std/src',
      'lib/openzeppelin-contracts/contracts',
      'lib/openzeppelin-contracts-upgradeable/contracts',
      'lib/solady/src',
      'foundry.toml',
      'remappings.txt',
      deploymentScript,
    ];
    await Promise.all(
      paths.map((path) =>
        cp(join(contracts, path), join(root, path), { recursive: true }),
      ),
    );
    const { curveParams, protocolFeeRate } = getDeployment('release').config;
    const { stdout } = await run(
      'forge',
      [
        'script',
        '--offline',
        '--use',
        '0.8.30',
        '--root',
        root,
        `${deploymentScript}:SdkPowerCurve`,
        '--sig',
        'run(uint256[8],uint80)',
        `[${curveParams.join(',')}]`,
        protocolFeeRate.toString(),
        '--rpc-url',
        rpcUrl,
        '--no-storage-caching',
        '--sender',
        deployer,
        '--unlocked',
        '--broadcast',
        '--color',
        'never',
      ],
      { cwd: root, timeout: 90_000 },
    );
    const curve = /SDK_POWER_CURVE\s+(0x[0-9a-f]{40})/i.exec(stdout)?.[1];
    const market = /SDK_POWER_MARKET\s+(0x[0-9a-f]{40})/i.exec(stdout)?.[1];
    if (!curve || !market)
      throw new Error('Forge 输出缺少 PowerCurve 或市场夹具地址');
    return { curve: getAddress(curve), market: getAddress(market) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export default async function setup(project: TestProject) {
  const { rpcUrl, stop } = await startAnvil();
  try {
    const { curve, market } = await deployPowerCurve(rpcUrl);
    project.provide('anvilRpcUrl', rpcUrl);
    project.provide('powerCurve', curve);
    project.provide('powerMarket', market);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
