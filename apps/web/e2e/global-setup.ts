import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { request as forwardHttp } from 'node:http';
import { createServer, request as requestHttps } from 'node:https';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { request } from '@playwright/test';
import {
  createArcAnvilFixture,
  testAccount,
  testAccountKey,
} from '../test/anvil-fixture';
import {
  json,
  localChain,
  question,
  seedTitle,
  screenshotTitle,
  signAdminSession,
  tick,
} from './local-runtime';

const exec = promisify(execFile);
const host = '127.0.0.1';
const web = fileURLToPath(new URL('../', import.meta.url));
const toolsEnv = {
  NODE_ENV: 'production' as const,
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  LC_ALL: 'C',
  NEXT_TELEMETRY_DISABLED: '1',
};

async function freePort() {
  const socket = createSocket();
  const port = await new Promise<number>((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, host, () => {
      const address = socket.address();
      if (!address || typeof address === 'string')
        return reject(new Error('无法分配测试端口'));
      resolve(address.port);
    });
  });
  await new Promise<void>((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function runService(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const child = spawn(bin, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  let output = '';
  let invalidHookCall = false;
  let exited = false;
  child.once('error', (error) => {
    output += error.message;
    exited = true;
  });
  child.once('exit', () => {
    exited = true;
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (line: string) => {
      output = (output + line).slice(-8000);
      invalidHookCall ||= output.includes('Invalid hook call');
      if (process.env.E2E_VERBOSE === '1') process.stderr.write(line);
    });
  }
  return {
    checkReactLogs() {
      if (invalidHookCall)
        throw new Error('Next.js 运行日志出现 Invalid hook call');
    },
    async ready(probe: () => Promise<boolean>) {
      for (let attempt = 0; attempt < 150 && !exited; attempt++) {
        if (await probe().catch(() => false)) return;
        await delay(200);
      }
      throw new Error(`本地服务 ${bin} 未就绪\n${output}`);
    },
    async stop() {
      child.kill('SIGINT');
      const kill = setTimeout(() => child.kill('SIGKILL'), 5_000);
      try {
        await closed;
      } finally {
        clearTimeout(kill);
      }
    },
  };
}

async function stageWeb(project: string) {
  // Next 会自行读取项目环境文件。仅复制构建入口和应用源码，隔离原工作区。
  const paths = [
    'src',
    'messages',
    'content',
    'package.json',
    'next.config.ts',
    'postcss.config.mjs',
    'tsconfig.json',
    'drizzle',
    'drizzle.config.ts',
  ];
  await Promise.all(
    paths.map((path) =>
      cp(join(web, path), join(project, path), {
        recursive: true,
        filter: (source) => !basename(source).startsWith('.env'),
      }),
    ),
  );
  await symlink(
    join(web, 'node_modules'),
    join(project, 'node_modules'),
    'dir',
  );
}

function secureProbe(url: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = requestHttps(
      url,
      { rejectUnauthorized: false, timeout: 2_000 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request
      .on('error', reject)
      .on('timeout', () => request.destroy(new Error('HTTPS 探测超时')));
    request.end();
  });
}

async function seedMarket(origin: string) {
  const api = await request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
  });
  try {
    await signAdminSession(api);
    const { rpc, advanceTo } = localChain();
    const opens =
      Math.max(
        Number((await rpc.getBlock()).timestamp),
        Math.ceil(Date.now() / 1000),
      ) + 12;
    const stamp = (value: number) => new Date(value * 1_000).toISOString();
    const fixtures = [
      { key: 'E2E_MARKET', title: seedTitle, duration: 900 },
      { key: 'E2E_PAGES_MARKET', title: screenshotTitle, duration: 7 * 86_400 },
    ];
    const questions = [];
    for (const { key, title, duration } of fixtures) {
      const { id } = await json<{ id: string }>(
        await api.post('/api/admin/questions', {
          data: {
            chainTitle: title.en,
            title,
            outcomes: [
              { zh: '是', en: 'Yes' },
              { zh: '否', en: 'No' },
            ],
            category: 'e2e',
            opensAt: stamp(opens),
            closesAt: stamp(opens + duration),
            evidenceRequirements: '以本地夹具提供的资料判定。',
            otSeed: '3000000000000000000000',
            maxSeedSpend: '20000000',
            status: 'scheduled',
          },
        }),
        201,
      );
      questions.push({ key, id });
    }
    await tick(api);
    for (const { key, id } of questions) {
      const opened = await question(api, id);
      if (opened.status !== 'opened' || !opened.market)
        throw new Error(`演示市场开市失败（${opened.status}）`);
      process.env[key] = opened.market;
    }
    await advanceTo(BigInt(opens));
    await tick(api);
    // 合约与 SSR 分别使用链上时间和应用时钟。
    await delay(Math.max(0, opens * 1_000 - Date.now()));
  } finally {
    await api.dispose();
  }
}

export default async function globalSetup() {
  const started = Date.now();
  const cleanup: Array<() => Promise<unknown>> = [];
  async function stopAll() {
    const failures: unknown[] = [];
    for (const stop of cleanup.reverse()) {
      try {
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, '端到端夹具清理失败');
  }

  try {
    const root = await mkdtemp(join(tmpdir(), 'kismet-e2e-'));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    // 与 Web 位于相同的 pnpm 工作区，保留 Turbopack 的依赖解析路径。
    const project = await mkdtemp(
      join(dirname(web.replace(/\/$/, '')), '.web-e2e-'),
    );
    cleanup.push(() => rm(project, { recursive: true, force: true }));
    const port = await freePort();
    const chain = await createArcAnvilFixture();
    cleanup.push(chain.stop);
    await stageWeb(project);

    const pg = join(root, 'pg');
    const pgUser = 'kismet_e2e';
    const database = `postgresql://${pgUser}@${host}:${port}/postgres`;
    await exec(
      'initdb',
      ['-D', pg, '-U', pgUser, '-A', 'trust', '--no-locale', '-E', 'UTF8'],
      { env: toolsEnv },
    );
    const postgres = runService(
      'postgres',
      ['-D', pg, '-h', host, '-p', String(port), '-k', root],
      root,
      toolsEnv,
    );
    cleanup.push(postgres.stop);
    await postgres.ready(async () => {
      await exec(
        'pg_isready',
        ['-h', host, '-p', String(port), '-U', pgUser, '-d', 'postgres'],
        {
          env: toolsEnv,
          timeout: 2_000,
        },
      );
      return true;
    });
    await exec(join(web, 'node_modules/.bin/drizzle-kit'), ['migrate'], {
      cwd: project,
      env: { ...toolsEnv, DATABASE_URL: database },
      timeout: 60_000,
    });

    const nextPort = await freePort();
    const keyPath = join(root, 'localhost.key');
    const certPath = join(root, 'localhost.pem');
    await exec(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${host}`,
        '-keyout',
        keyPath,
        '-out',
        certPath,
      ],
      { env: toolsEnv, timeout: 20_000 },
    );
    const edge = createServer(
      { key: await readFile(keyPath), cert: await readFile(certPath) },
      (request, response) => {
        const upstream = forwardHttp(
          {
            hostname: host,
            port: nextPort,
            path: request.url,
            method: request.method,
            headers: { ...request.headers, 'x-forwarded-proto': 'https' },
          },
          (incoming) => {
            response.writeHead(incoming.statusCode ?? 502, incoming.headers);
            incoming.pipe(response);
          },
        );
        upstream.on('error', () => {
          response.statusCode = 502;
          response.end();
        });
        request.pipe(upstream);
      },
    );
    const origin = await new Promise<string>((resolve, reject) => {
      edge.once('error', reject);
      edge.listen(0, host, () => {
        const address = edge.address();
        if (!address || typeof address === 'string')
          return reject(new Error('HTTPS 代理端口无效'));
        resolve(`https://${host}:${address.port}`);
      });
    });
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          edge.close(() => resolve());
          edge.closeAllConnections();
        }),
    );

    const cronSecret = randomBytes(24).toString('hex');
    const env = {
      ...toolsEnv,
      DATABASE_URL: database,
      KISMET_DEPLOYMENT: 'local',
      KISMET_LOCAL_DEPLOYMENT: chain.manifest,
      ARC_RPC_URL: chain.rpcUrl,
      ADMIN_SIWE_URI: origin,
      ADMIN_ALLOWED_ADDRESSES: testAccount(7).address,
      HOT_WALLET_PRIVATE_KEY: testAccountKey(1),
      BADGE_SIGNER_PRIVATE_KEY: testAccountKey(6),
      FINALISER_SAFE_ADDRESS: chain.safe,
      CRON_SECRET: cronSecret,
      TRUST_PROXY: 'true',
      RESTRICTED_COUNTRIES: 'US',
      RESTRICT_READS: 'false',
      ADMIN_ALLOW_RESTRICTED: 'true',
    };
    const next = join(web, 'node_modules/next/dist/bin/next');
    const build = await exec(process.execPath, [next, 'build'], {
      cwd: project,
      env,
      timeout: 240_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (process.env.E2E_VERBOSE === '1')
      process.stderr.write(build.stdout + build.stderr);
    const app = runService(
      process.execPath,
      [next, 'start', '--hostname', host, '--port', String(nextPort)],
      project,
      env,
    );
    cleanup.push(async () => {
      await app.stop();
      app.checkReactLogs();
    });
    await app.ready(() => secureProbe(`${origin}/zh/terms`));

    Object.assign(process.env, {
      E2E_BASE_URL: origin,
      E2E_RPC_URL: chain.rpcUrl,
      E2E_WALLET_PRIVATE_KEY: testAccountKey(7),
      E2E_CRON_SECRET: cronSecret,
      E2E_LOCAL_DEPLOYMENT: chain.manifest,
      E2E_RUNTIME_DIR: root,
      E2E_DATABASE_URL: database,
    });
    await seedMarket(origin);
    console.log(
      `本地端到端夹具就绪（${((Date.now() - started) / 1000).toFixed(1)} 秒）`,
    );
    return stopAll;
  } catch (error) {
    await stopAll();
    throw error;
  }
}
