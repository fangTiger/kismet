import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mnemonicToAccount } from 'viem/accounts';
import { auditLog } from '../db/schema';
import { createTestDb } from '../db/testing';
import { createAlertSink } from '../monitoring/alerts';
import { createAdminAlertHandlers } from './alerts';
import { createAdminAuth } from './auth';

const origin = 'https://ops.example.test';
const uri = `${origin}/admin`;
const chainId = 5042002;
const admin = mnemonicToAccount(
  'test test test test test test test test test test test junk',
);
const actor = admin.address.toLowerCase();
const base = `${origin}/api/admin`;

describe('后台告警接口', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;
  let handlers: ReturnType<typeof createAdminAlertHandlers>;
  let cookie: string;

  beforeAll(async () => {
    fixture = await createTestDb();
    const auth = createAdminAuth((task) => task(fixture.db), {
      uri,
      chainId,
      allowlist: [admin.address],
      getCode: async () => undefined,
    });
    handlers = createAdminAlertHandlers(auth.protect);
    const post = (path: string, payload: object) =>
      new Request(`${base}/auth/${path}`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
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

  function request(path: string, method = 'GET', authenticated = true) {
    return new Request(`${base}/${path}`, {
      method,
      headers: authenticated
        ? { Cookie: cookie, Origin: origin }
        : { Origin: origin },
    });
  }

  it('拒绝未登录的查询和确认', async () => {
    expect((await handlers.list(request('alerts', 'GET', false))).status).toBe(
      401,
    );
    expect(
      (
        await handlers.acknowledge(
          request('alerts/1/acknowledge', 'POST', false),
          '1',
        )
      ).status,
    ).toBe(401);
  });

  it('展示告警，确认时只写一条审计，并可筛掉已确认告警', async () => {
    const report = createAlertSink(fixture.db, { push: null });
    await report({
      level: 'warning',
      type: 'alert.test',
      subject: 'market',
      details: {},
    });
    const initial = await handlers.list(request('alerts?limit=1'));
    const { items } = (await initial.json()) as {
      items: { id: number; acknowledgedAt: string | null }[];
    };
    expect(items).toHaveLength(1);
    expect(items[0].acknowledgedAt).toBeNull();
    const id = String(items[0].id);
    const path = `alerts/${id}/acknowledge`;
    expect((await handlers.acknowledge(request(path, 'POST'), id)).status).toBe(
      200,
    );
    expect((await handlers.acknowledge(request(path, 'POST'), id)).status).toBe(
      200,
    );
    const unresolved = await handlers.list(
      request('alerts?includeAcknowledged=false'),
    );
    expect(await unresolved.json()).toEqual({ items: [] });
    const audit = (await fixture.db.select().from(auditLog)).filter(
      (row) => row.action === 'alert.acknowledge',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor, params: { id: items[0].id } });
  });

  it('拒绝超限查询及无效 ID，对不存在的告警返回 404', async () => {
    expect((await handlers.list(request('alerts?limit=201'))).status).toBe(400);
    expect(
      (await handlers.list(request('alerts?includeAcknowledged=untrue')))
        .status,
    ).toBe(400);
    expect(
      (await handlers.acknowledge(request('alerts/0/acknowledge', 'POST'), '0'))
        .status,
    ).toBe(400);
    expect(
      (
        await handlers.acknowledge(
          request('alerts/9999/acknowledge', 'POST'),
          '9999',
        )
      ).status,
    ).toBe(404);
  });
});
