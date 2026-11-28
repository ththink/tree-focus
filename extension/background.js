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

// 여러 이벤트가 동시에 규칙을 갱신하면 id 충돌이 나므로 한 줄로 세워 실행
let rulesChain = Promise.resolve();
function syncBlockRules() {
  rulesChain = rulesChain.then(doSyncBlockRules, doSyncBlockRules);
  return rulesChain;
}
async function doSyncBlockRules() {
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
  const { settings, passes, session } = await getLocal();
  if (settings.allowed_sites.some((d) => hostMatches(host, d))) return { kind: 'work', tab, host };
  // 세션 밖에서는 입장권이 있는 차단 사이트는 중립. 세션 중에는 입장권이 있어도 이탈로 처리
  if (!session.active && Object.keys(passes).some((d) => passes[d] > Date.now() && hostMatches(host, d))) return { kind: 'neutral', tab, host };
  return { kind: 'distract', tab, host };
}
// 3분 동안 키보드·마우스 입력이 없으면 자리 비움 → 집중으로 세지 않음 (이탈 경고는 그대로)
const isIdle = async () => (await safe(() => chrome.idle.queryState(180))) !== 'active';

// ---------- 보내기 대기열 (오프라인이어도 기록 유실 없음) ----------
async function post(path, body, prefer) {
  try {
    if ((await rest(path, { method: 'POST', body, prefer })) !== null) return true;
  } catch (e) {
    if (e.status >= 400 && e.status < 500) return false; // 서버가 거부한 기록은 버림
  }
  const { outbox = [] } = await chrome.storage.local.get('outbox');
  outbox.push({ path, body, prefer, at: Date.now() });
  await setLocal({ outbox: outbox.slice(-1000) });
  return false;
}
async function flushOutbox() {
  const { outbox = [] } = await chrome.storage.local.get('outbox');
  if (!outbox.length || !(await currentUser())) return;
  const keep = [];
  for (let i = 0; i < outbox.length; i++) {
    const it = outbox[i];
    if (Date.now() - it.at > 6 * 864e5) continue; // 6일 지난 건 서버도 안 받음
    try {
      if ((await rest(it.path, { method: 'POST', body: it.body, prefer: it.prefer })) === null) { keep.push(...outbox.slice(i)); break; }
    } catch (e) {
      if (!(e.status >= 400 && e.status < 500)) { keep.push(...outbox.slice(i)); break; } // 네트워크 오류 → 나중에
    }
  }
  await setLocal({ outbox: keep });
}

let lastWarn = 0; // 이탈 기록은 1분에 1회 (= 건강 -5/분)
async function checkDistraction() {
  const { session } = await getLocal();
  if (!session.active) return;
  const c = await classifyActiveTab();
  if (c.kind !== 'distract') return;
  await safe(() => chrome.scripting.executeScript({ target: { tabId: c.tab.id }, files: ['overlay.js'] }));
  if (Date.now() - lastWarn >= 59_000) {
    lastWarn = Date.now();
    post('distraction_events', { source: 'chrome', target: c.host });
  }
}

// ---------- 집중 1분 기록 (표본 방식) ----------
// 30초마다 활성 탭을 표본 조사 → 그 1분의 절반 이상이 '업무'면 그 1분을 기록.
// (예전엔 1분에 한 번, 그 순간만 보고 판단해서 부정확했음)
const sessionLive = (s) => s.active && (!s.ends_at || Date.now() < Date.parse(s.ends_at));
async function sampleFocus() {
  const { session } = await getLocal();
  const key = Math.floor(Date.now() / 60000);
  const { sample } = await chrome.storage.session.get('sample');
  let cur = sample && sample.key === key ? sample : { key, work: 0, all: 0, goal_id: session.goal_id };
  if (sample && sample.key !== key && sample.all && sample.work * 2 >= sample.all && sample.goal_id) {
    const minute = new Date(sample.key * 60000).toISOString();
    post('focus_minutes', { minute, goal_id: sample.goal_id, source: 'chrome' }, 'resolution=ignore-duplicates');
  }
  if (sessionLive(session)) {
    const c = await classifyActiveTab();
    const kind = c.kind === 'work' && (await isIdle()) ? 'neutral' : c.kind;
    if (kind !== 'neutral') { cur.all++; if (kind === 'work') cur.work++; }
    cur.goal_id = session.goal_id;
  }
  await chrome.storage.session.set({ sample: cur });
}

// ---------- PC 앱(Windows) 연결 ----------
// PC 앱이 127.0.0.1:47615 에서 기다림. 확장이 살아 있다고 알려야 PC 앱이 '이 브라우저는 확장이 감시 중'으로 판단.
// 응답의 session_rev 가 바뀌면 PC 앱에서 세션이 시작/종료된 것 → 즉시 클라우드에서 다시 읽음.
const BRIDGE = 'http://127.0.0.1:47615/heartbeat';
async function heartbeat(reason) {
  const { session, desktop } = await chrome.storage.local.get(['session', 'desktop']);
  try {
    const r = await fetch(BRIDGE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ v: chrome.runtime.getManifest().version, session_active: !!session?.active, reason }),
    });
    const j = await r.json();
    await setLocal({ desktop: { at: Date.now(), rev: j.session_rev } });
    if (desktop && desktop.rev !== j.session_rev) await pullCloud();
  } catch {
    /* PC 앱이 꺼져 있음 */
  }
}

// 아이콘 배지: 세션 중 남은 분
async function updateBadge() {
  const { session, goals } = await getLocal();
  if (sessionLive(session) && session.ends_at) {
    const left = Math.ceil((Date.parse(session.ends_at) - Date.now()) / 60000);
    chrome.action.setBadgeBackgroundColor({ color: '#2e7d32' });
    chrome.action.setBadgeText({ text: String(left) });
  } else {
    const g = goals.find((x) => x.id === session.goal_id);
    const h = g?.health ?? 100;
    chrome.action.setBadgeBackgroundColor({ color: h < 40 ? '#8d6e63' : '#c9a227' });
    chrome.action.setBadgeText({ text: h < 70 ? '!' : '' }); // 시든 나무가 있으면 표시
  }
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
    else await pushSettings((await getLocal()).settings); // 첫 로그인: 내 설정 행 생성
  }
  if (goals) upd.goals = goals;
  if (fs && fs.length) {
    const f = fs[0];
    upd.session = { active: f.active, goal_id: f.goal_id, started_at: f.started_at, ends_at: f.ends_at, duration_min: f.duration_min };
  }
  await setLocal(upd);
  if (upd.settings) await syncBlockRules();
  flushOutbox();
  if (upd.session?.active && upd.session.ends_at) chrome.alarms.create('session-end', { when: Date.parse(upd.session.ends_at) });
  await endIfExpired();
}

// ---------- 정해진 시간 세션 ----------
async function endIfExpired() {
  const { session, goals } = await getLocal();
  if (!session.active || !session.ends_at || Date.now() < Date.parse(session.ends_at)) return;
  await pushSession({ ...session, active: false });
  const g = goals.find((x) => x.id === session.goal_id);
  chrome.notifications.create('session-done-' + Date.now(), {
    type: 'basic', iconUrl: 'icons/128.png',
    title: '🌳 집중 세션 완료!',
    message: `${session.duration_min}분 완주 — 나무 건강 +10${g ? `\n🎯 ${g.title}` : ''}`,
  });
}

async function pushSettings(settings) {
  await setLocal({ settings });
  await syncBlockRules();
  const { blocked_sites, allowed_sites, allowed_apps, questions, pass_minutes, session_presets } = settings;
  await safe(() => rest('settings', {
    method: 'POST', prefer: 'resolution=merge-duplicates',
    body: { blocked_sites, allowed_sites, allowed_apps, questions, pass_minutes, session_presets, updated_at: new Date().toISOString() },
  }));
}

async function pushSession(session) {
  await setLocal({ session });
  const { active, goal_id, started_at, ends_at, duration_min } = session;
  await safe(() => rest('focus_state', {
    method: 'POST', prefer: 'resolution=merge-duplicates',
    body: { active, goal_id, started_at, ends_at: ends_at || null, duration_min: duration_min || null, updated_at: new Date().toISOString() },
  }));
  // 서버 트리거가 건강도를 바꿨을 수 있으니 목표 새로 고침
  const goals = await safe(() => rest('goals?select=*&order=created_at.asc'));
  if (goals) await setLocal({ goals });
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
    const { desktop, outbox = [] } = await chrome.storage.local.get(['desktop', 'outbox']);
    return { ...l, user: await currentUser(), goal, minutes: await goalMinutes(goal?.id),
      desktopAlive: !!desktop && Date.now() - desktop.at < 90_000, pending: outbox.length };
  },
  async startSession({ goal_id, duration_min, allowed_sites }) {
    if (Array.isArray(allowed_sites)) {
      const { settings } = await getLocal();
      await pushSettings({ ...settings, allowed_sites });
    }
    const now = Date.now();
    const ends_at = new Date(now + duration_min * 60_000).toISOString();
    await pushSession({ active: true, goal_id, started_at: new Date(now).toISOString(), ends_at, duration_min });
    chrome.alarms.create('session-end', { when: Date.parse(ends_at) });
    await chrome.storage.session.remove('sample');
    checkDistraction();
    updateBadge();
    heartbeat('session');
    return true;
  },
  async stopSession() {
    const { session } = await getLocal();
    if (!session.active) return true;
    await pushSession({ ...session, active: false });
    chrome.alarms.clear('session-end');
    updateBadge();
    heartbeat('session');
    return true;
  },
  async saveSettings({ settings }) { await pushSettings(settings); return true; },
  async saveConfig({ url, key }) { await setLocal({ supaUrl: url, supaKey: key }); return true; },
  async signIn({ email, password }) { const a = await signIn(email, password); await pullCloud(); return !!a; },
  async signUp({ email, password }) { const a = await signUp(email, password); if (a) await pullCloud(); return !!a; },
  async signOut() { await signOut(); await syncBlockRules(); updateBadge(); return true; },
  async addGoal({ title, due_date, target_hours }) {
    const r = await rest('goals', { method: 'POST', prefer: 'return=representation', body: { title, due_date: due_date || null, target_hours } });
    if (!r) throw new Error('로그인 후 목표를 추가할 수 있습니다.');
    await pullCloud();
    return r[0];
  },
  async stats({ days = 7 }) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return rest('rpc/focus_stats', { method: 'POST', body: { p_days: days, p_tz: tz } });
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
    post('gate_logs', { site: key, answers, minutes });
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
async function ensureAlarms() {
  if (!(await chrome.alarms.get('tick'))) chrome.alarms.create('tick', { periodInMinutes: 1 });
  if (!(await chrome.alarms.get('recheck'))) chrome.alarms.create('recheck', { periodInMinutes: 0.5 });
}
chrome.runtime.onInstalled.addListener(async () => { await ensureAlarms(); await syncBlockRules(); pullCloud(); heartbeat('install'); });
chrome.runtime.onStartup.addListener(async () => { await ensureAlarms(); await syncBlockRules(); pullCloud(); heartbeat('startup'); });

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'tick') { await pullCloud(); await expirePasses(); }
  if (a.name === 'recheck') { await sampleFocus(); await expirePasses(); await checkDistraction(); heartbeat('tick'); }
  updateBadge();
  if (a.name.startsWith('pass-expiry:')) await expirePasses();
  if (a.name === 'session-end') await endIfExpired();
});

chrome.tabs.onActivated.addListener(() => checkDistraction());
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete' || info.url) checkDistraction(); });
chrome.windows.onFocusChanged.addListener((w) => {
  checkDistraction();
  if (w !== chrome.windows.WINDOW_ID_NONE) heartbeat('focus'); // 브라우저가 앞에 오는 즉시 PC 앱에 알림
});

// 서비스 워커가 깨어날 때마다 규칙 보정
syncBlockRules().catch((e) => console.warn('syncBlockRules', e));
ensureAlarms();
