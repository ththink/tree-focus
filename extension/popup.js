import { renderTreeSVG, treeProgress, treeHealth, seedFrom } from './lib/tree.js';
const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((res) => chrome.runtime.sendMessage(m, res));
const opts = (e) => { e?.preventDefault(); chrome.runtime.openOptionsPage(); };
$('openOpts').onclick = opts; $('openOpts1').onclick = opts;

let st, duration = null, timerId = null, allowedDirty = false;
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  setTimeout(() => $('toast').classList.remove('on'), 3500);
}

async function load(goalId) {
  const r = await send({ type: 'getState', goal_id: goalId });
  if (!r?.ok) { $('err').textContent = r?.error || '오류'; return; }
  $('err').textContent = '';
  st = r.data;
  $('login').hidden = !!st.user;
  const goals = st.goals.filter((g) => g.active);
  const goal = st.goal;
  $('goalSel').innerHTML = goals.length
    ? goals.map((g) => `<option value="${esc(g.id)}" ${g.id === goal?.id ? 'selected' : ''}>🎯 ${esc(g.title)}</option>`).join('')
    : '<option value="">설정에서 목표를 추가하세요</option>';
  const on = st.session.active;
  $('goalSel').disabled = on;

  const target = goal?.target_hours || 50;
  const health = goal?.health ?? 100;
  const pr = treeProgress(st.minutes.total, target);
  const hs = treeHealth(health);
  $('tree').innerHTML = renderTreeSVG({ minutes: st.minutes.total, targetHours: target, seed: seedFrom(goal?.id || 'none'), health, todayMinutes: st.minutes.today });
  $('stageName').textContent = `${pr.name} · Lv.${pr.stage}`;
  $('pct').textContent = `${(pr.p * 100).toFixed(1)}% / ${target}시간`;
  const today = Math.floor(st.minutes.today / 10);
  $('todayChip').textContent = `오늘 새 잎 ${today}장`;
  $('nextChip').textContent = pr.done ? '완성!' : `다음 잎까지 ${pr.nextIn}분`;
  $('totalChip').textContent = `누적 ${fmt(st.minutes.total)}`;
  $('pcChip').textContent = st.desktopAlive ? '🖥 PC 앱 연결됨' : '🖥 PC 앱 꺼짐';
  $('pcChip').title = st.desktopAlive ? '브라우저 밖 프로그램도 감지 중' : 'Windows 앱이 꺼져 있어 브라우저 밖 활동은 감지되지 않습니다';
  if (st.pending) $('pcChip').textContent += ` · 전송 대기 ${st.pending}`;
  $('health').textContent = `${hs.name} ${hs.h}`;
  $('healthBar').style.width = `${hs.h}%`;
  $('healthBar').style.background = hs.color;

  // 지난번 팝업 이후 자란 만큼 알려주기
  if (goal) {
    const key = 'seen:' + goal.id;
    const prev = (await chrome.storage.local.get(key))[key];
    if (prev && pr.stage > prev.stage) toast(`🌱 지난번 이후 잎 ${pr.stage - prev.stage}장이 새로 자랐어요`);
    else if (prev && hs.h < prev.health) toast(`🥀 나무 건강이 ${prev.health - hs.h} 줄었어요 (${hs.weather})`);
    else if (prev && hs.h > prev.health) toast(`💧 나무 건강이 ${hs.h - prev.health} 회복됐어요`);
    chrome.storage.local.set({ [key]: { stage: pr.stage, health: hs.h } });
  }

  $('idle').hidden = on;
  $('running').hidden = !on;
  clearInterval(timerId);
  if (!on) {
    const presets = st.settings.session_presets?.length ? st.settings.session_presets : [25, 50, 90];
    if (!presets.includes(duration)) duration = presets.includes(50) ? 50 : presets[0];
    $('durs').innerHTML = presets.map((m) => `<button data-m="${m}" class="${m === duration ? 'sel' : ''}">${m}분</button>`).join('');
    $('durs').querySelectorAll('button').forEach((b) => (b.onclick = () => {
      duration = +b.dataset.m;
      $('durs').querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b));
    }));
    if (!allowedDirty) $('allowed').value = st.settings.allowed_sites.join('\n');
    $('startBtn').disabled = !goal || !st.user;
    $('startBtn').title = st.user ? '' : '로그인 후 시작할 수 있습니다';
  } else {
    $('runInfo').textContent = `🎯 ${goal?.title || ''} · ${st.session.duration_min || '?'}분 세션`;
    $('giveUpBox').hidden = false; $('confirmBox').hidden = true;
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
  if (left === 0) { clearInterval(timerId); setTimeout(() => load(), 2000); }
}

$('allowed').addEventListener('input', () => (allowedDirty = true));
$('startBtn').onclick = async () => {
  $('startBtn').disabled = true;
  const allowed_sites = $('allowed').value.split('\n').map((x) => x.trim()).filter(Boolean);
  const r = await send({ type: 'startSession', goal_id: $('goalSel').value, duration_min: duration, allowed_sites });
  if (!r?.ok) $('err').textContent = r?.error || '시작 실패';
  allowedDirty = false;
  load();
};
// popup 안에서는 confirm()이 동작하지 않을 수 있어 화면 안 확인 단계로 처리
$('giveUp').onclick = () => { $('giveUpBox').hidden = true; $('confirmBox').hidden = false; };
$('keep').onclick = () => { $('giveUpBox').hidden = false; $('confirmBox').hidden = true; };
$('confirmGiveUp').onclick = async () => { await send({ type: 'stopSession' }); load(); };
$('goalSel').onchange = () => load($('goalSel').value);
load();
