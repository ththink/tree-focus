// 목표 나무 렌더러. 10분 = 1단계. 단계마다 가지/잎이 하나 이상 추가되고 크기도 커집니다.
// (desktop/tree.py 에 동일 알고리즘 포팅 — 수정 시 함께 수정)

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFrom(str) {
  let h = 2166136261;
  for (const c of String(str || 'focus')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export function buildTree(seed) {
  const rnd = mulberry32(seed);
  const els = [];
  const queue = [{ x: 100, y: 185, a: -Math.PI / 2, len: 42, d: 0 }];
  const MAX_D = 6;
  while (queue.length) {
    const b = queue.shift();
    const x2 = b.x + Math.cos(b.a) * b.len;
    const y2 = b.y + Math.sin(b.a) * b.len;
    els.push({ t: 'b', x1: b.x, y1: b.y, x2, y2, w: Math.max(0.8, 8 * Math.pow(0.66, b.d)) });
    if (b.d >= 3) {
      const n = 2 + (rnd() < 0.4 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const f = 0.5 + rnd() * 0.5;
        els.push({
          t: 'l', x: b.x + (x2 - b.x) * f + (rnd() - 0.5) * 6, y: b.y + (y2 - b.y) * f + (rnd() - 0.5) * 6,
          r: 3 + rnd() * 2.5, rot: Math.floor(rnd() * 180), g: Math.floor(rnd() * 3),
        });
      }
    }
    if (b.d < MAX_D) {
      const kids = b.d < 3 && rnd() < 0.3 ? 3 : 2;
      for (let i = 0; i < kids; i++) {
        const spread = (0.25 + rnd() * 0.35) * (i - (kids - 1) / 2) * 2 || (rnd() - 0.5) * 0.3;
        queue.push({ x: x2, y: y2, a: b.a + spread, len: b.len * (0.7 + rnd() * 0.12), d: b.d + 1 });
      }
    }
  }
  const leaves = els.filter((e) => e.t === 'l');
  const flowers = [];
  for (let i = 0; i < leaves.length; i += 4) flowers.push({ t: 'f', x: leaves[i].x, y: leaves[i].y });
  return els.concat(flowers);
}

export function treeProgress(minutes, targetHours = 50) {
  const stage = Math.floor((minutes || 0) / 10);
  const total = Math.max(1, Math.round(targetHours * 6));
  const p = Math.min(1, stage / total);
  let name = '씨앗';
  if (stage >= 1) name = '새싹';
  if (stage >= 3) name = '묘목';
  if (p >= 0.15) name = '어린 나무';
  if (p >= 0.4) name = '나무';
  if (p >= 0.75) name = '꽃 핀 나무';
  if (p >= 1) name = '열매 맺은 나무';
  return { stage, total, p, name, nextIn: 10 - ((minutes || 0) % 10) };
}

// 건강도 상태: 70↑ 건강 / 40↑ 시듦 / 15↑ 병듦 / 그 아래 고사 위기
export function treeHealth(health = 100) {
  const h = Math.max(0, Math.min(100, health ?? 100));
  if (h >= 70) return { h, key: 'ok', name: '건강', leaf: ['#4caf50', '#66bb6a', '#2e7d32'], sprout: '#8bc34a', stem: '#7cb342', bark: '#6d4c41' };
  if (h >= 40) return { h, key: 'wilt', name: '시듦', leaf: ['#c0ca33', '#cddc39', '#9e9d24'], sprout: '#c0ca33', stem: '#9e9d24', bark: '#6d4c41' };
  if (h >= 15) return { h, key: 'sick', name: '병듦', leaf: ['#a1887f', '#8d6e63', '#bcaaa4'], sprout: '#a1887f', stem: '#8d6e63', bark: '#5d4037' };
  return { h, key: 'dying', name: '고사 위기', leaf: ['#795548', '#6d4c41', '#8d6e63'], sprout: '#795548', stem: '#757575', bark: '#757575' };
}
// 잎 j 가 붙어 있는지 (병들수록 잎이 떨어짐)
export function leafKept(j, health) {
  const keep = health >= 40 ? 100 : health * 2;
  return ((j * 2654435761) >>> 0) % 100 < keep;
}

export function renderTreeSVG(minutes, targetHours = 50, seed = 1, health = 100) {
  const { stage, total, p } = treeProgress(minutes, targetHours);
  const hs = treeHealth(health);
  const LEAF = hs.leaf;
  const parts = [];
  parts.push('<ellipse cx="100" cy="188" rx="70" ry="9" fill="#8d6e63" opacity=".35"/>');
  // 떨어진 잎
  if (stage >= 3 && hs.h < 70) {
    const n = Math.min(12, Math.floor((100 - hs.h) / 6));
    for (let i = 0; i < n; i++) {
      const x = 45 + ((i * 37) % 110), y = 184 + ((i * 13) % 7);
      parts.push(`<ellipse cx="${x}" cy="${y}" rx="3.5" ry="1.6" fill="${LEAF[i % 3]}" transform="rotate(${(i * 47) % 180} ${x} ${y})"/>`);
    }
  }
  if (stage === 0) {
    parts.push('<ellipse cx="100" cy="184" rx="6" ry="4" fill="#795548"/>');
  } else if (stage < 3) {
    const h = 8 + stage * 6;
    parts.push(`<path d="M100 186 Q101 ${186 - h / 2} 100 ${186 - h}" stroke="${hs.stem}" stroke-width="2.5" fill="none" stroke-linecap="round"/>`);
    const droop = hs.h >= 70 ? 25 : hs.h >= 40 ? 50 : 75;
    parts.push(`<ellipse cx="94" cy="${186 - h}" rx="6" ry="3" fill="${hs.sprout}" transform="rotate(${-droop} 94 ${186 - h})"/>`);
    if (hs.h >= 15) parts.push(`<ellipse cx="106" cy="${186 - h}" rx="6" ry="3" fill="${hs.sprout}" transform="rotate(${droop} 106 ${186 - h})"/>`);
  } else {
    const els = buildTree(seed);
    const k = Math.max(1, Math.ceil(((stage - 2) / Math.max(1, total - 2)) * els.length));
    const s = 0.35 + 0.65 * p;
    const g = [];
    let j = -1;
    for (const e of els.slice(0, Math.min(k, els.length))) {
      if (e.t === 'b')
        g.push(`<line x1="${e.x1.toFixed(1)}" y1="${e.y1.toFixed(1)}" x2="${e.x2.toFixed(1)}" y2="${e.y2.toFixed(1)}" stroke="${hs.bark}" stroke-width="${e.w.toFixed(2)}" stroke-linecap="round"/>`);
      else if (e.t === 'l') {
        j++;
        if (!leafKept(j, hs.h)) continue;
        g.push(`<ellipse cx="${e.x.toFixed(1)}" cy="${e.y.toFixed(1)}" rx="${e.r.toFixed(1)}" ry="${(e.r * 0.55).toFixed(1)}" fill="${LEAF[e.g]}" transform="rotate(${e.rot} ${e.x.toFixed(1)} ${e.y.toFixed(1)})"/>`);
        if (hs.h < 40 && j % 3 === 0) g.push(`<circle cx="${e.x.toFixed(1)}" cy="${e.y.toFixed(1)}" r="1.2" fill="#3e2723"/>`);
      } else if (hs.h >= 70)
        g.push(`<circle cx="${e.x.toFixed(1)}" cy="${e.y.toFixed(1)}" r="${p >= 1 ? 3.2 : 2.6}" fill="${p >= 1 ? '#e53935' : '#f48fb1'}"/>`);
    }
    parts.push(`<g transform="translate(100 186) scale(${s.toFixed(3)}) translate(-100 -186)">${g.join('')}</g>`);
  }
  return `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="목표 나무">${parts.join('')}</svg>`;
}
