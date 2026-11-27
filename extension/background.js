import { rest, count, signIn, signUp, signOut, currentUser } from './lib/supa.js';
import { DEFAULT_SETTINGS, hostMatches } from './lib/defaults.js';

// ---------- 로컬 상태 ----------
async function getLocal() {
  const s = await chrome.storage.local.get(['settings', 'session', 'passes', 'goals']);
  return {
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    session: s.session || { active: false, goal_id: null, started_at: null },
    passes: s.passes || {}, // { domain: expiresAtMs }
    goals: s.goals || [],
  };
}
const setLocal = (o) => chrome.storage.local.set(o);
const safe = async (fn) => { try { return await fn(); } catch (e) { console.warn(e); return null; } };

// ---------- 차단 (declarativeNetRequest 리다이렉트) ----------
const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function syncBlockRules() {
  const { settings, passes } = await getLocal();
  const now = Date.now();
  const gate = chrome.runtime.getURL('gate.html');
  const rules = settings.blocked_sites
    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''))
    .filter((d) => d && !(passes[d] > now))
    .map((d, i) => ({
      id: i + 1,
      priority: 1,
      condition: { regexFilter: `^https?://([a-z0-9-]+\\.)*${esc(d)}([/:?#].*)?$`, resourceTypes: ['main_frame'] },
      action: { type: 'redirect', redirect: { regexSubstitution: `${gate}#\\0` } },
    }));
  const old = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: old.map((r) => r.id), addRules: rules });
}

// 통행권 만료 시: 열려 있는 탭도 다시 게이트로
async function expirePasses() {
  const { passes, settings } = await getLocal();
  const now = Date.now();
  const expired = Object.keys(passes).filter((d) => passes[d] <= now);
  if (!expired.length) return;
  expired.forEach((d) => delete passes[d]);
  await setLocal({ passes });
  await syncBlockRules();
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    const host = safeHost(t.url);
    if (host && expired.some((d) => hostMatches(host, d)) && settings.blocked_sites.some((d) => hostMatches(host, d))) {
      chrome.tabs.update(t.id, { url: chrome.runtime.getURL('gate.html') + '#' + t.url });
    }
  }
}

function safeHost(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; }
}

// ---------- 이탈 감지 ----------
// 반환: 'work' | 'distract' | 'neutral'
async function classifyActiveTab() {
  const win = await safe(() => chrome.windows.getLastFocused({ populate: true }));
  if (!win || !win.focused) return { kind: 'neutral' }; // 크롬 비활성 → 데스크톱 앱이 판단
  const tab = win.tabs?.find((t) => t.active);
  const host = safeHost(tab?.url);
  if (!tab || !host) return { kind: 'neutral', tab };
  const { settings, passes } = await getLocal();
  const now = Date.now();
  if (Object.keys(passes).some((d) => passes[d] > now && hostMatches(host, d))) return { kind: 'neutral', tab, host };
  if (settings.allowed_sites.some((d) => hostMatches(host, d))) return { kind: 'work', tab, host };
  return { kind: 'distract', tab, host };
}

const lastWarn = {}; // tabId → ms (같은 탭 연속 기록 방지)
async function checkDistraction() {
  const { session } = await getLocal();
  if (!session.active) return;
  const c = await classifyActiveTab();
  if (c.kind !== 'distract') return;
  await safe(() => chrome.scripting.executeScript({ target: { tabId: c.tab.id }, files: ['overlay.js'] }));
  if (!lastWarn[c.tab.id] || Date.now() - lastWarn[c.tab.id] > 60_000) {
    lastWarn[c.tab.id] = Date.now();
    safe(() => rest('distraction_events', { method: 'POST', body: { source: 'chrome', target: c.host } }));
  }
}

// ---------- 집중 1분 기록 ----------
async function focusTick() {
  const { session } = await getLocal();
  if (!session.active) return;
  const c = await classifyActiveTab();
  if (c.kind !== 'work') return;
  const minute = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  await safe(() => rest('focus_minutes', {
    method: 'POST', prefer: 'resolution=ignore-duplicates',
    body: { minute, goal_id: session.goal_id, source: 'chrome' },
  }));
}

// ---------- 클라우드 동기화 ----------
async function pullCloud() {
  const user = await currentUser();
  if (!user) return;
  const [st, goals, fs] = await Promise.all([
    safe(() => rest('settings?select=*')),
    safe(() => rest('goals?select=*&order=created_at.asc')),
    safe(() => rest('focus_state?select=*')),
  ]);
  const upd = {};
  if (st) {
    if (st.length) upd.settings = { ...DEFAULT_SETTINGS, ...st[0] };
    else { const cur = (await getLocal()).settings; await safe(() => rest('settings', { method: 'POST', body: cur })); }
  }
  if (goals) upd.goals = goals;
  if (fs && fs.length) upd.session = { active: fs[0].active, goal_id: fs[0].goal_id, started_at: fs[0].started_at };
  await setLocal(upd);
  if (upd.settings) await syncBlockRules();
}

async function pushSettings(settings) {
  await setLocal({ settings });
  await syncBlockRules();
  const { blocked_sites, allowed_sites, allowed_apps, questions, pass_minutes } = settings;
  await safe(() => rest('settings', {
    method: 'POST', prefer: 'resolution=merge-duplicates',
    body: { blocked_sites, allowed_sites, allowed_apps, questions, pass_minutes, updated_at: new Date().toISOString() },
  }));
}

async function pushSession(session) {
  await setLocal({ session });
  await safe(() => rest('focus_state', {
    method: 'POST', prefer: 'resolution=merge-duplicates',
    body: { ...session, updated_at: new Date().toISOString() },
  }));
}

async function goalMinutes(goalId) {
  if (!goalId) return { total: 0, today: 0 };
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const [total, today] = await Promise.all([
    safe(() => count(`focus_minutes?goal_id=eq.${goalId}&select=minute`)),
    safe(() => count(`focus_minutes?goal_id=eq.${goalId}&minute=gte.${start.toISOString()}&select=minute`)),
  ]);
  return { total: total ?? 0, today: today ?? 0 };
}

// ---------- 메시지 API (popup / options / gate / overlay) ----------
const handlers = {
  async getState({ goal_id } = {}) {
    await pullCloud();
    const l = await getLocal();
    const goal = l.goals.find((g) => g.id === (goal_id || l.session.goal_id) && g.active) || l.goals.find((g) => g.active) || null;
    return { ...l, user: await currentUser(), goal, minutes: await goalMinutes(goal?.id) };
  },
  async startSession({ goal_id }) {
    await pushSession({ active: true, goal_id, started_at: new Date().toISOString() });
    checkDistraction();
    return true;
  },
  async stopSession() {
    const { session } = await getLocal();
    await pushSession({ ...session, active: false });
    return true;
  },
  async saveSettings({ settings }) { await pushSettings(settings); return true; },
  async saveConfig({ url, key }) { await setLocal({ supaUrl: url, supaKey: key }); return true; },
  async signIn({ email, password }) { const a = await signIn(email, password); await pullCloud(); return !!a; },
  async signUp({ email, password }) { const a = await signUp(email, password); if (a) await pullCloud(); return !!a; },
  async signOut() { await signOut(); return true; },
  async addGoal({ title, due_date, target_hours }) {
    const r = await rest('goals', { method: 'POST', prefer: 'return=representation', body: { title, due_date: due_date || null, target_hours } });
    if (!r) throw new Error('로그인 후 목표를 추가할 수 있습니다.');
    await pullCloud();
    return r[0];
  },
  async deleteGoal({ id }) { await rest(`goals?id=eq.${id}`, { method: 'DELETE' }); await pullCloud(); return true; },
  async gateSubmit({ target, answers, minutes }) {
    const host = safeHost(target);
    const { settings, passes } = await getLocal();
    const domain = settings.blocked_sites.find((d) => hostMatches(host, d));
    if (!domain) return true;
    const key = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    passes[key] = Date.now() + minutes * 60_000;
    await setLocal({ passes });
    await syncBlockRules();
    chrome.alarms.create('pass-expiry:' + key, { when: passes[key] });
    safe(() => rest('gate_logs', { method: 'POST', body: { site: key, answers, minutes } }));
    return true;
  },
  async allowCurrentSite({ host }) {
    const { settings } = await getLocal();
    const d = host.replace(/^www\./, '');
    if (!settings.allowed_sites.includes(d)) settings.allowed_sites.push(d);
    await pushSettings(settings);
    return true;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const h = handlers[msg.type];
  if (!h) return false;
  if (msg.type === 'allowCurrentSite' && !msg.host) msg.host = safeHost(sender.tab?.url) || '';
  h(msg).then((r) => reply({ ok: true, data: r }), (e) => reply({ ok: false, error: String(e.message || e) }));
  return true;
});

// ---------- 이벤트 / 알람 ----------
chrome.runtime.onInstalled.addListener(async () => {
  chrome.alarms.create('tick', { periodInMinutes: 1 });
  chrome.alarms.create('recheck', { periodInMinutes: 0.5 });
  await syncBlockRules();
  pullCloud();
});
chrome.runtime.onStartup.addListener(async () => { await syncBlockRules(); pullCloud(); });

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'tick') { await pullCloud(); await expirePasses(); await focusTick(); }
  if (a.name === 'recheck') { await expirePasses(); await checkDistraction(); }
  if (a.name.startsWith('pass-expiry:')) await expirePasses();
});

chrome.tabs.onActivated.addListener(() => checkDistraction());
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete' || info.url) checkDistraction(); });
chrome.windows.onFocusChanged.addListener(() => checkDistraction());

// 서비스 워커가 깨어날 때마다 규칙 보정
syncBlockRules().catch((e) => console.warn('syncBlockRules', e));
