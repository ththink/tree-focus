import { renderTreeSVG, treeProgress, treeHealth, seedFrom } from './lib/tree.js';
const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((res) => chrome.runtime.sendMessage(m, res));
const opts = (e) => { e?.preventDefault(); chrome.runtime.openOptionsPage(); };
$('openOpts').onclick = opts; $('openOpts1').onclick = opts;

let st, duration = null, timerId = null, allowedDirty = false;
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function load(goalId) {
  const r = await send({ type: 'getState', goal_id: goalId });
  if (!r?.ok) { $('err').textContent = r?.error || '오류'; return; }
  st = r.data;
  $('login').hidden = !!st.user;
  const goals = st.goals.filter((g) => g.active);
  const goal = st.goal;
  $('goalSel').innerHTML = goals.length
    ? goals.map((g) => `<option value="${g.id}" ${g.id === goal?.id ? 'selected' : ''}>🎯 ${esc(g.title)}</option>`).join('')
    : '<option>설정에서 목표를 추가하세요</option>';
  const on = st.session.active;
  $('goalSel').disabled = on;

  const target = goal?.target_hours || 50;
  const health = goal?.health ?? 100;
  const pr = treeProgress(st.minutes.total, target);
  const hs = treeHealth(health);
  $('tree').innerHTML = renderTreeSVG(st.minutes.total, target, seedFrom(goal?.id || 'none'), health);
  $('stageName').textContent = pr.name;
  $('stageNum').textContent = `Lv.${pr.stage}`;
  $('health').textContent = `${hs.name} ${hs.h}/100`;
  $('healthBar').style.width = `${hs.h}%`;
  $('healthBar').style.background = hs.leaf[0];
  $('nextIn').textContent = `${pr.nextIn}분`;
  $('stageBar').style.width = `${((10 - pr.nextIn) / 10) * 100}%`;
  $('pct').textContent = `${(pr.p * 100).toFixed(1)}% (${target}시간 목표)`;
  $('mins').textContent = `${fmt(st.minutes.today)} / ${fmt(st.minutes.total)}`;

  $('idle').hidden = on;
  $('running').hidden = !on;
  if (!on) {
    const presets = st.settings.session_presets?.length ? st.settings.session_presets : [25, 50, 90];
    if (!presets.includes(duration)) duration = presets.includes(50) ? 50 : presets[0];
    $('durs').innerHTML = '';
    for (const m of presets) {
      const b = document.createElement('button');
      b.textContent = `${m}분`;
      b.classList.toggle('sel', m === duration);
      b.onclick = () => { duration = m; document.querySelectorAll('#durs button').forEach((x) => x.classList.toggle('sel', x === b)); };
      $('durs').appendChild(b);
    }
    if (!allowedDirty) $('allowed').value = st.settings.allowed_sites.join('\n');
    $('startBtn').disabled = !goal;
    clearInterval(timerId);
  } else {
    $('runInfo').textContent = `🎯 ${goal?.title || ''} · ${st.session.duration_min || '?'}분 세션`;
    clearInterval(timerId);
    tick();
    timerId = setInterval(tick, 1000);
  }
}

function tick() {
  const s = st.session;
  if (!s.ends_at) { $('timer').textContent = '--:--'; return; }
  const left = Math.max(0, Date.parse(s.ends_at) - Date.now());
  const total = (s.duration_min || 1) * 60_000;
  const mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);
  $('timer').textContent = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  $('timeBar').style.width = `${(1 - left / total) * 100}%`;
  if (left === 0) { clearInterval(timerId); setTimeout(() => load(), 1500); }
}

$('allowed').addEventListener('input', () => (allowedDirty = true));
$('startBtn').onclick = async () => {
  $('startBtn').disabled = true;
  const allowed_sites = $('allowed').value.split('\n').map((x) => x.trim()).filter(Boolean);
  await send({ type: 'startSession', goal_id: $('goalSel').value, duration_min: duration, allowed_sites });
  allowedDirty = false;
  load();
};
$('giveUp').onclick = async () => {
  if (!confirm('세션을 포기하면 나무 건강이 -10 됩니다. 포기할까요?')) return;
  await send({ type: 'stopSession' });
  load();
};
$('goalSel').onchange = () => load($('goalSel').value);
load();
