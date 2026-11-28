"""목표 나무 렌더러 (extension/lib/tree.js 와 동일 알고리즘 — 수정 시 함께 수정)."""
import math

M32 = 0xFFFFFFFF


def _imul(a, b):
    return ((a & M32) * (b & M32)) & M32


def mulberry32(a):
    s = [a & M32]

    def rnd():
        s[0] = (s[0] + 0x6D2B79F5) & M32
        t = s[0]
        t = _imul(t ^ (t >> 15), 1 | t)
        t = ((t + _imul(t ^ (t >> 7), 61 | t)) & M32) ^ t
        return ((t ^ (t >> 14)) & M32) / 4294967296

    return rnd


def seed_from(text):
    h = 2166136261
    data = str(text or "focus").encode("utf-16-le")
    for i in range(0, len(data), 2):
        h = _imul(h ^ (data[i] | data[i + 1] << 8), 16777619)
    return h


def build_tree(seed):
    rnd = mulberry32(seed)
    els = []
    queue = [dict(x=100.0, y=185.0, a=-math.pi / 2, len=42.0, d=0)]
    MAX_D = 6
    while queue:
        b = queue.pop(0)
        x2 = b["x"] + math.cos(b["a"]) * b["len"]
        y2 = b["y"] + math.sin(b["a"]) * b["len"]
        els.append(dict(t="b", x1=b["x"], y1=b["y"], x2=x2, y2=y2, w=max(0.8, 8 * 0.66 ** b["d"])))
        if b["d"] >= 3:
            n = 2 + (1 if rnd() < 0.4 else 0)
            for _ in range(n):
                f = 0.5 + rnd() * 0.5
                x = b["x"] + (x2 - b["x"]) * f + (rnd() - 0.5) * 6
                y = b["y"] + (y2 - b["y"]) * f + (rnd() - 0.5) * 6
                r = 3 + rnd() * 2.5
                rot = math.floor(rnd() * 180)
                g = math.floor(rnd() * 3)
                els.append(dict(t="l", x=x, y=y, r=r, rot=rot, g=g))
        if b["d"] < MAX_D:
            kids = 3 if (b["d"] < 3 and rnd() < 0.3) else 2
            for i in range(kids):
                spread = (0.25 + rnd() * 0.35) * (i - (kids - 1) / 2) * 2
                if spread == 0:
                    spread = (rnd() - 0.5) * 0.3
                queue.append(dict(x=x2, y=y2, a=b["a"] + spread, len=b["len"] * (0.7 + rnd() * 0.12), d=b["d"] + 1))
    leaves = [e for e in els if e["t"] == "l"]
    flowers = [dict(t="f", x=leaves[i]["x"], y=leaves[i]["y"]) for i in range(0, len(leaves), 4)]
    return els + flowers


def tree_progress(minutes, target_hours=50):
    minutes = minutes or 0
    stage = minutes // 10
    total = max(1, round(target_hours * 6))
    p = min(1.0, stage / total)
    name = "씨앗"
    if stage >= 1: name = "새싹"
    if stage >= 3: name = "묘목"
    if p >= 0.15: name = "어린 나무"
    if p >= 0.4: name = "나무"
    if p >= 0.75: name = "꽃 핀 나무"
    if p >= 1: name = "열매 맺은 나무"
    return dict(stage=stage, total=total, p=p, name=name, next_in=10 - minutes % 10)


_cache = {}


def tree_health(health=100):
    """70↑ 건강 / 40↑ 시듦 / 15↑ 병듦 / 그 아래 고사 위기 (tree.js treeHealth 와 동일)"""
    h = max(0, min(100, 100 if health is None else health))
    if h >= 70:
        return dict(h=h, key="ok", name="건강", leaf=["#4caf50", "#66bb6a", "#2e7d32"], sprout="#8bc34a", stem="#7cb342", bark="#6d4c41")
    if h >= 40:
        return dict(h=h, key="wilt", name="시듦", leaf=["#c0ca33", "#cddc39", "#9e9d24"], sprout="#c0ca33", stem="#9e9d24", bark="#6d4c41")
    if h >= 15:
        return dict(h=h, key="sick", name="병듦", leaf=["#a1887f", "#8d6e63", "#bcaaa4"], sprout="#a1887f", stem="#8d6e63", bark="#5d4037")
    return dict(h=h, key="dying", name="고사 위기", leaf=["#795548", "#6d4c41", "#8d6e63"], sprout="#795548", stem="#757575", bark="#757575")


def leaf_kept(j, health):
    keep = 100 if health >= 40 else health * 2
    return ((j * 2654435761) & M32) % 100 < keep


def draw_tree(canvas, minutes, target_hours=50, seed=1, size=300, health=100):
    """tkinter Canvas에 200x200 좌표계를 size 픽셀로 확대해 그림."""
    canvas.delete("all")
    k = size / 200
    pr = tree_progress(minutes, target_hours)
    hs = tree_health(health)
    pr["health"] = hs
    LEAF = hs["leaf"]
    stage, total, p = pr["stage"], pr["total"], pr["p"]
    canvas.create_oval(30 * k, 179 * k, 170 * k, 197 * k, fill="#d7ccc8", outline="")
    if stage >= 3 and hs["h"] < 70:
        for i in range(min(12, (100 - hs["h"]) // 6)):
            x, y = 45 + (i * 37) % 110, 184 + (i * 13) % 7
            _ellipse(canvas, x * k, y * k, 3.5 * k, 1.6 * k, (i * 47) % 180, LEAF[i % 3])
    if stage == 0:
        canvas.create_oval(94 * k, 180 * k, 106 * k, 188 * k, fill="#795548", outline="")
        return pr
    if stage < 3:
        h = 8 + stage * 6
        canvas.create_line(100 * k, 186 * k, 100 * k, (186 - h) * k, fill=hs["stem"], width=2.5 * k, capstyle="round")
        droop = 25 if hs["h"] >= 70 else 50 if hs["h"] >= 40 else 75
        _ellipse(canvas, 94 * k, (186 - h) * k, 6 * k, 3 * k, -droop, hs["sprout"])
        if hs["h"] >= 15:
            _ellipse(canvas, 106 * k, (186 - h) * k, 6 * k, 3 * k, droop, hs["sprout"])
        return pr
    if seed not in _cache:
        _cache[seed] = build_tree(seed)
    els = _cache[seed]
    n = max(1, math.ceil(((stage - 2) / max(1, total - 2)) * len(els)))
    s = 0.35 + 0.65 * p
    tx = lambda x: (100 + (x - 100) * s) * k
    ty = lambda y: (186 + (y - 186) * s) * k
    j = -1
    for e in els[: min(n, len(els))]:
        if e["t"] == "b":
            canvas.create_line(tx(e["x1"]), ty(e["y1"]), tx(e["x2"]), ty(e["y2"]), fill=hs["bark"],
                               width=max(1, e["w"] * s * k), capstyle="round")
        elif e["t"] == "l":
            j += 1
            if not leaf_kept(j, hs["h"]):
                continue
            _ellipse(canvas, tx(e["x"]), ty(e["y"]), e["r"] * s * k, e["r"] * 0.55 * s * k, e["rot"], LEAF[e["g"]])
            if hs["h"] < 40 and j % 3 == 0:
                r = 1.2 * s * k
                canvas.create_oval(tx(e["x"]) - r, ty(e["y"]) - r, tx(e["x"]) + r, ty(e["y"]) + r, fill="#3e2723", outline="")
        elif hs["h"] >= 70:
            r = (3.2 if p >= 1 else 2.6) * s * k
            canvas.create_oval(tx(e["x"]) - r, ty(e["y"]) - r, tx(e["x"]) + r, ty(e["y"]) + r,
                               fill="#e53935" if p >= 1 else "#f48fb1", outline="")
    return pr


def _ellipse(canvas, cx, cy, rx, ry, rot_deg, color):
    a = math.radians(rot_deg)
    pts = []
    for i in range(12):
        t = 2 * math.pi * i / 12
        x, y = rx * math.cos(t), ry * math.sin(t)
        pts += [cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)]
    canvas.create_polygon(pts, fill=color, outline="", smooth=True)
