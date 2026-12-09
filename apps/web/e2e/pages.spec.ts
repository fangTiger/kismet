import { writeFile } from 'node:fs/promises';
import { expect, type Locator } from '@playwright/test';
import type { ReadResponse } from 'kismet-api';
import {
  calMarginalPrice,
  powerCurveParams,
  type Deployment,
} from 'kismet-sdk';
import { Pool } from 'pg';
import { injectWallet } from './injected-wallet';
import {
  connectWallet,
  json,
  localChain,
  screenshotTitle,
  signAdminSession,
  test,
} from './local-runtime';
import {
  DEFAULT_XP_RULES,
  makeXpSnapshot,
  xpChecksum,
} from '../src/server/points/rules';
import { testAccount, testAccountKey } from '../test/anvil-fixture';

const headings = {
  zh: {
    home: '信息市场',
    portfolio: '我的',
    leaderboard: '测试网 XP',
    admin: '题库',
    risk: '风险提示',
    invite: 'Kismet 邀请',
    resolutions: '判定',
    finalisations: '终裁',
    alerts: '告警',
    adminLogin: '运营登录',
    terms: '用户条款',
    region: '当前地区暂不开放',
    missing: '找不到页面',
  },
  en: {
    home: 'Information markets',
    portfolio: 'My portfolio',
    leaderboard: 'Testnet XP',
    admin: 'Question bank',
    risk: 'Risk disclosure',
    invite: 'Kismet invitation',
    resolutions: 'Resolutions',
    finalisations: 'Finalisations',
    alerts: 'Alerts',
    adminLogin: 'Operator sign-in',
    terms: 'Terms of use',
    region: 'Unavailable in your region',
    missing: 'Page not found',
  },
};

// 截图成交与主流程的真实链上成交使用不同地址，保证历史数据有独立时间线。
const screenshotWallet = testAccount(8);
const exampleXpWeek = '2026-07-23T00:00:00Z';
const exampleXpRules = { ...DEFAULT_XP_RULES, version: 'xp-page-fixture' };
const historyHashes = ['e1', 'e2'].map((byte) => `0x${byte.repeat(32)}`);
const examples = [
  [
    'tech',
    '首批商用量子计算机何时达到 1,000 逻辑量子位？',
    'When will a commercial quantum computer reach 1,000 logical qubits?',
  ],
  [
    'economy',
    '下月美国核心通胀率会低于 3% 吗？',
    'Will US core inflation fall below 3% next month?',
  ],
  [
    'sports',
    '本赛季联赛冠军将由哪支队伍获得？',
    'Which team will win the league this season?',
  ],
  [
    'culture',
    '本届电影节最佳影片将来自哪个地区？',
    'Which region will produce the festival’s best film?',
  ],
  [
    'crypto',
    'Arc 测试网本月会达到一百万笔日交易吗？',
    'Will Arc Testnet reach one million daily transactions this month?',
  ],
] as const;
const exampleAddresses = examples.map(
  (_, i) => `0x${(6201 + i).toString(16).padStart(40, '0')}`,
);
const exampleIds = examples.map(
  (_, i) => `0x${(6201 + i).toString(16).padStart(64, '0')}`,
);

async function seedExampleMarkets(
  pool: Pool,
  deployment: Deployment,
  templateMarket: string,
  now: number,
) {
  const { chainId } = deployment;
  const curve = powerCurveParams(deployment.config.curveParams);
  // 展示夹具仅写入本地索引库，不参与链上交易测试。
  for (const [index, [category, zh, en]] of examples.entries()) {
    const address = exampleAddresses[index]!;
    const id = exampleIds[index]!;
    const close = now + 86_400 * (index + 2);
    const start = now - 86_400;
    const outcomes =
      index === 2
        ? [
            { zh: '蓝队', en: 'Blue team' },
            { zh: '白队', en: 'White team' },
            { zh: '其他队伍', en: 'Other teams' },
          ]
        : index === 3
          ? [
              { zh: '亚洲', en: 'Asia' },
              { zh: '欧洲', en: 'Europe' },
              { zh: '其他地区', en: 'Other regions' },
            ]
          : [
              { zh: '是', en: 'Yes' },
              { zh: '否', en: 'No' },
            ];
    await pool.query(
      'insert into question (chain_id, question_id, oracle, creator, title, timestamp_end, ancillary_data) select $1, $2, oracle, creator, $4, $5, ancillary_data from question where chain_id=$1 and question_id=(select question_id from market where chain_id=$1 and market=$3)',
      [chainId, id, templateMarket, en, close],
    );
    await pool.query(
      'insert into market (chain_id, market, question_id, collateral, curve, timestamp_start, total_market_cap) select $1, $2, $3, collateral, curve, $5, $6 from market where chain_id=$1 and market=$4',
      [
        chainId,
        address,
        id,
        templateMarket,
        start,
        800_000_000 + index * 300_000_000,
      ],
    );
    await pool.query(
      "insert into question_bank (id, chain_title, title, outcomes, category, opens_at, closes_at, evidence_requirements, ot_seed, max_seed_spend, status, question_id, market) values ($1, $2, $3::jsonb, $4::jsonb, $5, to_timestamp($6), to_timestamp($7), '', 1, 1, 'opened', $8, $9)",
      [
        `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        en,
        JSON.stringify({ zh, en }),
        JSON.stringify(outcomes),
        category,
        start,
        close,
        id,
        address,
      ],
    );
    for (const [outcome, name] of outcomes.entries()) {
      const token = 2 ** outcome;
      const quantity =
        BigInt(6500 + (index + 1) * 1250 + outcome * 3800) * 10n ** 18n;
      await pool.query(
        'insert into outcome (chain_id, question_id, token_id, name) values ($1, $2, $3, $4)',
        [chainId, id, token, name.en],
      );
      await pool.query(
        'insert into outcome_supply (chain_id, market, token_id, supply) values ($1, $2, $3, $4)',
        [chainId, address, token, quantity.toString()],
      );
      const baseline =
        (calMarginalPrice(curve, quantity) *
          BigInt(95 + index * 3 + outcome * 2)) /
        100n;
      const reference = `0x${(0x6240 + index * 3 + outcome).toString(16).padStart(64, '0')}`;
      await pool.query(
        'insert into price_point (chain_id, tx_hash, log_index, block_number, transaction_index, block_timestamp, market, token_id, supply, price) values ($1,$2,0,1,0,$3,$4,$5,$6,$7)',
        [
          chainId,
          reference,
          start - 3600,
          address,
          token,
          quantity.toString(),
          baseline.toString(),
        ],
      );
    }
  }
}

let historyDates: string[];
let originalOpen: string | undefined;
const chartHashes = Array.from(
  { length: 24 },
  (_, i) => `0x${(0xc110 + i).toString(16).padStart(64, '0')}`,
);

async function seedChart(
  pool: Pool,
  chainId: number,
  market: string,
  now: number,
) {
  const prior = await pool.query<{ timestamp_start: string }>(
    'select timestamp_start from market where chain_id=$1 and market=$2',
    [chainId, market],
  );
  originalOpen = prior.rows[0]?.timestamp_start;
  // 截图曲线使用可复现的价格点，交易仍使用独立的真实合约状态。
  const start = now - 48 * 3_600;
  await pool.query(
    'update market set timestamp_start=$3 where chain_id=$1 and market=$2',
    [chainId, market, start],
  );
  const sequences = [
    [18, 22, 31, 26, 43, 48, 61, 53, 65, 71, 82, 90],
    [41, 38, 49, 45, 51, 52, 45, 48, 43, 39, 42, 40],
  ];
  for (const [outcome, amounts] of sequences.entries()) {
    for (const [index, amount] of amounts.entries()) {
      await pool.query(
        'insert into price_point (chain_id, tx_hash, log_index, block_number, transaction_index, block_timestamp, market, token_id, supply, price) values ($1,$2,0,$3,0,$4,$5,$6,$7,$8)',
        [
          chainId,
          chartHashes[outcome * amounts.length + index],
          index + 1,
          start + index * 4 * 3_600,
          market,
          2 ** outcome,
          (3_000n * 10n ** 18n).toString(),
          (BigInt(amount) * 10n ** 13n).toString(),
        ],
      );
    }
  }
}

test.beforeAll(async () => {
  const connectionString = process.env.E2E_DATABASE_URL;
  const market = process.env.E2E_PAGES_MARKET;
  if (!connectionString || !market) throw new Error('缺少本地成交夹具');
  const { deployment } = localChain();
  const now = Math.floor(Date.now() / 1000);
  const timestamps = [now - 86_400, now - 3_600];
  historyDates = timestamps.map((timestamp) =>
    new Date(timestamp * 1_000).toISOString(),
  );
  const pool = new Pool({ connectionString });
  try {
    await seedExampleMarkets(pool, deployment, market.toLowerCase(), now);
    const snapshot = makeXpSnapshot(exampleXpRules, new Set());
    await pool.query(
      'insert into rule_version (version, config, effective_at) values ($1, $2, $3)',
      [exampleXpRules.version, exampleXpRules, exampleXpRules.effectiveAt],
    );
    await pool.query(
      `insert into xp_week_snapshot (chain_id, week_start, rule_version, config, config_checksum, indexed_block)
       values ($1, $2, $3, $4, $5, 10)`,
      [
        deployment.chainId,
        exampleXpWeek,
        exampleXpRules.version,
        snapshot,
        xpChecksum(snapshot),
      ],
    );
    for (const [index, xp] of [14220, 9875, 8125].entries()) {
      await pool.query(
        `insert into xp_week_result (chain_id, week_start, address, volume, holding_score, xp)
         values ($1, $2, $3, 0, 0, $4)`,
        [
          deployment.chainId,
          exampleXpWeek,
          testAccount(8 + index).address.toLowerCase(),
          xp,
        ],
      );
    }

    await seedChart(pool, deployment.chainId, market.toLowerCase(), now);
    for (const [index, hash] of historyHashes.entries())
      await pool.query(
        `insert into trade (chain_id, tx_hash, log_index, block_number, block_timestamp,
           transaction_index, market, token_id, "user", side, collateral_amount,
           protocol_fee, integrator_fee, ot_amount)
         values ($1, $2, 1, $3, $4, 0, $5, 2, $6, 'buy', 1000000, 1000, 1000, 1000000000000000000)`,
        [
          deployment.chainId,
          hash,
          index + 1,
          timestamps[index],
          market.toLowerCase(),
          screenshotWallet.address.toLowerCase(),
        ],
      );
    // 较新成交有市值快照，较旧记录覆盖缺失快照的展示。
    await pool.query(
      `insert into price_point (chain_id, tx_hash, log_index, block_number,
         transaction_index, block_timestamp, market, token_id, supply, price)
       values ($1, $2, 0, 2, 0, $3, $4, 2, 3000000000000000000000, 450000000000000)`,
      [
        deployment.chainId,
        historyHashes[1],
        timestamps[1],
        market.toLowerCase(),
      ],
    );
  } finally {
    await pool.end();
  }
});

test.afterAll(async () => {
  const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL });
  try {
    await pool.query('delete from xp_week_result where week_start = $1', [
      exampleXpWeek,
    ]);
    await pool.query('delete from xp_week_snapshot where week_start = $1', [
      exampleXpWeek,
    ]);
    await pool.query('delete from rule_version where version = $1', [
      exampleXpRules.version,
    ]);
    await pool.query(
      'delete from price_point where tx_hash = any($1::text[])',
      [[...chartHashes, ...historyHashes]],
    );
    if (originalOpen !== undefined)
      await pool.query('update market set timestamp_start=$2 where market=$1', [
        process.env.E2E_PAGES_MARKET?.toLowerCase(),
        originalOpen,
      ]);
    await pool.query('delete from price_point where market = any($1::text[])', [
      exampleAddresses,
    ]);
    await pool.query('delete from trade where tx_hash = any($1::text[])', [
      historyHashes,
    ]);
    await pool.query(
      'delete from question_bank where question_id = any($1::text[])',
      [exampleIds],
    );
    await pool.query(
      'delete from outcome_supply where market = any($1::text[])',
      [exampleAddresses],
    );
    await pool.query(
      'delete from outcome where question_id = any($1::text[])',
      [exampleIds],
    );
    await pool.query('delete from market where market = any($1::text[])', [
      exampleAddresses,
    ]);
    await pool.query(
      'delete from question where question_id = any($1::text[])',
      [exampleIds],
    );
  } finally {
    await pool.end();
  }
});

async function expectSingleLine(times: Locator) {
  await expect(times.first()).toBeVisible();
  for (const time of await times.all()) {
    const { height, lineHeight } = await time.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return {
        height: range.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
      };
    });
    expect(height).toBeLessThanOrEqual(lineHeight + 1);
    await expect(time).toHaveCSS('white-space', 'nowrap');
  }
}

for (const locale of ['zh', 'en'] as const) {
  test(`${locale} XP 与市场分享链接返回元数据和 1200×630 PNG`, async ({
    page,
  }, info) => {
    await page.addInitScript(() =>
      localStorage.setItem('kismet-market-tutorial', '1'),
    );
    const address = screenshotWallet.address.toLowerCase();
    const market = process.env.E2E_PAGES_MARKET?.toLowerCase();
    expect(market).toBeTruthy();
    const heading = locale === 'zh' ? '测试网 XP' : 'Testnet XP';
    const xp = await page.goto(`/${locale}/leaderboard`);
    expect(xp?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${locale}/xp#rankings$`));
    await expect(
      page.getByRole('heading', { name: heading, exact: true }),
    ).toBeVisible();
    const rules = locale === 'zh' ? '怎么赚 XP' : 'How to earn XP';
    const estimate = await json<ReadResponse<'leaderboard'>>(
      await page.request.get(`/api/leaderboard?scope=week&viewer=${address}`),
    );
    const cumulative = new Intl.NumberFormat(locale).format(
      14_220n + BigInt(estimate.viewerEntry?.totalXp ?? '0'),
    );
    await expect(page.locator('.xp-spotlight-value')).toContainText(cumulative);
    await expect(page.locator('.xp-stats')).toContainText(
      locale === 'zh' ? '含本周预估' : 'includes this week’s estimate',
    );
    await page.screenshot({
      path: info.outputPath('xp-leaderboard.png'),
      animations: 'disabled',
    });
    await page.getByRole('button', { name: rules }).click();
    await expect(
      page
        .getByRole('dialog', { name: rules })
        .getByText(/xp-v1|xp-v2-blitz|xp-page-fixture/),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await page
      .getByRole('button', {
        name: locale === 'zh' ? '周榜' : 'Weekly',
        exact: true,
      })
      .click();
    const week = page.getByRole('combobox', {
      name: locale === 'zh' ? '选择 UTC 周' : 'Select UTC week',
    });
    await expect(week).toHaveValue('');
    await week.selectOption(exampleXpWeek.slice(0, 10));
    await expect(page.locator('.xp-spotlight-value')).toContainText('14,220');
    await page.getByRole('button', { name: rules }).click();
    await expect(
      page.getByRole('dialog', { name: rules }).getByText(/xp-page-fixture/),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    const rank = page.locator('.xp-spotlight');
    const share = locale === 'zh' ? '分享卡片' : 'Share card';
    await rank.getByRole('button', { name: share }).click();
    const xpDialog = page.getByRole('dialog', { name: share });
    const previewPath = await xpDialog.locator('img').getAttribute('src');
    expect(previewPath).toMatch(/\/xp\/card\/[0-9a-f]{64}\?scope=week&week=/);
    await expect
      .poll(() =>
        xpDialog
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBe(1200);
    await page.keyboard.press('Escape');

    const paths = [
      {
        name: 'xp-card',
        url: `/${locale}/xp/share/${address}`,
        image: `/${locale}/xp/card/${address}`,
      },
      {
        name: 'market-card',
        url: `/${locale}/markets/${market}`,
        image: `/${locale}/markets/${market}/card`,
      },
    ];
    for (const { name, url, image } of paths) {
      const response = await page.goto(url);
      expect(response?.status()).toBe(200);
      const og = page.locator('meta[property="og:image"]');
      await expect(og).toHaveAttribute('content', new RegExp(`${image}$`));
      await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
        'content',
        'summary_large_image',
      );
      const card = await page.request.get(image);
      expect(card.status()).toBe(200);
      expect(card.headers()['content-type']).toContain('image/png');
      const png = await card.body();
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
      await writeFile(info.outputPath(`${name}.png`), png);
    }

    await page.getByRole('button', { name: share }).click();
    const dialog = page.getByRole('dialog', { name: share });
    const preview = dialog.getByRole('img', {
      name: locale === 'zh' ? '分享卡片预览' : 'Share card preview',
    });
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1200);
    await expect(
      dialog.getByRole('link', {
        name: locale === 'zh' ? '下载图片' : 'Download image',
      }),
    ).toHaveAttribute('download', 'kismet-market.png');
    await page.screenshot({
      path: info.outputPath('share-dialog.png'),
      animations: 'disabled',
    });
  });

  test(`${locale} 受限地区只读页面正常渲染，运营后台可单独放行`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() =>
      window.localStorage.setItem('kismet-market-tutorial', '1'),
    );
    await page.setExtraHTTPHeaders({ 'x-vercel-ip-country': 'US' });
    for (const path of ['leaderboard', 'terms', 'risk'] as const) {
      const response = await page.goto(`/${locale}/${path}`);
      expect(response?.status()).toBe(200);
      expect(await response?.text()).toContain(headings[locale][path]);
      await expect(
        page.getByRole('heading', {
          name: headings[locale][path],
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: /连接钱包|Connect wallet/ }),
      ).toHaveCount(0);
    }
    const admin = await page.goto(`/${locale}/admin`);
    expect(admin?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: headings[locale].adminLogin }),
    ).toBeVisible();
    await signAdminSession(page.request);
    const alerts = await page.goto(`/${locale}/admin/alerts`);
    expect(alerts?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: headings[locale].alerts, exact: true }),
    ).toBeVisible();
    for (const path of [
      'portfolio',
      `markets/${process.env.E2E_PAGES_MARKET}`,
    ]) {
      expect((await page.goto(`/${locale}/${path}`))?.status()).toBe(200);
      await expect(
        page.getByRole('heading', { name: headings[locale].region }),
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test('移动端长告警可展开，横向滚动时确认按钮仍可点击', async ({ page }) => {
  const connectionString = process.env.E2E_DATABASE_URL;
  if (!connectionString) throw new Error('缺少本地告警夹具数据库');
  const pool = new Pool({ connectionString });
  const subject = 'long-e2e-subject-'.repeat(16);
  try {
    await pool.query(
      "insert into alert (level, type, subject, details) values ('warning', 'e2e-alert', $1, '{}'::jsonb)",
      [subject],
    );
  } finally {
    await pool.end();
  }

  await page.addInitScript(() =>
    window.localStorage.setItem('kismet-market-tutorial', '1'),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await signAdminSession(page.request);
  expect((await page.goto('/zh/admin/alerts'))?.status()).toBe(200);
  const row = page.getByRole('row').filter({ hasText: 'e2e-alert' });
  const summary = row.getByTitle(subject);
  const action = row.getByRole('button', { name: '确认告警' });
  const table = page.locator('.admin-table-wrap').filter({ has: row });
  await expect(summary).toBeVisible();
  expect(
    await summary.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);
  const before = await action.boundingBox();
  expect(before).not.toBeNull();
  await table.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const after = await action.boundingBox();
  expect(after?.x).toBeCloseTo(before!.x, 0);
  await table.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await summary.click();
  await expect(row.locator('details[open] small')).toHaveText(subject);
  await action.click();
  await expect(
    row.getByRole('cell', { name: '已确认', exact: true }),
  ).toBeVisible();
});

for (const [device, viewport] of Object.entries({
  mobile360: { width: 360, height: 800 },
  mobile390: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
})) {
  for (const locale of ['zh', 'en'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${device} ${locale} ${theme} 的 SSR、页面结构和截图`, async ({
        page,
        baseURL,
      }, info) => {
        const market = process.env.E2E_PAGES_MARKET;
        if (!baseURL || !market) throw new Error('缺少本地页面夹具');
        await page.setViewportSize(viewport);
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await page
          .context()
          .addCookies([{ name: 'kismet-theme', value: theme, url: baseURL }]);
        await signAdminSession(page.request);
        const mobile = viewport.width < 560;
        if (mobile) await injectWallet(page, testAccountKey(8));

        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (entry) => {
          if (entry.type() === 'error')
            errors.push(`${entry.location().url} ${entry.text()}`);
        });
        const label = headings[locale];
        const pages = [
          ['home', '', label.home],
          ['detail', `/markets/${market}`, screenshotTitle[locale]],
          ['xp', '/xp', label.leaderboard],
          ['admin', '/admin', label.admin],
          ['resolutions', '/admin/resolutions', label.resolutions],
          ['finalisations', '/admin/finalisations', label.finalisations],
          ['alerts', '/admin/alerts', label.alerts],
          ['portfolio', '/portfolio', label.portfolio],
          ['account', '/account', label.portfolio],
          ['invite', '/invite/ABCD1234', label.invite],
          ['terms', '/terms', label.terms],
          ['risk', '/risk', label.risk],
          ['region', '/region-restricted', label.region],
        ] as const;

        for (const [name, path, heading] of pages) {
          await test.step(`${name} 返回 200 并渲染标题`, async () => {
            if (name === 'region') {
              expect(
                (await page.request.get(`/${locale}${path}`)).status(),
              ).toBe(200);
              await page.setExtraHTTPHeaders({ 'x-vercel-ip-country': 'US' });
            }
            const response = await page.goto(
              name === 'region' ? `/${locale}` : `/${locale}${path}`,
            );
            expect(response?.status()).toBe(200);
            expect(await response?.text()).toContain(
              path.startsWith('/admin') ? '<main' : heading,
            );
            await expect(page.locator('html')).toHaveAttribute('lang', locale);
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            if (name === 'home') {
              const tutorial = page.getByRole('dialog', {
                name: /奖池不断流动|The prize pool moves/,
              });
              await expect(tutorial).toBeVisible();
              if (
                theme === 'dark' &&
                (device === 'desktop' ||
                  (device === 'mobile390' && locale === 'zh'))
              ) {
                await expect(
                  tutorial.locator('.tutorial-pool-value strong'),
                ).toHaveText(/^\$[\d,.]+$/);
                for (let step = 1; step <= 3; step++) {
                  await expect(page.locator('.tutorial-next')).toContainText(
                    `${step}/3`,
                  );
                  await page.screenshot({
                    path: info.outputPath(`tutorial-${step}.png`),
                    animations: 'disabled',
                  });
                  if (step < 3) await page.locator('.tutorial-next').click();
                }
              }
              await page
                .getByRole('button', {
                  name: /跳过教程|Skip tutorial/,
                  exact: true,
                })
                .click();
              const encoded = encodeURIComponent(screenshotTitle[locale]);
              for (const endpoint of [
                `/api/markets?q=${encoded}`,
                '/api/markets/outcomes',
                `/api/markets/${market}/holders`,
                `/api/markets/${market}/related`,
              ]) {
                expect((await page.request.get(endpoint)).status()).toBe(200);
              }
            }
            await expect(
              page.getByRole('heading', { name: heading, exact: true }),
            ).toBeVisible();
            if (name === 'home')
              await expect(
                page.getByRole('link', { name: screenshotTitle[locale] }),
              ).toBeVisible();
            await expect(page.locator('main')).toBeVisible();
            if (name === 'home' || name === 'detail') {
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
              ).toBe(viewport.width);
              if (
                theme === 'dark' &&
                (device === 'desktop' ||
                  (device === 'mobile390' && locale === 'zh'))
              )
                await page.screenshot({
                  path: info.outputPath(`${name}-first-fold.png`),
                  animations: 'disabled',
                });
            }
            if (mobile && name === 'detail') {
              const trades = page.locator('.recent-trades a');
              for (const hash of historyHashes)
                await expect(
                  trades
                    .filter({ has: page.locator('time') })
                    .and(page.locator(`[href$="${hash}"]`)),
                ).toHaveCount(1);
              await expectSingleLine(trades.locator('time'));
            }
            if (mobile && name === 'portfolio') {
              await connectWallet(page, screenshotWallet.address, locale);
              const times = page.locator('#history time');
              for (const date of historyDates)
                await expect(
                  times.and(page.locator(`[datetime="${date}"]`)),
                ).toHaveCount(1);
              await expectSingleLine(times);
              const dates = await times.evaluateAll((nodes) =>
                nodes.map((node) => (node as HTMLTimeElement).dateTime),
              );
              expect(dates).toEqual([...historyDates].reverse());
              const title = page
                .locator('#history')
                .getByRole('link', {
                  name: screenshotTitle[locale],
                  exact: true,
                })
                .first();
              await expect(title).toBeVisible();
              const lines = await title.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return range.getClientRects().length;
              });
              expect(lines).toBeLessThanOrEqual(2);
            }
            await page.screenshot({
              path: info.outputPath(`${name}.png`),
              fullPage: true,
              animations: 'disabled',
            });
            if (name === 'region') await page.setExtraHTTPHeaders({});
          });
        }

        const missing = await page.request.get(
          `/${locale}/markets/0x0000000000000000000000000000000000000001`,
        );
        expect(missing.status()).toBe(404);
        expect(await missing.text()).toContain(label.missing);
        const restricted = await page.request.get(`/${locale}`, {
          headers: { 'x-vercel-ip-country': 'US' },
        });
        expect(restricted.status()).toBe(200);
        expect(await restricted.text()).toContain(label.region);
        expect(errors).toEqual([]);
      });
    }
  }
}

test('全宽外壳、市场断点与详情栏线在各视口对齐', async ({ page }, info) => {
  const market = process.env.E2E_PAGES_MARKET;
  const main = page.locator('#main-content');
  const terminal = main.locator('.market-terminal');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.addInitScript(() =>
    window.localStorage.setItem('kismet-market-tutorial', '1'),
  );

  for (const { width, height, columns, screenshot } of [
    { width: 390, height: 844, columns: 1, screenshot: true },
    { width: 768, height: 900, columns: 2, screenshot: false },
    { width: 1280, height: 900, columns: 3, screenshot: false },
    { width: 1440, height: 900, columns: 3, screenshot: true },
    { width: 1920, height: 1080, columns: 4, screenshot: true },
    { width: 2560, height: 1080, columns: 4, screenshot: false },
  ]) {
    await test.step(`${width}px 布局`, async () => {
      await page.setViewportSize({ width, height });
      expect((await page.goto('/zh'))?.status()).toBe(200);
      const categoryBar = main.getByRole('group', { name: '市场分类' });
      await expect.poll(() => categoryBar.boundingBox()).toMatchObject({ x: 0, width });
      await expect(categoryBar.locator('svg')).toHaveCount(0);
      await expect(page.locator('.testnet-badge')).toBeVisible();
      await expect(page.locator('.site-footer')).toContainText('测试代币无真实价值');
      const grid = main.locator('.market-home-content > .market-grid').filter({
        has: page.locator('.terminal-card'),
      });
      await expect(grid).toHaveCount(1);
      await expect.poll(() => grid.evaluate(
        (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
      )).toBe(columns);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (screenshot)
        await page.screenshot({
          path: info.outputPath(`home-${width}.png`),
          animations: 'disabled',
        });

      expect((await page.goto(`/zh/markets/${market}`))?.status()).toBe(200);
      await expect(terminal.locator('.chart-canvas canvas').first()).toBeVisible();
      await expect(
        terminal.locator('.recent-trades').getByRole('cell', { name: '$1.35', exact: true }),
      ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const bounds = (await terminal.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(8);
      expect(bounds.x).toBeLessThanOrEqual(12);
      expect(bounds.width).toBe(width - bounds.x * 2);
      if (width >= 1280) {
        const chart = (await terminal.locator('.terminal-chart').boundingBox())!;
        const outcomes = (await terminal.locator('.terminal-outcomes').boundingBox())!;
        const ticket = (await terminal.locator('.terminal-ticket').boundingBox())!;
        const tabs = (await terminal.locator('.terminal-tabs').boundingBox())!;
        const related = (await terminal.locator('.related-markets').boundingBox())!;
        expect(outcomes.x - chart.x - chart.width).toBeCloseTo(8);
        expect(ticket.x - outcomes.x - outcomes.width).toBeCloseTo(8);
        expect(tabs.x + tabs.width).toBeCloseTo(outcomes.x + outcomes.width);
        expect(related.x).toBeCloseTo(ticket.x);
      }
      if (screenshot)
        await page.screenshot({
          path: info.outputPath(`detail-${width}.png`),
          animations: 'disabled',
        });
    });
  }
});
