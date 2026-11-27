import { renderTreeSVG, treeProgress, seedFrom } from './lib/tree.js';
const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((res) => chrome.runtime.sendMessage(m, res));
const opts = (e) => { e?.preventDefault(); chrome.runtime.openOptionsPage(); };
$('openOpts').onclick = opts; $('openOpts1').onclick = opts;

let st;
async function load(goalId) {
  const r = await send({ type: 'getState', goal_id: goalId });
  if (!r?.ok) { $('err').textContent = r?.error || '오류'; return; }
  st = r.data;
  $('login').hidden = !!st.user;
  const goals = st.goals.filter((g) => g.active);
  const goal = st.goal;
  $('goalSel').innerHTML = goals.length
    ? goals.map((g) => `<option value="${g.id}" ${g.id === goal?.id ? 'selected' : ''}>🎯 ${escapeHtml(g.title)}</option>`).join('')
    : '<option>설정에서 목표를 추가하세요</option>';
  $('goalSel').disabled = st.session.active;
  const minutes = st.minutes;
  const target = goal?.target_hours || 50;
  const pr = treeProgress(minutes.total, target);
  $('tree').innerHTML = renderTreeSVG(minutes.total, target, seedFrom(goal?.id || 'none'));
  $('stageName').textContent = pr.name;
  $('stageNum').textContent = `Lv.${pr.stage}`;
  $('nextIn').textContent = `${pr.nextIn}분`;
  $('stageBar').style.width = `${((10 - pr.nextIn) / 10) * 100}%`;
  $('pct').textContent = `${(pr.p * 100).toFixed(1)}% (${target}시간 목표)`;
  $('mins').textContent = `${fmt(minutes.today)} / ${fmt(minutes.total)}`;
  const on = st.session.active;
  $('sessionBtn').textContent = on ? '집중 세션 종료' : '집중 세션 시작';
  $('sessionBtn').classList.toggle('pri', !on);
  $('sessionBtn').disabled = !goal;
  $('sessionInfo').textContent = on ? `${new Date(st.session.started_at).toLocaleTimeString()} 시작 · 허용 목록 밖 활동 시 경고` : '';
}
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('sessionBtn').onclick = async () => {
  if (st.session.active) await send({ type: 'stopSession' });
  else await send({ type: 'startSession', goal_id: $('goalSel').value });
  load();
};
$('goalSel').onchange = () => load($('goalSel').value);
load();
