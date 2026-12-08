import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mnemonicToAccount } from 'viem/accounts';
import { auditLog } from '../db/schema';
import { createTestDb } from '../db/testing';
import { createQuestionBank } from '../operations/questions';
import { createAdminAuth } from './auth';
import { createAdminOperationHandlers } from './operations';

const origin = 'https://ops.example.test';
const chainId = 5042002;
const admin = mnemonicToAccount(
  'test test test test test test test test test test test junk',
);
const currentTime = new Date('2026-12-07T10:00:00.000Z');
const question = {
  chainTitle: 'Will the bridge open?',
  title: { zh: '大桥是否开通？', en: 'Will the bridge open?' },
  outcomes: [
    { zh: '是', en: 'Yes' },
    { zh: '否', en: 'No' },
  ],
  category: 'transport',
  opensAt: '2026-12-08T10:00:00Z',
  closesAt: '2026-12-09T10:00:00Z',
  evidenceRequirements: '公共公告',
  otSeed: '10000000000000000',
  maxSeedSpend: '2500000',
  status: 'scheduled',
};

describe('后台运营接口', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;
  let handlers: ReturnType<typeof createAdminOperationHandlers>;
  let cookie: string;
  const titleUsed = vi.fn(async () => false);
  const fail = async () => {
    throw new Error('测试不访问链上交易');
  };

  beforeAll(async () => {
    fixture = await createTestDb();
    const auth = createAdminAuth((task) => task(fixture.db), {
      uri: `${origin}/admin`,
      chainId,
      allowlist: [admin.address],
      getCode: async () => undefined,
    });
    const bank = createQuestionBank({
      db: fixture.db,
      chainId,
      tick: async () => 10000000000000000n,
      titleUsed,
      seedBalance: async () => 3_000_000n,
      now: () => currentTime,
    });
    handlers = createAdminOperationHandlers(auth.protect, () => ({
      ...bank,
      listResolutions: fail,
      getResolutionStatus: fail,
      previewResolution: fail,
      submitResolution: fail,
      exportFinalisations: fail,
    }));
    const post = (path: string, body: object) =>
      request(`auth/${path}`, 'POST', body, false);
    const challenge = await auth.nonce(
      post('nonce', { address: admin.address }),
    );
    const { message } = (await challenge.json()) as { message: string };
    const signature = await admin.signMessage({ message });
    const login = await auth.login(post('login', { message, signature }));
    cookie = login.headers.get('Set-Cookie')!.split(';')[0];
  });

  afterAll(async () => {
    await fixture.close();
  });

  function request(
    path: string,
    method = 'GET',
    body?: object,
    authenticated = true,
  ) {
    const headers = new Headers({ Origin: origin });
    if (body) headers.set('Content-Type', 'application/json');
    if (authenticated) headers.set('Cookie', cookie);
    return new Request(`${origin}/api/admin/${path}`, {
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  it('在读取请求体和校验链上标题前阻止匿名保存', async () => {
    const denied = await handlers.saveQuestion(
      request('questions', 'POST', question, false),
    );
    expect(denied.status).toBe(401);
    expect(titleUsed).not.toHaveBeenCalled();
  });

  it('支持已登录运营人员创建、读取、修改、删除题库并记录审计', async () => {
    const created = await handlers.saveQuestion(
      request('questions', 'POST', question),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    const { id } = (await created.json()) as { id: string };
    const detailPath = `questions/${id}`;
    const detail = await handlers.getQuestion(request(detailPath), id);
    expect(await detail.json()).toMatchObject({
      id,
      otSeed: question.otSeed,
      maxSeedSpend: question.maxSeedSpend,
    });
    expect((await handlers.listQuestions(request('questions'))).status).toBe(
      200,
    );
    const edited = await handlers.saveQuestion(
      request(detailPath, 'PUT', { ...question, category: 'news' }),
      id,
    );
    expect(await edited.json()).toMatchObject({ id, category: 'news' });
    const gone = await handlers.deleteQuestion(
      request(detailPath, 'DELETE'),
      id,
    );
    expect(gone.status).toBe(200);
    expect((await handlers.getQuestion(request(detailPath), id)).status).toBe(
      404,
    );

    const entries = (await fixture.db.select().from(auditLog)).filter(
      (row) => row.actor === admin.address.toLowerCase(),
    );
    expect(entries.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'question.create',
        'question.update',
        'question.delete',
      ]),
    );
  });

  it('拒绝坏的题库、判定和 Safe 导出参数', async () => {
    expect(
      (
        await handlers.saveQuestion(
          request('questions', 'POST', { ...question, outcomes: [] }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handlers.previewResolution(
          request('resolutions/preview', 'POST', {}),
        )
      ).status,
    ).toBe(400);
    expect(
      (await handlers.submitResolution(request('resolutions', 'POST', {})))
        .status,
    ).toBe(400);
    expect(
      (
        await handlers.exportFinalisations(
          request('finalisations?previousSafeTxHash=invalid'),
        )
      ).status,
    ).toBe(400);
  });
  it('预检报告行级错误并分批，确认后原子写入及审计', async () => {
    const first = { ...question, chainTitle: 'Batch first' };
    const second = { ...question, chainTitle: 'Batch second' };
    const body = { rows: [first, second], status: 'scheduled' };
    const preview = await handlers.previewQuestions(
      request('questions/preview', 'POST', {
        ...body,
        rows: [
          first,
          second,
          {
            ...second,
            chainTitle: 'Batch invalid',
            outcomes: [],
            maxSeedSpend: '',
          },
        ],
      }),
    );
    expect(await preview.json()).toMatchObject({
      rows: [{ errors: [] }, { errors: [] }, { errors: expect.any(Array) }],
      totalSeedSpend: '5000000',
      balance: '3000000',
      groups: [[1], [2]],
    });
    const highCap = ((1n << 256n) - 1n).toString();
    const overBudget = await handlers.previewQuestions(
      request('questions/preview', 'POST', {
        rows: [
          { ...first, maxSeedSpend: highCap },
          { ...second, maxSeedSpend: highCap },
        ],
      }),
    );
    expect(await overBudget.json()).toMatchObject({
      totalSeedSpend: (BigInt(highCap) * 2n).toString(),
      groups: [],
      warnings: ['budget'],
      rows: [
        { warnings: [{ code: 'rowBudget' }] },
        { warnings: [{ code: 'rowBudget' }] },
      ],
    });
    const route = 'questions/batch';
    expect(
      (
        await handlers.importQuestions(
          request(route, 'POST', {
            ...body,
            rows: [first, first],
          }),
        )
      ).status,
    ).toBe(409);
    const response = await handlers.importQuestions(
      request(route, 'POST', body),
    );
    expect(response.status).toBe(201);
    const { items } = await response.json();
    expect(items.map((item: { status: string }) => item.status)).toEqual([
      'scheduled',
      'scheduled',
    ]);
    const ids = items.map((item: { id: string }) => item.id);
    const url = 'questions/actions';
    expect(
      (
        await handlers.actOnQuestions(
          request(url, 'POST', { action: 'delete', ids }),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await handlers.actOnQuestions(
          request(url, 'POST', { action: 'draft', ids }),
        )
      ).status,
    ).toBe(200);
    const partial = await handlers.actOnQuestions(
      request(url, 'POST', {
        action: 'delete',
        ids: [ids[0], 'ccfa3e25-5c3b-4aa2-a6cf-091a8d43da4b'],
      }),
    );
    expect(partial.status).toBe(409);
    expect(
      (await handlers.getQuestion(request(`questions/${ids[0]}`), ids[0]))
        .status,
    ).toBe(200);
    const copied = await handlers.actOnQuestions(
      request(url, 'POST', { action: 'copy', ids }),
    );
    expect(await copied.json()).toMatchObject({
      ids: [expect.any(String), expect.any(String)],
    });
    const filtered = await handlers.listQuestions(
      request(
        'questions?status=draft&category=transport&page=2&pageSize=2&sort=opensAsc',
      ),
    );
    expect(await filtered.json()).toMatchObject({
      total: 4,
      items: [{ status: 'draft' }, { status: 'draft' }],
    });
    expect(
      (
        await handlers.actOnQuestions(
          request(url, 'POST', { action: 'delete', ids }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await fixture.db.select().from(auditLog))
        .filter(({ action }) => action.startsWith('question.batch.'))
        .map(({ action }) => action),
    ).toEqual([
      'question.batch.create',
      'question.batch.draft',
      'question.batch.copy',
      'question.batch.delete',
    ]);
  });
});
