// 집중 세션 중 허용 목록 밖 사이트 → 전체화면 경고
(() => {
  if (document.getElementById('__focus_tree_overlay')) return;
  const host = location.hostname;
  const root = document.createElement('div');
  root.id = '__focus_tree_overlay';
  const sh = root.attachShadow({ mode: 'closed' });
  sh.innerHTML = `
  <style>
    .wrap{position:fixed;inset:0;z-index:2147483647;background:#0f1714;color:#f1f5f2;
      display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Malgun Gothic",sans-serif}
    .box{max-width:520px;padding:32px;text-align:center}
    h1{font-size:28px;margin:0 0 12px}
    p{font-size:16px;line-height:1.6;color:#c8d3cc;margin:0 0 24px}
    b{color:#9be7a6}
    button{font:inherit;font-size:15px;border:0;border-radius:10px;padding:12px 18px;margin:6px;cursor:pointer}
    .pri{background:#43a047;color:#fff}.sec{background:#2b3a33;color:#dfe7e2}
  </style>
  <div class="wrap"><div class="box">
    <h1>🌱 집중 세션 중입니다</h1>
    <p><b>${host}</b> 은(는) 업무 허용 목록에 없습니다.<br>지금 이 화면이 목표에 도움이 되나요?</p>
    <button class="pri" id="back">업무로 돌아가기</button>
    <button class="sec" id="allow">이 사이트는 업무용 (허용 목록 추가)</button>
    <button class="sec" id="stop">세션 종료</button>
  </div></div>`;
  const close = () => root.remove();
  sh.getElementById('back').onclick = () => { close(); history.length > 1 ? history.back() : window.close(); };
  sh.getElementById('allow').onclick = () => chrome.runtime.sendMessage({ type: 'allowCurrentSite' }, close);
  sh.getElementById('stop').onclick = () => chrome.runtime.sendMessage({ type: 'stopSession' }, close);
  document.documentElement.appendChild(root);
})();
