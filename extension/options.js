import { DEFAULT_QUESTIONS } from './lib/defaults.js';
import { DEFAULT_SUPABASE_URL } from './lib/config.js';
const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((res) => chrome.runtime.sendMessage(m, res));
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const flash = (el, txt, err) => { el.textContent = txt; el.className = err ? 'err' : 'muted'; };

async function render() {
  const cfg = await chrome.storage.local.get(['supaUrl', 'supaKey']);
  $('url').value = cfg.supaUrl || ''; $('key').value = cfg.supaKey || '';
  if (DEFAULT_SUPABASE_URL && !cfg.supaUrl) $('cfgCard').hidden = true; // 배포판: 연결 정보 내장
  const r = await send({ type: 'getState' });
  if (!r?.ok) return;
  const st = r.data;
  $('loggedOut').hidden = !!st.user; $('loggedIn').hidden = !st.user;
  $('who').textContent = st.user?.email || '';
  $('goals').innerHTML = st.goals.length ? '' : '<p class="muted">아직 목표가 없습니다.</p>';
  for (const g of st.goals) {
    const d = document.createElement('div'); d.className = 'goal';
    d.innerHTML = `<span>🎯 <b></b> <span class="muted"></span></span><button>삭제</button>`;
    d.querySelector('b').textContent = g.title;
    d.querySelector('.muted').textContent = `${g.due_date ? g.due_date + ' · ' : ''}${g.target_hours}시간`;
    d.querySelector('button').onclick = async () => { if (confirm(`'${g.title}' 목표와 기록을 삭제할까요?`)) { await send({ type: 'deleteGoal', id: g.id }); render(); } };
    $('goals').appendChild(d);
  }
  const s = st.settings;
  $('blocked').value = s.blocked_sites.join('\n');
  $('allowed').value = s.allowed_sites.join('\n');
  $('apps').value = s.allowed_apps.join('\n');
  $('passMin').value = s.pass_minutes.join(', ');
  $('sessMin').value = (s.session_presets || [25, 50, 90]).join(', ');
  const qs = s.questions?.length ? s.questions : DEFAULT_QUESTIONS;
  $('qs').innerHTML = '';
  for (let i = 0; i < 10; i++) {
    const l = document.createElement('label'); l.textContent = `Q${i + 1}`;
    const t = document.createElement('input'); t.className = 'q'; t.value = qs[i] || '';
    $('qs').append(l, t);
  }
}

async function renderStats() {
  const r = await send({ type: 'stats', days: 7 });
  if (!r?.ok || !r.data) return;
  const rows = r.data, max = Math.max(60, ...rows.map((x) => x.focus_min));
  const sum = (k) => rows.reduce((s, x) => s + x[k], 0);
  const fm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
  $('statSum').textContent = `집중 ${fm(sum('focus_min'))} · 잎 ${Math.floor(sum('focus_min') / 10)}송이 · 완주 ${sum('completed')}회 · 포기 ${sum('given_up')}회 · 이탈 ${sum('distractions')}분`;
  const wd = ['일', '월', '화', '수', '목', '금', '토'];
  $('stats').innerHTML = rows.map((x) => {
    const d = new Date(x.day + 'T00:00:00');
    return `<div class="srow"><span>${d.getMonth() + 1}/${d.getDate()} ${wd[d.getDay()]}</span><div class="bar"><i style="width:${(x.focus_min / max) * 100}%"></i></div><span class="n">${fm(x.focus_min)}</span><span class="ev">✓${x.completed} ✕${x.given_up} ⚠${x.distractions}</span></div>`;
  }).join('');
}

$('saveCfg').onclick = async () => {
  await send({ type: 'saveConfig', url: $('url').value.trim(), key: $('key').value.trim() });
  flash($('cfgMsg'), '저장됨');
};
const auth = (type) => async () => {
  const r = await send({ type, email: $('email').value.trim(), password: $('pw').value });
  if (!r.ok) return flash($('authMsg'), r.error, true);
  if (!r.data) return flash($('authMsg'), '가입 확인 메일을 확인한 뒤 로그인하세요.');
  render().then(renderStats);
};
$('signin').onclick = auth('signIn');
$('signup').onclick = auth('signUp');
$('signout').onclick = async () => { await send({ type: 'signOut' }); render(); };
$('addGoal').onclick = async () => {
  const title = $('gTitle').value.trim();
  if (!title) return flash($('goalMsg'), '목표를 입력하세요', true);
  const r = await send({ type: 'addGoal', title, due_date: $('gDue').value, target_hours: +$('gHours').value || 50 });
  if (!r.ok) return flash($('goalMsg'), r.error, true);
  $('gTitle').value = ''; render().then(renderStats);
};
$('resetQ').onclick = () => document.querySelectorAll('.q').forEach((t, i) => (t.value = DEFAULT_QUESTIONS[i]));
$('saveAll').onclick = async () => {
  const qs = [...document.querySelectorAll('.q')].map((t) => t.value.trim());
  const isDefault = qs.every((q, i) => q === DEFAULT_QUESTIONS[i]);
  const settings = {
    blocked_sites: lines($('blocked').value),
    allowed_sites: lines($('allowed').value),
    allowed_apps: lines($('apps').value).map((x) => x.toLowerCase()),
    pass_minutes: $('passMin').value.split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0),
    questions: isDefault ? [] : qs.filter(Boolean),
  };
  if (!settings.pass_minutes.length) settings.pass_minutes = [5, 10, 15];
  settings.session_presets = $('sessMin').value.split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0 && x <= 480);
  if (!settings.session_presets.length) settings.session_presets = [25, 50, 90];
  const r = await send({ type: 'saveSettings', settings });
  flash($('saveMsg'), r.ok ? '저장됨 (클라우드 동기화)' : r.error, !r.ok);
};
render().then(renderStats);
