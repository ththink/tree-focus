"""Focus Tree — Windows 데스크톱 앱.

- 집중 세션 중 '허용 앱' 외 프로그램이 앞에 오면 즉시 전체화면 경고
- 허용 앱 사용 시간을 1분 단위로 기록 → 목표 나무 성장 (10분 = 1단계)
- 브라우저(Chrome/Edge/Whale) 안의 판정은 크롬 확장이 담당
- 세션/설정/기록은 Supabase로 확장과 공유
"""
import ctypes
import datetime as dt
import os
import queue
import sys
import threading
import time
import tkinter as tk
from tkinter import messagebox, ttk

import psutil

from supa import Supa
from tree import draw_tree, seed_from

try:
    import win32api
    import win32con
    import win32gui
    import win32process
    IS_WIN = True
except ImportError:  # 개발용(비 Windows)
    IS_WIN = False

APP_NAME = "Focus Tree"
BROWSERS = {"chrome.exe", "msedge.exe", "whale.exe"}           # 확장이 판단
NEUTRAL = {"explorer.exe", "searchhost.exe", "searchapp.exe", "startmenuexperiencehost.exe",
           "shellexperiencehost.exe", "lockapp.exe", "applicationframehost.exe", "textinputhost.exe"}
POLL_SEC = 15
CHECK_MS = 1500
DEFAULT_SETTINGS = dict(blocked_sites=["youtube.com", "instagram.com"], allowed_sites=[],
                        allowed_apps=["notion.exe", "excel.exe", "winword.exe", "powerpnt.exe", "code.exe"],
                        questions=[], pass_minutes=[5, 10, 15], session_presets=[25, 50, 90])


def now_iso(offset_sec=0):
    return (dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=offset_sec)).isoformat()


def parse_iso(s):
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() if s else None
    except ValueError:
        return None


def foreground():
    """(hwnd, 프로세스명, 창 제목)"""
    if not IS_WIN:
        return None, "", ""
    hwnd = win32gui.GetForegroundWindow()
    if not hwnd:
        return None, "", ""
    try:
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        if pid == os.getpid():
            return hwnd, "__self__", ""
        return hwnd, psutil.Process(pid).name().lower(), win32gui.GetWindowText(hwnd)
    except Exception:
        return hwnd, "", ""


def classify(proc, allowed_apps):
    if not proc or proc == "__self__" or proc in NEUTRAL or proc in BROWSERS:
        return "neutral"
    return "work" if proc in {a.lower() for a in allowed_apps} else "distract"


# ---------------- 동기화 워커 ----------------
class Sync(threading.Thread):
    def __init__(self, supa):
        super().__init__(daemon=True)
        self.supa = supa
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.state = dict(settings=dict(DEFAULT_SETTINGS), goals=[], session=dict(active=False, goal_id=None),
                          minutes=dict(total=0, today=0), error=None)
        self.view_goal = None
        self.wake = threading.Event()

    def get(self):
        with self.lock:
            return dict(self.state)

    def put(self, fn):
        self.q.put(fn)
        self.wake.set()

    def run(self):
        last = 0
        while True:
            try:
                while not self.q.empty():
                    self.q.get_nowait()()
                if time.time() - last > POLL_SEC or self.wake.is_set():
                    self.wake.clear()
                    self.pull()
                    last = time.time()
                    with self.lock:
                        self.state["error"] = None
            except Exception as e:  # 네트워크 오류 → 다음 주기에 재시도
                with self.lock:
                    self.state["error"] = str(e)[:120]
            self.wake.wait(2)

    def pull(self):
        s = self.supa
        if not s.logged_in:
            return
        st = s.rest("settings?select=*") or []
        goals = s.rest("goals?select=*&active=eq.true&order=created_at.asc") or []
        fs = s.rest("focus_state?select=*") or []
        session = {k: fs[0].get(k) for k in ("active", "goal_id", "started_at", "ends_at", "duration_min")} if fs \
            else dict(active=False, goal_id=None)
        gid = session["goal_id"] if session["active"] else (self.view_goal or session["goal_id"])
        goal = next((g for g in goals if g["id"] == gid), goals[0] if goals else None)
        minutes = dict(total=0, today=0)
        if goal:
            start = dt.datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).astimezone()
            minutes["total"] = s.count(f"focus_minutes?goal_id=eq.{goal['id']}&select=minute")
            minutes["today"] = s.count(f"focus_minutes?goal_id=eq.{goal['id']}&minute=gte.{start.isoformat().replace('+', '%2B')}&select=minute")
        with self.lock:
            self.state.update(settings={**DEFAULT_SETTINGS, **(st[0] if st else {})}, goals=goals,
                              session=session, goal=goal, minutes=minutes)

    # --- writes ---
    def start_session(self, goal_id, duration_min):
        sess = dict(active=True, goal_id=goal_id, started_at=now_iso(), ends_at=now_iso(duration_min * 60),
                    duration_min=duration_min)
        self._push_session(sess)

    def stop_session(self):
        sess = {**self.get()["session"], "active": False}
        self._push_session(sess)

    def _push_session(self, sess):
        with self.lock:
            self.state["session"] = sess
        # 서버 트리거가 완주 +10 / 포기 -10 처리 → 직후 다시 pull 해서 건강도 반영
        self.put(lambda: self.supa.rest("focus_state", "POST", {**sess, "updated_at": now_iso()},
                                        prefer="resolution=merge-duplicates"))

    def log_minute(self, minute_iso, goal_id):
        self.put(lambda: self.supa.rest("focus_minutes", "POST",
                                        dict(minute=minute_iso, goal_id=goal_id, source="desktop"),
                                        prefer="resolution=ignore-duplicates"))

    def log_distraction(self, proc):
        self.put(lambda: self.supa.rest("distraction_events", "POST", dict(source="desktop", target=proc)))

    def allow_app(self, proc):
        apps = list(self.get()["settings"]["allowed_apps"])
        if proc not in apps:
            apps.append(proc)
        self.set_allowed_apps(apps)

    def set_allowed_apps(self, apps):
        with self.lock:
            self.state["settings"] = {**self.state["settings"], "allowed_apps": apps}
        self.put(lambda: self.supa.rest("settings", "POST", dict(allowed_apps=apps, updated_at=now_iso()),
                                        prefer="resolution=merge-duplicates"))


# ---------------- 전체화면 경고 ----------------
class Overlay:
    def __init__(self, app):
        self.app = app
        self.win = None
        self.proc = None
        self.hwnd = None

    def show(self, proc, title, hwnd):
        self.proc, self.hwnd = proc, hwnd
        if self.win:
            self.label.config(text=self._msg(proc, title))
            self.win.lift()
            return
        w = self.win = tk.Toplevel(self.app.root)
        w.overrideredirect(True)
        w.attributes("-topmost", True)
        if IS_WIN:  # 다중 모니터 전체(가상 화면) 덮기
            x, y = win32api.GetSystemMetrics(76), win32api.GetSystemMetrics(77)
            cw, ch = win32api.GetSystemMetrics(78), win32api.GetSystemMetrics(79)
        else:
            x, y, cw, ch = 0, 0, w.winfo_screenwidth(), w.winfo_screenheight()
        w.geometry(f"{cw}x{ch}+{x}+{y}")
        w.configure(bg="#0f1714")
        box = tk.Frame(w, bg="#0f1714")
        box.place(relx=0.5, rely=0.45, anchor="center")
        tk.Label(box, text="🌱 집중 세션 중입니다", fg="#f1f5f2", bg="#0f1714",
                 font=("Malgun Gothic", 28, "bold")).pack(pady=(0, 12))
        self.label = tk.Label(box, text=self._msg(proc, title), fg="#c8d3cc", bg="#0f1714",
                              font=("Malgun Gothic", 14), justify="center")
        self.label.pack(pady=(0, 24))
        row = tk.Frame(box, bg="#0f1714")
        row.pack()
        btn = dict(font=("Malgun Gothic", 12), bd=0, padx=18, pady=10, cursor="hand2")
        tk.Button(row, text="업무로 돌아가기", bg="#43a047", fg="white", command=self.back, **btn).pack(side="left", padx=6)
        tk.Button(row, text="이 앱은 업무용 (허용 목록 추가)", bg="#2b3a33", fg="#dfe7e2", command=self.allow, **btn).pack(side="left", padx=6)
        tk.Button(row, text="세션 포기 (건강 -10)", bg="#2b3a33", fg="#dfe7e2", command=self.stop, **btn).pack(side="left", padx=6)
        w.focus_force()

    def _msg(self, proc, title):
        goal = (self.app.sync.get().get("goal") or {}).get("title", "")
        t = f"\n({title[:60]})" if title else ""
        g = f"\n\n🎯 {goal}" if goal else ""
        return (f"{proc} 은(는) 업무 허용 목록에 없습니다.{t}\n지금 이 화면이 목표에 도움이 되나요?{g}"
                f"\n\n🥀 이탈 1분마다 나무 건강 -5 · 중도 포기 -10")

    def hide(self):
        if self.win:
            self.win.destroy()
            self.win = None

    def back(self):
        if IS_WIN and self.hwnd:
            try:
                win32gui.ShowWindow(self.hwnd, win32con.SW_MINIMIZE)
            except Exception:
                pass
        self.hide()

    def allow(self):
        self.app.sync.allow_app(self.proc)
        self.hide()

    def stop(self):
        if messagebox.askyesno(APP_NAME, "세션을 포기하면 나무 건강이 -10 됩니다. 포기할까요?", parent=self.win):
            self.app.stop_session()
            self.hide()


# ---------------- 메인 창 ----------------
class App:
    def __init__(self):
        self.supa = Supa()
        self.sync = Sync(self.supa)
        self.root = tk.Tk()
        self.root.title(APP_NAME)
        self.root.geometry("360x690")
        self.root.minsize(340, 650)
        self.overlay = Overlay(self)
        self.minute_key = None
        self.samples = [0, 0]  # [업무 샘플, 전체 샘플] (현재 분)
        self.last_distract_log = 0
        self._build()
        self.sync.start()
        if not self.supa.logged_in:
            self.root.after(300, self.login_dialog)
        self.root.after(CHECK_MS, self.check)
        self.root.after(500, self.refresh)

    def _build(self):
        r = self.root
        pad = dict(padx=12)
        top = ttk.Frame(r)
        top.pack(fill="x", pady=(10, 0), **pad)
        self.goal_var = tk.StringVar()
        self.goal_box = ttk.Combobox(top, textvariable=self.goal_var, state="readonly")
        self.goal_box.pack(fill="x")
        self.goal_box.bind("<<ComboboxSelected>>", self.on_goal)
        self.canvas = tk.Canvas(r, width=300, height=300, bg="#f6f8f5", highlightthickness=0)
        self.canvas.pack(pady=6)
        self.stage_lbl = ttk.Label(r, font=("Malgun Gothic", 13, "bold"))
        self.stage_lbl.pack()
        self.health_lbl = ttk.Label(r)
        self.health_lbl.pack()
        self.health_bar = ttk.Progressbar(r, maximum=100)
        self.health_bar.pack(fill="x", pady=2, **pad)
        self.stage_bar = ttk.Progressbar(r, maximum=10)
        self.stage_bar.pack(fill="x", pady=4, **pad)
        self.timer_lbl = ttk.Label(r, font=("Malgun Gothic", 22, "bold"))
        self.timer_lbl.pack()
        self.info_lbl = ttk.Label(r, justify="center")
        self.info_lbl.pack(pady=4)
        self.btn = ttk.Button(r, command=self.toggle_session)
        self.btn.pack(fill="x", ipady=8, pady=6, **pad)
        self.status_lbl = ttk.Label(r, foreground="#5f6f65", wraplength=320, justify="center")
        self.status_lbl.pack(pady=2)
        bottom = ttk.Frame(r)
        bottom.pack(side="bottom", fill="x", pady=8, **pad)
        self.autostart_var = tk.BooleanVar(value=self.autostart_enabled())
        ttk.Checkbutton(bottom, text="Windows 시작 시 실행", variable=self.autostart_var,
                        command=self.toggle_autostart).pack(side="left")
        ttk.Button(bottom, text="계정", command=self.login_dialog).pack(side="right")

    # --- 목표/세션 ---
    def on_goal(self, _=None):
        goals = self.sync.get()["goals"]
        i = self.goal_box.current()
        if 0 <= i < len(goals):
            self.sync.view_goal = goals[i]["id"]
            self.sync.wake.set()

    def toggle_session(self):
        st = self.sync.get()
        if st["session"]["active"]:
            if messagebox.askyesno(APP_NAME, "세션을 포기하면 나무 건강이 -10 됩니다. 포기할까요?"):
                self.stop_session()
            return
        goal = st.get("goal")
        if not goal:
            messagebox.showinfo(APP_NAME, "크롬 확장 설정에서 목표를 먼저 추가하세요.")
            return
        self.start_dialog(goal, st["settings"])

    def start_dialog(self, goal, settings):
        """세션 시작: 시간 선택 + 이번 세션 허용 앱 편집 (편집 내용은 저장됨)"""
        d = tk.Toplevel(self.root)
        d.title("집중 세션 시작")
        d.transient(self.root)
        d.grab_set()
        ttk.Label(d, text=f"🎯 {goal['title']}", font=("Malgun Gothic", 12, "bold")).pack(padx=12, pady=(12, 6), anchor="w")
        ttk.Label(d, text="세션 시간").pack(padx=12, anchor="w")
        presets = settings.get("session_presets") or [25, 50, 90]
        dur = tk.IntVar(value=50 if 50 in presets else presets[0])
        row = ttk.Frame(d)
        row.pack(padx=12, pady=4, fill="x")
        for m in presets:
            ttk.Radiobutton(row, text=f"{m}분", value=m, variable=dur).pack(side="left", padx=4)
        ttk.Label(d, text="이번 세션 허용 앱 (프로세스명, 한 줄에 하나)").pack(padx=12, pady=(8, 0), anchor="w")
        txt = tk.Text(d, width=40, height=8)
        txt.insert("1.0", "\n".join(settings.get("allowed_apps", [])))
        txt.pack(padx=12, pady=4)
        # 현재 실행 중인 창 목록에서 골라 넣기
        running = sorted({p for p in self.visible_processes() if p not in BROWSERS and p not in NEUTRAL})
        if running:
            pick = ttk.Combobox(d, values=running, state="readonly")
            pick.set("실행 중인 앱에서 추가…")
            pick.bind("<<ComboboxSelected>>", lambda _: txt.insert("end", "\n" + pick.get()))
            pick.pack(padx=12, fill="x")
        ttk.Label(d, text="브라우저 안 허용 사이트는 크롬 확장 팝업에서 편집", foreground="#5f6f65").pack(padx=12, pady=4, anchor="w")

        def go():
            apps = [x.strip().lower() for x in txt.get("1.0", "end").splitlines() if x.strip()]
            if apps != settings.get("allowed_apps"):
                self.sync.set_allowed_apps(apps)
            self.sync.start_session(goal["id"], dur.get())
            d.destroy()
            self.refresh(reschedule=False)

        ttk.Button(d, text="시작", command=go).pack(padx=12, pady=(4, 12), fill="x", ipady=6)

    def visible_processes(self):
        if not IS_WIN:
            return []
        names = []

        def cb(hwnd, _):
            if win32gui.IsWindowVisible(hwnd) and win32gui.GetWindowText(hwnd):
                try:
                    _, pid = win32process.GetWindowThreadProcessId(hwnd)
                    names.append(psutil.Process(pid).name().lower())
                except Exception:
                    pass
        win32gui.EnumWindows(cb, None)
        return names

    def stop_session(self):
        self.sync.stop_session()
        self.overlay.hide()
        self.refresh(reschedule=False)

    def complete_session(self, st):
        self.sync.stop_session()
        self.overlay.hide()
        self.root.deiconify()
        self.root.lift()
        self.root.attributes("-topmost", True)
        self.root.after(1000, lambda: self.root.attributes("-topmost", False))
        messagebox.showinfo(APP_NAME, f"🌳 {st['session'].get('duration_min')}분 세션 완주!\n나무 건강 +10")

    # --- 주기 작업 ---
    def check(self):
        try:
            st = self.sync.get()
            hwnd, proc, title = foreground()
            kind = classify(proc, st["settings"]["allowed_apps"])
            active = st["session"]["active"]
            ends = parse_iso(st["session"].get("ends_at"))
            if active and ends and time.time() >= ends:
                self.complete_session(st)
                active = False
            if active and kind == "distract":
                self.overlay.show(proc, title, hwnd)
                if time.time() - self.last_distract_log >= 59:  # 1분에 1회 = 건강 -5/분
                    self.last_distract_log = time.time()
                    self.sync.log_distraction(proc)
            elif self.overlay.win and kind == "work":
                self.overlay.hide()
            if not active:
                self.overlay.hide()
            # 1분 집계: 그 분의 절반 이상을 허용 앱에서 보냈으면 기록
            key = int(time.time() // 60)
            if key != self.minute_key:
                if self.minute_key and active and self.samples[1] and self.samples[0] * 2 >= self.samples[1]:
                    minute = dt.datetime.fromtimestamp(self.minute_key * 60, dt.timezone.utc).isoformat()
                    self.sync.log_minute(minute, st["session"]["goal_id"])
                self.minute_key, self.samples = key, [0, 0]
            self.samples[1] += 1
            if kind == "work":
                self.samples[0] += 1
        finally:
            self.root.after(CHECK_MS, self.check)

    def refresh(self, reschedule=True):
        st = self.sync.get()
        goals, goal = st["goals"], st.get("goal")
        self.goal_box["values"] = [f"🎯 {g['title']}" for g in goals] or ["목표 없음 — 확장 설정에서 추가"]
        if goal and goal in goals:
            self.goal_box.current(goals.index(goal))
        elif not goals:
            self.goal_box.current(0)
        self.goal_box.configure(state="disabled" if st["session"]["active"] else "readonly")
        target = (goal or {}).get("target_hours", 50)
        m = st["minutes"]
        key = (m["total"], target, (goal or {}).get("id"), (goal or {}).get("health", 100))
        if key != getattr(self, "_tree_key", None):  # 바뀔 때만 다시 그림
            self._tree_key = key
            self._pr = draw_tree(self.canvas, m["total"], target, seed_from(goal["id"] if goal else "none"), size=300,
                                 health=(goal or {}).get("health", 100))
        pr = self._pr
        hs = pr["health"]
        self.stage_lbl.config(text=f"{pr['name']}  Lv.{pr['stage']}")
        self.health_lbl.config(text=f"나무 건강: {hs['name']} {hs['h']}/100")
        self.health_bar["value"] = hs["h"]
        self.stage_bar["value"] = 10 - pr["next_in"]
        fmt = lambda x: f"{x // 60}시간 {x % 60}분" if x >= 60 else f"{x}분"
        self.info_lbl.config(text=f"다음 성장까지 {pr['next_in']}분 · 진행률 {pr['p'] * 100:.1f}% ({target}h)\n"
                                  f"오늘 {fmt(m['today'])} · 누적 {fmt(m['total'])}")
        active = st["session"]["active"]
        self.btn.config(text="세션 포기 (건강 -10)" if active else "집중 세션 시작")
        ends = parse_iso(st["session"].get("ends_at"))
        if active and ends:
            left = max(0, int(ends - time.time()))
            self.timer_lbl.config(text=f"{left // 60:02d}:{left % 60:02d}")
        else:
            self.timer_lbl.config(text="")
        msg = "● 집중 세션 진행 중 — 허용 앱 외 사용 시 경고, 1분마다 건강 -5" if active else "세션을 시작하면 이탈 감지가 켜집니다"
        if not self.supa.logged_in:
            msg = "로그인이 필요합니다 (계정 버튼)"
        if st.get("error"):
            msg += f"\n⚠ 동기화 오류: {st['error']}"
        self.status_lbl.config(text=msg)
        if reschedule:
            self.root.after(1000, self.refresh)

    # --- 로그인 ---
    def login_dialog(self):
        d = tk.Toplevel(self.root)
        d.title("계정")
        d.transient(self.root)
        d.grab_set()
        fields = {}
        rows = [("Supabase URL", "url", self.supa.cfg.get("url", "")),
                ("anon key", "key", self.supa.cfg.get("key", "")),
                ("이메일", "email", self.supa.cfg.get("email") or ""), ("비밀번호", "pw", "")]
        for i, (label, k, v) in enumerate(rows):
            ttk.Label(d, text=label).grid(row=i, column=0, sticky="w", padx=8, pady=4)
            e = ttk.Entry(d, width=40, show="*" if k == "pw" else "")
            e.insert(0, v)
            e.grid(row=i, column=1, padx=8, pady=4)
            fields[k] = e
        msg = ttk.Label(d, foreground="#c62828", wraplength=380)
        msg.grid(row=5, column=0, columnspan=2)
        if self.supa.logged_in:
            ttk.Label(d, text=f"현재: {self.supa.cfg.get('email')}").grid(row=4, column=0, columnspan=2)

        def do_login():
            self.supa.cfg["url"] = fields["url"].get().strip()
            self.supa.cfg["key"] = fields["key"].get().strip()
            try:
                self.supa.sign_in(fields["email"].get().strip(), fields["pw"].get())
                self.sync.wake.set()
                d.destroy()
            except Exception as e:
                msg.config(text=str(e))

        def do_logout():
            self.supa.sign_out()
            d.destroy()

        b = ttk.Frame(d)
        b.grid(row=6, column=0, columnspan=2, pady=8)
        ttk.Button(b, text="로그인", command=do_login).pack(side="left", padx=4)
        ttk.Button(b, text="로그아웃", command=do_logout).pack(side="left", padx=4)
        ttk.Label(d, text="회원가입은 크롬 확장 설정 페이지에서 하세요.", foreground="#5f6f65").grid(row=7, column=0, columnspan=2, pady=(0, 8))

    # --- 자동 실행 ---
    RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"

    def _exe_cmd(self):
        if getattr(sys, "frozen", False):
            return f'"{sys.executable}"'
        return f'"{sys.executable.replace("python.exe", "pythonw.exe")}" "{os.path.abspath(__file__)}"'

    def autostart_enabled(self):
        if not IS_WIN:
            return False
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.RUN_KEY) as k:
                winreg.QueryValueEx(k, APP_NAME)
                return True
        except OSError:
            return False

    def toggle_autostart(self):
        if not IS_WIN:
            return
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
            if self.autostart_var.get():
                winreg.SetValueEx(k, APP_NAME, 0, winreg.REG_SZ, self._exe_cmd())
            else:
                try:
                    winreg.DeleteValue(k, APP_NAME)
                except OSError:
                    pass

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    if IS_WIN:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:
            pass
    App().run()
