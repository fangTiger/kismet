// 本地端到端验证脚本（演练部署）：后台 SIWE、用户签名写接口、地区拦截、RPC 代理、读接口
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { keccak256, toHex, type Hex } from 'viem';

const BASE = process.env.E2E_BASE ?? 'https://localhost:3001';
const stranger = privateKeyToAccount(generatePrivateKey());
let pass = 0, fail = 0;
function check(name: string, ok: boolean, info?: unknown) {
  ok ? pass++ : fail++;
  const status = typeof info === 'object' && info !== null && 'status' in info
    ? `（HTTP ${info.status}）`
    : '';
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : status}`);
}
async function section(name: string, run: () => Promise<void>) {
  try {
    await run();
  } catch {
    check(`${name}异常中止`, false);
  }
}
async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set('origin', BASE);
  if (init.json !== undefined) headers.set('content-type', 'application/json');
  const res = await fetch(BASE + path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  const text = await res.text();
  let body: any; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}

// ---- 后台 SIWE ----
await section('后台 SIWE', async () => {
  const admin = privateKeyToAccount(process.env.E2E_ADMIN_KEY as Hex);
  const n = await call('/api/admin/auth/nonce', { method: 'POST', json: { address: admin.address } });
  check('后台 nonce 签发', n.status === 200 && typeof n.body.message === 'string', n);
  if (n.status !== 200 || typeof n.body.message !== 'string') return;
  const signature = await admin.signMessage({ message: n.body.message });
  const login = await call('/api/admin/auth/login', { method: 'POST', json: { message: n.body.message, signature } });
  check('后台登录 200', login.status === 200, login);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  check('会话 Cookie 带 __Host- 前缀与 HttpOnly/Secure/SameSite=Strict', /^__Host-/.test(cookie) && /HttpOnly/i.test(login.headers.get('set-cookie') ?? '') && /Secure/i.test(login.headers.get('set-cookie') ?? '') && /SameSite=Strict/i.test(login.headers.get('set-cookie') ?? ''), login.headers.get('set-cookie'));
  const replay = await call('/api/admin/auth/login', { method: 'POST', json: { message: n.body.message, signature } });
  check('后台登录重放被拒 401', replay.status === 401, replay);
  // Node fetch 不维护会话 Cookie，请求中手动带上。
  const session = await call('/api/admin/auth/session', { headers: { cookie } });
  check('会话查询', session.status === 200 && session.body.address?.toLowerCase() === admin.address.toLowerCase(), session);
  const alerts = await call('/api/admin/alerts', { headers: { cookie } });
  check('后台告警列表', alerts.status === 200, alerts);
  const questions = await call('/api/admin/questions', { headers: { cookie } });
  check('后台题库列表', questions.status === 200, questions);
  const fin = await call('/api/admin/finalisations', { headers: { cookie } });
  check('Safe 终裁导出', fin.status === 200, fin);
  const out = await call('/api/admin/auth/logout', { method: 'POST', headers: { cookie } });
  check('登出', out.status === 200, out);
  const after = await call('/api/admin/auth/session', { headers: { cookie } });
  check('登出后会话失效 401', after.status === 401, after);
});

await section('后台访问限制', async () => {
  const sn = await call('/api/admin/auth/nonce', { method: 'POST', json: { address: stranger.address } });
  check('非白名单地址 nonce 被拒 403', sn.status === 403, sn);
  const noAuth = await call('/api/admin/questions');
  check('未登录访问后台 401', noAuth.status === 401, noAuth);
});

// ---- 用户写接口 ----
const termsVersion = process.env.TERMS_VERSION!, termsHash = process.env.TERMS_CONTENT_HASH as Hex;
async function signed(account: ReturnType<typeof privateKeyToAccount>, purpose: string, extra: Record<string, unknown> = {}) {
  const n = await call('/api/user/nonce', { method: 'POST', json: { address: account.address, purpose, ...extra } });
  if (n.status !== 200) return { n, auth: undefined };
  const signature = await account.signMessage({ message: n.body.message });
  return { n, auth: { address: account.address, chainId: n.body.chainId, nonce: n.body.nonce, signature } };
}
await section('用户写接口', async () => {
  const user = privateKeyToAccount(process.env.E2E_USER_KEY as Hex);
  const trader = privateKeyToAccount(process.env.DRILL_TRADER_PRIVATE_KEY as Hex);
  const bad = await call('/api/user/nonce', { method: 'POST', json: { address: user.address, purpose: 'terms_consent', version: termsVersion, contentHash: keccak256(toHex('wrong')) } });
  const badAccept = bad.status === 200 ? await call('/api/user/terms', { method: 'POST', json: { address: user.address, chainId: bad.body.chainId, nonce: bad.body.nonce, signature: await user.signMessage({ message: bad.body.message }), version: termsVersion, contentHash: keccak256(toHex('wrong')) } }) : bad;
  check('错误条款哈希被拒 400', badAccept.status === 400, badAccept);
  const { n, auth } = await signed(user, 'terms_consent', { version: termsVersion, contentHash: termsHash });
  check('条款 nonce', n.status === 200, n);
  const ok = await call('/api/user/terms', { method: 'POST', json: { ...auth, version: termsVersion, contentHash: termsHash } });
  check('条款同意 200', ok.status === 200, ok);
  const replay = await call('/api/user/terms', { method: 'POST', json: { ...auth, version: termsVersion, contentHash: termsHash } });
  check('条款签名重放被拒（401/409）', replay.status === 401 || replay.status === 409, replay);
  const read = await call(`/api/users/${user.address}/terms?version=${termsVersion}`);
  check('读取条款状态', read.status === 200, read);

  const ic = await signed(trader, 'invite_code');
  const code = ic.auth ? await call('/api/user/invite/code', { method: 'POST', json: ic.auth }) : ic.n;
  check('演练交易者生成邀请码', code.status === 200, code);
  if (code.status === 200) {
    const b = await signed(user, 'invite_bind', { code: code.body.code });
    const bind = b.auth ? await call('/api/user/invite/bind', { method: 'POST', json: { ...b.auth, code: code.body.code } }) : b.n;
    console.log(`   新用户绑定邀请：HTTP ${bind.status}（索引未完成时应为 409）`);
    const self = await signed(trader, 'invite_bind', { code: code.body.code });
    const selfBind = self.auth ? await call('/api/user/invite/bind', { method: 'POST', json: { ...self.auth, code: code.body.code } }) : self.n;
    check('自邀/已有交易地址绑定被拒（4xx）', selfBind.status >= 400 && selfBind.status < 500, selfBind);
  }
  const us = await call('/api/user/nonce', { method: 'POST', headers: { 'x-vercel-ip-country': 'US' }, json: { address: user.address, purpose: 'invite_code' } });
  check('默认受限地区 US 返回 451', us.status === 451, us);
  const badge = await call('/api/user/badge/claim', { method: 'POST', json: { address: user.address } });
  check('无交易地址领取徽章被拒（4xx）', badge.status >= 400 && badge.status < 500, badge);
});

// ---- RPC 代理 ----
async function rpc(method: string, params: unknown[]) {
  return call('/api/rpc', { method: 'POST', json: { jsonrpc: '2.0', id: 1, method, params } });
}
await section('RPC 代理', async () => {
  const bn = await rpc('eth_blockNumber', []);
  check('RPC 代理 eth_blockNumber', bn.status === 200 && typeof bn.body.result === 'string', bn);
  const send = await rpc('eth_sendRawTransaction', ['0x00']);
  check('RPC 代理拒绝 eth_sendRawTransaction', send.status === 400 || Boolean(send.body?.error), send);
  const old = await rpc('eth_call', [{ to: '0x3600000000000000000000000000000000000000', data: '0x18160ddd' }, '0x1']);
  check('RPC 代理拒绝过旧区块 400', old.status === 400, old);
  const call1 = await rpc('eth_call', [{ to: '0x3600000000000000000000000000000000000000', data: '0x18160ddd' }, 'latest']);
  check('RPC 代理 eth_call latest', call1.status === 200 && typeof call1.body.result === 'string', call1);
  const batch = await call('/api/rpc', { method: 'POST', json: [{ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }] });
  check('RPC 代理拒绝批量', batch.status === 400, batch);
});

// ---- 读接口 ----
await section('读接口', async () => {
  const m = await call('/api/markets');
  check('市场列表', m.status === 200, m);
  console.log('   缓存头', m.headers.get('cache-control'), '市场数', m.body?.items?.length ?? m.body?.markets?.length);
  const mb = await call(`/api/users/${stranger.address}/holdings?minBlock=999999999`);
  check('用户接口 minBlock 超前返回 409', mb.status === 409, mb);
  const mb2 = await call(`/api/users/${stranger.address}/holdings?minBlock=1`);
  check('用户接口 minBlock 已满足 no-store', mb2.status === 200 && mb2.headers.get('cache-control') === 'no-store', mb2.headers.get('cache-control'));
  const lb = await call('/api/leaderboard');
  check('排行榜', lb.status === 200, lb);
  const bad = await call('/api/users/0x123/holdings');
  check('非法地址 400', bad.status === 400, bad);
});

// ---- 页面首屏服务端渲染 ----
// 客户端兜底渲染会掩盖 SSR 失败，这里直接检查文档请求的状态码
await section('页面 SSR', async () => {
  const first = (await call('/api/markets')).body?.items?.[0]?.market;
  const pages = ['/zh', '/en', ...(first ? [`/zh/markets/${first}`, `/en/markets/${first}`] : [])];
  for (const path of pages) {
    const page = await call(path);
    check(`页面 ${path} SSR 200`, page.status === 200, page.status);
  }
  const missing = await call('/zh/markets/0x0000000000000000000000000000000000000001');
  check('未知市场 404', missing.status === 404, missing.status);
});
console.log(`\n合计 通过 ${pass} 失败 ${fail}`);
process.exitCode = fail > 0 ? 1 : 0;
