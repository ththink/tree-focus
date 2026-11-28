import { renderTreeSVG, treeProgress, treeHealth, seedFrom } from './tree.js';
const $ = (id) => document.getElementById(id);
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let api, st, duration = null, appsDirty = false, treeKey = '', setFilled = false;

function tab(main) {
  $('vMain').hidden = !main; $('vSet').hidden = main;
  $('tabMain').classList.toggle('sel', main); $('tabSet').classList.toggle('sel', !main);
}
$('tabMain').onclick = () => tab(true);
$('tabSet').onclick = () => tab(false);

async function refresh() {
  st = await api.get_state();
  if (st.notice) { $('notice').textContent = st.notice; $('notice').hidden = false; setTimeout(() => ($('notice').hidden = true), 8000); }
  $('err').textContent = st.error ? `동기화 오류: ${st.error}` : (!st.logged_in ? '설정 탭에서 로그인하세요.' : '');
  if (!st.logged_in && !setFilled) tab(false);
  // 설정 탭
  $('loggedIn').hidden = !st.logged_in; $('loggedOut').hidden = st.logged_in;
  $('who').textContent = st.email || '';
  if (!setFilled) { $('url').value = st.url; $('key').value = st.key; $('auto').checked = st.autostart; setFilled = true; }

  const goals = st.goals || [], goal = st.goal, on = !!st.session.active;
  const opts = goals.length ? goals.map((g) => `<option value="${esc(g.id)}" ${g.id === goal?.id ? 'selected' : ''}>🎯 ${esc(g.title)}</option>`).join('') : '<option value="">설정 탭에서 목표를 추가하세요</option>';
  if ($('goalSel').innerHTML !== opts) $('goalSel').innerHTML = opts;
  $('goalSel').disabled = on;

  const target = goal?.target_hours || 50, health = goal?.health ?? 100, m = st.minutes;
  const key = [goal?.id, m.total, m.today, health, target].join('|');
  if (key !== treeKey) {  // 바뀔 때만 다시 그림
    treeKey = key;
    $('tree').innerHTML = renderTreeSVG({ minutes: m.total, targetHours: target, seed: seedFrom(goal?.id || 'none'), health, todayMinutes: m.today });
  }
  const pr = treeProgress(m.total, target), hs = treeHealth(health);
  $('stageName').textContent = `${pr.name} · Lv.${pr.stage}`;
  $('pct').textContent = `${(pr.p * 100).toFixed(1)}% / ${target}시간`;
  $('todayChip').textContent = `오늘 새 잎 ${Math.floor(m.today / 10)}장`;
  $('nextChip').textContent = pr.done ? '완성!' : `다음 잎까지 ${pr.nextIn}분`;
  $('totalChip').textContent = `누적 ${fmt(m.total)}`;
  const br = st.browsers || [];
  $('extChip').textContent = (br.length ? `🧩 확장 연결: ${br.map((b) => b.replace('.exe', '')).join(', ')}` : '🧩 확장 연결 안 됨') + (st.pending ? ` · 전송 대기 ${st.pending}` : '');
  $('extChip').title = br.length ? '이 브라우저들은 확장이 감시합니다' : '세션 중 확장이 없는 브라우저를 쓰면 경고가 뜹니다';
  $('health').textContent = `${hs.name} ${hs.h}`;
  $('healthBar').style.width = `${hs.h}%`; $('healthBar').style.background = hs.color;

  $('idle').hidden = on; $('run').hidden = !on;
  if (!on) {
    const presets = st.settings.session_presets?.length ? st.settings.session_presets : [25, 50, 90];
    if (!presets.includes(duration)) duration = presets.includes(50) ? 50 : presets[0];
    const html = presets.map((x) => `<button data-m="${x}" class="${x === duration ? 'sel' : ''}">${x}분</button>`).join('');
    if ($('durs').innerHTML !== html) {
      $('durs').innerHTML = html;
      $('durs').querySelectorAll('button').forEach((b) => (b.onclick = () => { duration = +b.dataset.m; refresh(); }));
    }
    if (!appsDirty) $('apps').value = st.settings.allowed_apps.join('\n');
    $('startBtn').disabled = !goal || !st.logged_in;
  } else {
    $('runInfo').textContent = `🎯 ${goal?.title || ''} · ${st.session.duration_min || '?'}분 세션`;
    const ends = Date.parse(st.session.ends_at), left = Math.max(0, ends - Date.now());
    const total = (st.session.duration_min || 1) * 60000;
    $('timer').textContent = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
    $('timeBar').style.width = `${(1 - left / total) * 100}%`;
  }
}

$('goalSel').onchange = () => api.select_goal($('goalSel').value);
$('apps').oninput = () => (appsDirty = true);
$('running').onfocus = async () => {
  const list = await api.running_apps();
  $('running').innerHTML = '<option value="">지금 열려 있는 앱에서 추가…</option>' + list.map((p) => `<option>${esc(p)}</option>`).join('');
};
$('running').onchange = () => {
  const v = $('running').value; if (!v) return;
  const cur = $('apps').value.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!cur.includes(v)) $('apps').value = [...cur, v].join('\n');
  appsDirty = true; $('running').value = '';
};
$('startBtn').onclick = async () => {
  $('startBtn').disabled = true;
  await api.start_session($('goalSel').value, duration, $('apps').value.split('\n'));
  appsDirty = false; refresh();
};
$('giveUp').onclick = () => { $('giveUpBox').hidden = true; $('confirmBox').hidden = false; };
$('keep').onclick = () => { $('giveUpBox').hidden = false; $('confirmBox').hidden = true; };
$('confirmGiveUp').onclick = async () => { await api.give_up(); $('giveUpBox').hidden = false; $('confirmBox').hidden = true; refresh(); };

const auth = (signup) => async () => {
  const r = await api.login($('url').value, $('key').value, $('email').value, $('pw').value, signup);
  $('authMsg').textContent = r.msg || (r.ok ? '로그인됨' : '');
  $('authMsg').className = r.ok ? 'muted' : 'err';
  if (r.ok && !r.msg) { $('pw').value = ''; tab(true); }
  refresh();
};
$('login').onclick = auth(false);
$('signup').onclick = auth(true);
$('logout').onclick = async () => { await api.logout(); refresh(); };
$('addGoal').onclick = async () => {
  const t = $('gTitle').value.trim();
  if (!t) { $('goalMsg').textContent = '목표를 입력하세요'; return; }
  const r = await api.add_goal(t, $('gDue').value, $('gHours').value);
  $('goalMsg').textContent = r.ok ? '추가됨' : r.msg;
  if (r.ok) { $('gTitle').value = ''; setTimeout(() => tab(true), 600); }
};
$('auto').onchange = async () => ($('auto').checked = await api.set_autostart($('auto').checked));

function start() { api = window.pywebview.api; refresh(); setInterval(refresh, 1000); }
if (window.pywebview?.api) start(); else window.addEventListener('pywebviewready', start);
