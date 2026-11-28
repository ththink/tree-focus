// supabase-js 없이 REST로 직접 호출 (MV3는 원격 코드 금지 + 번들러 불필요)
import { DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_ANON_KEY } from './config.js';

async function load() {
  const s = await chrome.storage.local.get(['supaUrl', 'supaKey', 'auth']);
  return {
    url: (s.supaUrl || DEFAULT_SUPABASE_URL || '').replace(/\/$/, ''),
    key: s.supaKey || DEFAULT_SUPABASE_ANON_KEY || '',
    auth: s.auth || null,
  };
}

async function authCall(path, body) {
  const { url, key } = await load();
  if (!url || !key) throw new Error('Supabase URL/Key가 설정되지 않았습니다.');
  const r = await fetch(`${url}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.msg || j.message || `인증 실패 (${r.status})`), { status: r.status });
  return j;
}

async function saveAuth(j) {
  if (!j.access_token) return null;
  const auth = {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Date.now() + (j.expires_in || 3600) * 1000,
    email: j.user?.email,
    user_id: j.user?.id,
  };
  await chrome.storage.local.set({ auth });
  return auth;
}

export async function signIn(email, password) {
  return saveAuth(await authCall('token?grant_type=password', { email, password }));
}
export async function signUp(email, password) {
  const j = await authCall('signup', { email, password });
  return saveAuth(j); // 이메일 인증이 켜져 있으면 null → 메일 확인 후 로그인
}
// 로그아웃 시 이전 계정의 목표·세션·기록 대기열까지 지움 (다른 계정으로 로그인해도 섞이지 않게)
export async function signOut() {
  await chrome.storage.local.remove(['auth', 'goals', 'session', 'outbox', 'settings']);
}
export async function currentUser() {
  const { auth } = await load();
  return auth ? { email: auth.email, id: auth.user_id } : null;
}

async function token() {
  let { auth } = await load();
  if (!auth) return null;
  if (Date.now() > auth.expires_at - 60_000) {
    try {
      auth = await saveAuth(await authCall('token?grant_type=refresh_token', { refresh_token: auth.refresh_token }));
    } catch (e) {
      // 토큰이 무효일 때만 로그아웃. 네트워크 오류(오프라인)면 로그인 유지하고 다음에 재시도
      if (e.status === 400 || e.status === 401) await signOut();
      return null;
    }
  }
  return auth.access_token;
}

// PostgREST 호출. 로그인 안 되어 있으면 null 반환(오프라인 동작 유지)
export async function rest(path, { method = 'GET', body, prefer, headers = {} } = {}) {
  const { url, key } = await load();
  const t = await token();
  if (!url || !key || !t) return null;
  const h = { apikey: key, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', ...headers };
  if (prefer) h.Prefer = prefer;
  const r = await fetch(`${url}/rest/v1/${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${await r.text()}`), { status: r.status });
  if (headers.Range) return r.headers.get('content-range');
  const txt = await r.text();
  return txt ? JSON.parse(txt) : [];
}

export async function count(path) {
  const cr = await rest(path, { prefer: 'count=exact', headers: { Range: '0-0' } });
  if (!cr) return null;
  return parseInt(cr.split('/')[1], 10) || 0;
}
