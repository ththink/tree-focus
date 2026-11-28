// Focus Tree 나무 렌더러 v2 — 확장·데스크톱(웹뷰)·미리보기·모바일이 모두 이 파일 하나를 씁니다.
//
// 성장: 집중 10분 = 잎 1장. 잎이 붙을 가지가 필요해지는 순간 그 가지가 자라나고, 나무 전체도 커집니다.
//       오늘 자란 잎은 연두색으로 강조, 가장 최근 잎은 반짝임 → 10분마다 변화가 눈에 보임.
// 단계: 씨앗 → 새싹 → 묘목 → 어린 나무 → 나무 → 꽃 핀 나무(60%~) → 열매 맺은 나무(100%)
// 건강: 70↑ 맑음 / 40↑ 가뭄(잎이 비율만큼 누렇게, 가지 처짐) / 15↑ 흐림(갈변·반점·낙엽) / 그 아래 비(대부분 낙엽, 회색 가지)
//       잎 색 변화가 건강 점수에 비례해 점진적이라 -5 한 번에도 차이가 보임.

const W = 240, H = 240, GROUND_Y = 196, MAX_D = 6, MAX_LEAVES = 900;

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash01 = (i, salt = 0) => (Math.imul(i + 1, 2654435761) + Math.imul(salt, 40503) >>> 0) % 10007 / 10007;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const f1 = (x) => Math.round(x * 10) / 10;

export function seedFrom(str) {
  let h = 2166136261;
  for (const c of String(str || 'focus')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export function treeProgress(minutes, targetHours = 50) {
  const total = Math.max(1, Math.round((targetHours || 50) * 6));
  const stage = Math.min(Math.floor((minutes || 0) / 10), total);
  const p = stage / total;
  let name = '씨앗';
  if (stage >= 1) name = '새싹';
  if (stage >= 3) name = '묘목';
  if (p >= 0.1) name = '어린 나무';
  if (p >= 0.3) name = '나무';
  if (p >= 0.6) name = '꽃 핀 나무';
  if (p >= 1) name = '열매 맺은 나무';
  return { stage, total, p, name, done: p >= 1, nextIn: p >= 1 ? 0 : 10 - ((minutes || 0) % 10) };
}

export function treeHealth(health = 100) {
  const h = Math.round(clamp(health ?? 100, 0, 100));
  if (h >= 70) return { h, key: 'ok', name: '건강', color: '#43a047', weather: '맑음' };
  if (h >= 40) return { h, key: 'wilt', name: '시듦', color: '#c9a227', weather: '가뭄' };
  if (h >= 15) return { h, key: 'sick', name: '병듦', color: '#8d6e63', weather: '흐림' };
  return { h, key: 'dying', name: '고사 위기', color: '#757575', weather: '비' };
}

// ---------- 뼈대 (목표마다 고정, 캐시) ----------
const cache = new Map();
function skeleton(seed, nLeaves) {
  const key = seed + ':' + nLeaves;
  if (cache.has(key)) return cache.get(key);
  const rnd = mulberry32(seed);
  const br = [];
  const q = [{ rel: (rnd() - 0.5) * 0.12, len: 1, d: 0, parent: -1 }];
  while (q.length) {
    const b = q.shift();
    const id = br.length;
    br.push({ ...b, id, kids: [] });
    if (b.parent >= 0) br[b.parent].kids.push(id);
    if (b.d < MAX_D) {
      const n = b.d === 0 ? 2 : rnd() < 0.28 ? 3 : 2;
      for (let i = 0; i < n; i++) {
        const side = i / (n - 1) - 0.5; // -0.5 … 0.5
        const rel = side * (0.75 + rnd() * 0.5) + (rnd() - 0.5) * 0.18;
        q.push({ rel, len: b.len * (0.7 + rnd() * 0.12), d: b.d + 1, parent: id });
      }
    }
  }
  // 잎 슬롯: 깊이 2 이상 가지에 길이 비례로 nLeaves 장 분배 (가지 생성 순서 = 잎 순서)
  const host = br.filter((b) => b.d >= 2);
  const L = host.reduce((s, b) => s + b.len, 0);
  const leaves = [];
  let acc = 0, made = 0;
  for (const b of host) {
    acc += (b.len / L) * nLeaves;
    const n = Math.round(acc) - made;
    made += n;
    for (let k = 0; k < n; k++) {
      leaves.push({
        i: leaves.length, b: b.id, t: 0.35 + 0.65 * ((k + 0.5) / n), side: k % 2 ? 1 : -1,
        ang: 0.5 + rnd() * 0.7, size: 6.5 + rnd() * 2.5, shade: Math.floor(rnd() * 3),
      });
    }
  }
  // 가지 탄생 시점 = 그 가지(하위 포함)에 붙는 첫 잎의 순번 → 잎이 필요해질 때 가지가 자람
  const first = new Array(br.length).fill(Infinity);
  for (const l of leaves) first[l.b] = Math.min(first[l.b], l.i);
  for (let i = br.length - 1; i >= 0; i--) for (const k of br[i].kids) first[i] = Math.min(first[i], first[k]);
  br.forEach((b, i) => (b.birth = first[i]));
  const sk = { br, leaves };
  cache.set(key, sk);
  return sk;
}

// ---------- 그리기 ----------
const PAL = {
  green: ['#2e7d32', '#43a047', '#66bb6a'], yellow: ['#c9a227', '#d8b638', '#e6c95a'],
  brown: ['#8d6e63', '#7b5e4f', '#a1887f'], fresh: '#aeea00',
};
const SKY = { ok: ['#bfe6ff', '#effaff'], wilt: ['#ffd98a', '#fff4dc'], sick: ['#c3cbcf', '#eceff1'], dying: ['#7d878d', '#b9c0c4'] };
const HILL = { ok: '#7cb342', wilt: '#b8a64a', sick: '#9c8a74', dying: '#7c6f63' };
const BARK = { ok: '#6d4c41', wilt: '#6d4c41', sick: '#5d4037', dying: '#757575' };

function leafPath(x, y, s, a) {
  const c = Math.cos(a), si = Math.sin(a);
  const P = (u, v) => `${f1(x + u * c - v * si)},${f1(y + u * si + v * c)}`;
  return `M${P(0, 0)}Q${P(s * 0.5, -s * 0.42)} ${P(s, 0)}Q${P(s * 0.5, s * 0.42)} ${P(0, 0)}Z`;
}
// 잎 1장(=10분) = 잎 세 개짜리 송이
const cluster = (x, y, s, a) => leafPath(x, y, s, a) + leafPath(x, y, s * 0.82, a - 0.6) + leafPath(x, y, s * 0.82, a + 0.6);
const cloud = (x, y, k, col) =>
  `<g fill="${col}"><ellipse cx="${x}" cy="${y}" rx="${22 * k}" ry="${10 * k}"/><circle cx="${x - 8 * k}" cy="${y - 6 * k}" r="${10 * k}"/><circle cx="${x + 7 * k}" cy="${y - 9 * k}" r="${12 * k}"/></g>`;

/**
 * @param {{minutes:number,targetHours?:number,seed?:number,health?:number,todayMinutes?:number,animate?:boolean}} o
 */
export function renderTreeSVG(o) {
  const { minutes = 0, targetHours = 50, seed = 1, health = 100, todayMinutes = 0, animate = true } = o || {};
  const pr = treeProgress(minutes, targetHours);
  const hs = treeHealth(health);
  const h = hs.h;
  const uid = 'ft' + Math.floor(Math.random() * 1e9).toString(36); // 한 페이지에 여러 나무가 있어도 id 충돌 없음
  const out = [];

  // 하늘 + 날씨
  const [s1, s2] = SKY[hs.key];
  out.push(`<defs><linearGradient id="${uid}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s1}"/><stop offset="1" stop-color="${s2}"/></linearGradient><clipPath id="${uid}c"><rect width="${W}" height="${H}" rx="22"/></clipPath><linearGradient id="${uid}b" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".2"/><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".14"/></linearGradient></defs>`);
  out.push(`<g clip-path="url(#${uid}c)"><rect width="${W}" height="${H}" fill="url(#${uid}s)"/>`);
  if (h >= 40) {
    const r = h >= 70 ? 17 : 21, col = h >= 70 ? '#ffd54f' : '#ffa000';
    out.push(`<circle cx="196" cy="44" r="${r + 10}" fill="${col}" opacity=".22"/><circle cx="196" cy="44" r="${r}" fill="${col}"/>`);
  }
  if (h < 70) out.push(cloud(60, 40, 0.9, h >= 40 ? '#fffdf5' : '#e3e7e9'));
  if (h < 40) out.push(cloud(150, 30, 1.1, '#d3d9dc'), cloud(205, 58, 0.8, '#cfd5d8'));
  if (h < 15) {
    out.push(cloud(110, 26, 1.4, '#9aa3a8'));
    const rain = [];
    for (let i = 0; i < 26; i++) {
      const x = (i * 53) % W, y = 40 + ((i * 37) % 140);
      rain.push(`M${x} ${y}l-3 9`);
    }
    out.push(`<path d="${rain.join('')}" stroke="#e3edf2" stroke-width="1.2" opacity=".75"/>`);
  }

  // 작은 나무일수록 가까이서 보기 (카메라 줌)
  const prz = pr.stage === 0 ? 0 : pr.p;
  const zoom = Math.max(1, 0.9 / (0.42 + 0.58 * Math.sqrt(prz)));
  out.push(`<g transform="translate(120 ${GROUND_Y - 6}) scale(${f1(zoom * 100) / 100}) translate(-120 ${-(GROUND_Y - 6)})">`);
  // 언덕 + 풀
  const hill = HILL[hs.key];
  out.push(`<path d="M-10 ${GROUND_Y + 6}Q120 ${GROUND_Y - 22} 250 ${GROUND_Y + 6}V250H-10Z" fill="${hill}"/><path d="M-10 ${GROUND_Y + 22}Q120 ${GROUND_Y + 2} 250 ${GROUND_Y + 22}V250H-10Z" fill="#000" opacity=".08"/>`);
  const grass = [];
  for (let i = 0; i < 14; i++) {
    const x = 12 + i * 16.5 + (hash01(i, 3) - 0.5) * 6, y = GROUND_Y + 4 + Math.abs(x - 120) * 0.1 + hash01(i, 4) * 10;
    grass.push(`M${f1(x - 2)} ${f1(y)}q-1 -3 -3 -5M${f1(x)} ${f1(y)}q0 -4 1 -7M${f1(x + 2)} ${f1(y)}q1 -3 3 -4`);
  }
  out.push(`<path d="${grass.join('')}" stroke="#000" stroke-opacity=".2" stroke-width="1" stroke-linecap="round" fill="none"/>`);

  const baseX = 120, baseY = GROUND_Y - 6;

  if (pr.stage === 0) {
    out.push(`<ellipse cx="${baseX}" cy="${baseY + 2}" rx="20" ry="6" fill="#6d4c41" opacity=".55"/><ellipse cx="${baseX}" cy="${baseY - 2}" rx="7" ry="5" fill="#8d6e63"/><path d="M${baseX} ${baseY - 6}q1 -5 4 -6" stroke="#9ccc65" stroke-width="1.6" fill="none" stroke-linecap="round"/></g></g>`);
    return wrap(out);
  }

  // ---- 나무 ----
  const nLeaves = Math.min(pr.total, MAX_LEAVES);
  const { br, leaves } = skeleton(seed, nLeaves);
  const shown = Math.min(nLeaves, Math.ceil((pr.stage * nLeaves) / pr.total));
  const grow = Math.max(2, nLeaves * 0.03);
  const scale = 0.42 + 0.58 * Math.sqrt(pr.p);
  const unit = 44 * scale;
  const droop = h >= 70 ? 0 : ((70 - h) / 70) * 0.6;

  const pos = new Array(br.length);
  for (const b of br) {
    const f = clamp((shown - b.birth + 1) / Math.min(grow, 2 + b.birth * 0.08));
    if (f <= 0) continue;
    const par = b.parent >= 0 ? pos[b.parent] : null;
    if (b.parent >= 0 && !par) continue;
    let a = (par ? par.a : -Math.PI / 2) + b.rel;
    a += droop * (b.d / MAX_D) * (Math.cos(a) >= 0 ? 1 : -1);
    const x1 = par ? par.x2 : baseX, y1 = par ? par.y2 : baseY;
    const len = b.len * unit * f;
    const w = Math.max(0.9, (11 * scale + 2) * Math.pow(0.62, b.d) * (0.5 + 0.5 * f));
    pos[b.id] = { x1, y1, x2: x1 + Math.cos(a) * len, y2: y1 + Math.sin(a) * len, a, w };
  }
  out.push(`<ellipse cx="${baseX}" cy="${baseY + 3}" rx="${f1(14 + 60 * scale * Math.min(1, shown / (nLeaves * 0.5)))}" ry="${f1(4 + 4 * scale)}" fill="#000" opacity=".14"/>`);

  // 수관 볼륨
  const tipCount = new Map();
  for (let i = 0; i < shown; i++) tipCount.set(leaves[i].b, (tipCount.get(leaves[i].b) || 0) + 1);
  if (pr.p >= 0.15) {
    const vol = h >= 70 ? '#1b5e20' : h >= 40 ? '#7a7424' : h >= 15 ? '#5d4c40' : '#555';
    const op = f1(0.45 * clamp((h - 10) / 40));
    const blobs = [];
    for (const [bid, n] of tipCount) {
      const p = pos[bid];
      if (p && n >= 2) blobs.push(`<circle cx="${f1(p.x2)}" cy="${f1(p.y2)}" r="${f1((7 + n * 1.8) * (0.6 + scale * 0.5))}"/>`);
    }
    if (op > 0) out.push(`<g fill="${vol}" opacity="${op}">${blobs.join('')}</g>`);
  }

  // 가지
  const bark = BARK[hs.key];
  const bp = [];
  for (const p of pos) {
    if (!p) continue;
    const nx = -Math.sin(p.a), ny = Math.cos(p.a), w1 = p.w / 2, w2 = Math.max(0.4, p.w * 0.31);
    bp.push(`M${f1(p.x1 + nx * w1)},${f1(p.y1 + ny * w1)}L${f1(p.x2 + nx * w2)},${f1(p.y2 + ny * w2)}L${f1(p.x2 - nx * w2)},${f1(p.y2 - ny * w2)}L${f1(p.x1 - nx * w1)},${f1(p.y1 - ny * w1)}Z`);
  }
  const bd = bp.join('');
  out.push(`<path d="${bd}" fill="${bark}" stroke="${bark}" stroke-width=".7" stroke-linejoin="round"/><path d="${bd}" fill="url(#${uid}b)"/>`);

  // 잎
  const yellowF = clamp((70 - h) / 30), brownF = clamp((40 - h) / 25), dropF = clamp((40 - h) / 40) * 0.92;
  const todayLeaves = Math.min(shown, Math.ceil(((todayMinutes || 0) / 10) * (nLeaves / pr.total)));
  const fresh = [], fallen = [], spots = [];
  const groups = { green: [[], [], []], yellow: [[], [], []], brown: [[], [], []] };
  const visibleLeaf = [];
  for (let i = 0; i < shown; i++) {
    const l = leaves[i], p = pos[l.b];
    if (!p) continue;
    const u = hash01(i, 7);
    if (u < dropF) { fallen.push(i); continue; }
    const x = p.x1 + (p.x2 - p.x1) * l.t, y = p.y1 + (p.y2 - p.y1) * l.t;
    const dir = Math.cos(p.a) >= 0 ? 1 : -1;
    const a = p.a + l.side * l.ang + (droop * 0.9 + (u < brownF ? 0.5 : 0)) * dir * 0.6;
    const d = cluster(x, y, l.size, a);
    visibleLeaf.push([i, x, y, u]);
    if (i >= shown - todayLeaves && u >= brownF) fresh.push({ d, x, y });
    else if (u < brownF) { groups.brown[l.shade].push(d); if (i % 3 === 0) spots.push(`<circle cx="${f1(x + Math.cos(a) * l.size * 0.5)}" cy="${f1(y + Math.sin(a) * l.size * 0.5)}" r="1.1"/>`); }
    else if (u < yellowF) groups.yellow[l.shade].push(d);
    else groups.green[l.shade].push(d);
  }
  for (const k of ['green', 'yellow', 'brown']) groups[k].forEach((ds, j) => ds.length && out.push(`<path d="${ds.join('')}" fill="${PAL[k][j]}"/>`));
  if (spots.length) out.push(`<g fill="#3e2723">${spots.join('')}</g>`);
  if (fresh.length) out.push(`<path d="${fresh.map((f) => f.d).join('')}" fill="${PAL.fresh}" stroke="#f4ffd0" stroke-width=".5"/>`);

  // 꽃(60%~) / 열매(100%) — 건강 40 이상일 때만
  if (pr.p >= 0.6 && h >= 40) {
    const cand = visibleLeaf.filter(([i, , , u]) => i % 9 === 0 && u >= yellowF);
    const nf = Math.ceil(cand.length * clamp((pr.p - 0.6) / 0.4 + 0.15));
    const fl = [];
    for (const [, x, y] of cand.slice(0, nf)) {
      if (pr.done) fl.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="4" fill="#e53935"/><circle cx="${f1(x - 1.3)}" cy="${f1(y - 1.3)}" r="1.2" fill="#fff" opacity=".7"/>`);
      else fl.push(`<g fill="#f8bbd0">${[0, 1, 2, 3, 4].map((k) => `<circle cx="${f1(x + Math.cos(k * 1.2566) * 2.4)}" cy="${f1(y + Math.sin(k * 1.2566) * 2.4)}" r="1.9"/>`).join('')}</g><circle cx="${f1(x)}" cy="${f1(y)}" r="1.2" fill="#fbc02d"/>`);
    }
    out.push(fl.join(''));
  }

  // 떨어진 잎
  const fl2 = [];
  for (let k = 0; k < Math.min(40, fallen.length); k++) {
    const i = fallen[k], x = 120 + (hash01(i, 11) - 0.5) * 170, y = GROUND_Y + 2 + Math.abs(x - 120) * 0.08 + hash01(i, 12) * 14;
    fl2.push(`<path d="${leafPath(x, y, 5, hash01(i, 13) * 6)}" fill="${PAL.brown[k % 3]}"/>`);
  }
  out.push(fl2.join(''));

  // 가장 최근 잎 반짝임
  const last = fresh[fresh.length - 1];
  if (last && animate) {
    out.push(`<circle cx="${f1(last.x)}" cy="${f1(last.y)}" r="5" fill="none" stroke="#fff" stroke-width="1.6"><animate attributeName="r" values="4;12;4" dur="2s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0;1" dur="2s" repeatCount="indefinite"/></circle>`);
  }
  out.push('</g></g>');
  return wrap(out);
}

function wrap(parts) {
  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="목표 나무">${parts.join('')}</svg>`;
}
