import { questionsOf, MIN_ANSWER_CHARS } from './lib/defaults.js';
import { renderTreeSVG, seedFrom } from './lib/tree.js';

const $ = (id) => document.getElementById(id);
const target = decodeURIComponent(location.hash.slice(1)) || '';
let host = '';
try { host = new URL(target).hostname; } catch {}
$('site').textContent = host || '차단된 사이트';

const send = (m) => new Promise((res) => chrome.runtime.sendMessage(m, res));
const st = (await send({ type: 'getState' }))?.data || {};
const Q = questionsOf(st.settings || {});
$('sessNote').hidden = !st.session?.active;
const answers = Array(Q.length).fill('');
let i = 0, minutes = null;

if (st.goal) {
  $('goal').textContent = `🎯 목표: ${st.goal.title}${st.goal.due_date ? ` (${st.goal.due_date})` : ''}`;
  $('tree').innerHTML = renderTreeSVG({ minutes: st.minutes.total, targetHours: st.goal.target_hours, seed: seedFrom(st.goal.id), health: st.goal.health ?? 100, todayMinutes: st.minutes.today });
}

function show() {
  $('step').textContent = `${i + 1} / ${Q.length}`;
  $('prog').style.width = `${(i / Q.length) * 100}%`;
  $('question').textContent = Q[i];
  $('answer').value = answers[i];
  $('prev').disabled = i === 0;
  $('next').textContent = i === Q.length - 1 ? '완료' : '다음';
  validate();
  $('answer').focus();
}
function validate() {
  const n = $('answer').value.trim().length;
  $('next').disabled = n < MIN_ANSWER_CHARS;
  $('hint').textContent = n < MIN_ANSWER_CHARS ? `최소 ${MIN_ANSWER_CHARS}자 이상 (${n}/${MIN_ANSWER_CHARS})` : '';
}
$('answer').addEventListener('input', validate);
$('answer').addEventListener('paste', (e) => e.preventDefault());
$('answer').addEventListener('drop', (e) => e.preventDefault());
$('prev').onclick = () => { answers[i] = $('answer').value; i--; show(); };
$('next').onclick = () => {
  answers[i] = $('answer').value.trim();
  if (i < Q.length - 1) { i++; show(); return; }
  $('qcard').hidden = true; $('dcard').hidden = false;
};
for (const m of st.settings?.pass_minutes || [5, 10, 15]) {
  const b = document.createElement('button');
  b.textContent = `${m}분`;
  b.onclick = () => {
    minutes = m;
    document.querySelectorAll('#durs button').forEach((x) => x.classList.toggle('sel', x === b));
    $('enter').disabled = false;
  };
  $('durs').appendChild(b);
}
const leave = () => (history.length > 1 ? history.back() : chrome.tabs.getCurrent((t) => t && chrome.tabs.remove(t.id)));
$('leave').onclick = leave;
$('leave2').onclick = leave;
$('enter').onclick = async () => {
  $('enter').disabled = true;
  await send({ type: 'gateSubmit', target, minutes, answers: Q.map((q, k) => ({ q, a: answers[k] })) });
  location.replace(target);
};
show();
