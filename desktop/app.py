"""Focus Tree — Windows 데스크톱 앱 (pywebview).

화면은 web/ 의 HTML이고, 나무는 크롬 확장과 같은 extension/lib/tree.js 로 그립니다 (코드 하나).
- 집중 세션 중 '허용 앱' 외 프로그램이 앞에 오면 즉시 전체화면 경고
- 허용 앱 사용 시간을 1분 단위로 기록 (그 1분의 절반 이상이 업무일 때) → 잎 1장 = 10분
- 브라우저(Chrome/Edge/Whale) 안은 크롬 확장이 판정
"""
import datetime as dt
import os
import queue
import shutil
import sys
import threading
import time

import psutil
import webview

from supa import Supa

try:
    import win32api
    import win32con
    import win32gui
    import win32process
    IS_WIN = True
except ImportError:  # 개발용(비 Windows): 감지 기능 없이 화면만 동작
    IS_WIN = False

APP_NAME = "Focus Tree"
BROWSERS = {"chrome.exe", "msedge.exe", "whale.exe"}
NEUTRAL = {"explorer.exe", "searchhost.exe", "searchapp.exe", "startmenuexperiencehost.exe",
           "shellexperiencehost.exe", "lockapp.exe", "applicationframehost.exe", "textinputhost.exe",
           "taskmgr.exe", "systemsettings.exe"}
POLL_SEC = 15
CHECK_SEC = 1.5
DEFAULT_SETTINGS = dict(blocked_sites=["youtube.com", "instagram.com"], allowed_sites=[],
                        allowed_apps=["notion.exe", "excel.exe", "winword.exe", "powerpnt.exe", "code.exe"],
                        questions=[], pass_minutes=[5, 10, 15], session_presets=[25, 50, 90])

BASE = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(BASE, "web")


def share_web_assets():
    """개발 실행 시 확장의 tree.js / ui.css 를 web/ 로 복사 (빌드 시엔 build.bat 이 복사)."""
    ext = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extension")
    for src, dst in (("lib/tree.js", "tree.js"), ("ui.css", "ui.css")):
        s, d = os.path.join(ext, src), os.path.join(WEB, dst)
        if os.path.exists(s) and (not os.path.exists(d) or os.path.getmtime(s) > os.path.getmtime(d)):
            shutil.copyfile(s, d)


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()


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


def visible_processes():
    if not IS_WIN:
        return []
    names = set()

    def cb(hwnd, _):
        if win32gui.IsWindowVisible(hwnd) and win32gui.GetWindowText(hwnd):
            try:
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                names.add(psutil.Process(pid).name().lower())
            except Exception:
                pass
    win32gui.EnumWindows(cb, None)
    return sorted(n for n in names if n not in BROWSERS and n not in NEUTRAL and n != os.path.basename(sys.executable).lower())


# ---------------- 클라우드 동기화 ----------------
class Sync(threading.Thread):
    def __init__(self, supa):
        super().__init__(daemon=True)
        self.supa = supa
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.view_goal = None
        self.state = dict(settings=dict(DEFAULT_SETTINGS), goals=[], goal=None,
                          session=dict(active=False, goal_id=None), minutes=dict(total=0, today=0), error=None)

    def get(self):
        with self.lock:
            return {**self.state, "session": dict(self.state["session"]), "settings": dict(self.state["settings"])}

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
                    self.state["error"] = str(e)[:160]
            self.wake.wait(2)

    def pull(self):
        s = self.supa
        if not s.logged_in:
            return
        st = s.rest("settings?select=*") or []
        if not st:  # 첫 로그인: 기본 설정 행 생성
            s.rest("settings", "POST", DEFAULT_SETTINGS, prefer="resolution=ignore-duplicates")
        goals = s.rest("goals?select=*&active=eq.true&order=created_at.asc") or []
        fs = s.rest("focus_state?select=*") or []
        keys = ("active", "goal_id", "started_at", "ends_at", "duration_min")
        session = {k: fs[0].get(k) for k in keys} if fs else dict(active=False, goal_id=None)
        gid = session["goal_id"] if session.get("active") else (self.view_goal or session.get("goal_id"))
        goal = next((g for g in goals if g["id"] == gid), goals[0] if goals else None)
        minutes = dict(total=0, today=0)
        if goal:
            start = dt.datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
            minutes["total"] = s.count(f"focus_minutes?goal_id=eq.{goal['id']}&select=minute")
            minutes["today"] = s.count(f"focus_minutes?goal_id=eq.{goal['id']}&minute=gte.{start.isoformat().replace('+', '%2B')}&select=minute")
        with self.lock:
            self.state.update(settings={**DEFAULT_SETTINGS, **(st[0] if st else {})}, goals=goals,
                              session=session, goal=goal, minutes=minutes)

    # --- 쓰기 (모두 백그라운드 큐) ---
    def start_session(self, goal_id, duration_min):
        sess = dict(active=True, goal_id=goal_id, duration_min=duration_min, started_at=now_iso(),
                    ends_at=(dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=duration_min)).isoformat())
        self._push_session(sess)  # 실제 시작/종료 시각은 서버가 다시 정함

    def stop_session(self):
        self._push_session({**self.get()["session"], "active": False})

    def _push_session(self, sess):
        with self.lock:
            self.state["session"] = sess
        body = {k: sess.get(k) for k in ("active", "goal_id", "duration_min", "started_at", "ends_at")}
        self.put(lambda: self.supa.rest("focus_state", "POST", {**body, "updated_at": now_iso()},
                                        prefer="resolution=merge-duplicates"))

    def log_minute(self, minute_iso, goal_id):
        self.put(lambda: self.supa.rest("focus_minutes", "POST", dict(minute=minute_iso, goal_id=goal_id, source="desktop"),
                                        prefer="resolution=ignore-duplicates"))

    def log_distraction(self, proc):
        self.put(lambda: self.supa.rest("distraction_events", "POST", dict(source="desktop", target=proc)))

    def set_allowed_apps(self, apps):
        with self.lock:
            self.state["settings"] = {**self.state["settings"], "allowed_apps": apps}
        self.put(lambda: self.supa.rest("settings", "POST", dict(allowed_apps=apps, updated_at=now_iso()),
                                        prefer="resolution=merge-duplicates"))

    def add_goal(self, title, due_date, target_hours):
        self.supa.rest("goals", "POST", dict(title=title, due_date=due_date or None, target_hours=target_hours))
        self.wake.set()


# ---------------- 감시 (이탈 경고 + 집중 기록 + 세션 종료) ----------------
class Monitor(threading.Thread):
    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.minute_key = None
        self.samples = [0, 0, None]  # [업무, 전체(중립 제외), goal_id]
        self.last_distract_log = 0
        self.offender = dict(proc="", title="", hwnd=None)

    def run(self):
        while True:
            try:
                self.step()
            except Exception as e:
                print("monitor:", e)
            time.sleep(CHECK_SEC)

    def step(self):
        sync, app = self.app.sync, self.app
        st = sync.get()
        sess = st["session"]
        active = bool(sess.get("active"))
        ends = parse_iso(sess.get("ends_at"))
        if active and ends and time.time() >= ends:
            sync.stop_session()
            app.notify(f"🌳 {sess.get('duration_min')}분 세션 완주! 나무 건강 +10")
            active = False
        hwnd, proc, title = foreground()
        kind = classify(proc, st["settings"]["allowed_apps"])
        if active and kind == "distract":
            self.offender = dict(proc=proc, title=title, hwnd=hwnd)
            app.show_overlay()
            if time.time() - self.last_distract_log >= 59:  # 1분에 1회 = 건강 -5/분
                self.last_distract_log = time.time()
                sync.log_distraction(proc)
        elif not active or kind == "work":
            app.hide_overlay()
        # 1분 집계
        key = int(time.time() // 60)
        if key != self.minute_key:
            w, a, gid = self.samples
            if self.minute_key and a and w * 2 >= a and gid:
                sync.log_minute(dt.datetime.fromtimestamp(self.minute_key * 60, dt.timezone.utc).isoformat(), gid)
            self.minute_key, self.samples = key, [0, 0, sess.get("goal_id")]
        if active and kind != "neutral":
            self.samples[1] += 1
            if kind == "work":
                self.samples[0] += 1


# ---------------- JS ↔ Python ----------------
class Api:
    def __init__(self, app):
        self._app = app

    def get_state(self):
        st = self._app.sync.get()
        s = self._app.supa
        return dict(st, logged_in=s.logged_in, email=s.cfg.get("email"), url=s.cfg.get("url", ""),
                    key=s.cfg.get("key", ""), autostart=autostart_enabled(), platform_ok=IS_WIN,
                    notice=self._app.pop_notice())

    def select_goal(self, goal_id):
        self._app.sync.view_goal = goal_id
        self._app.sync.wake.set()

    def start_session(self, goal_id, minutes, apps):
        apps = [a.strip().lower() for a in apps if a.strip()]
        if apps != self._app.sync.get()["settings"]["allowed_apps"]:
            self._app.sync.set_allowed_apps(apps)
        self._app.sync.start_session(goal_id, int(minutes))
        return True

    def give_up(self):
        self._app.sync.stop_session()
        self._app.hide_overlay()
        return True

    def running_apps(self):
        return visible_processes()

    def login(self, url, key, email, password, signup=False):
        s = self._app.supa
        s.cfg["url"], s.cfg["key"] = url.strip(), key.strip()
        try:
            if signup and not s.sign_up(email.strip(), password):
                return dict(ok=True, msg="확인 메일의 링크를 누른 뒤 로그인하세요.")
            if not signup:
                s.sign_in(email.strip(), password)
            self._app.sync.wake.set()
            return dict(ok=True)
        except Exception as e:
            return dict(ok=False, msg=str(e))

    def logout(self):
        self._app.supa.sign_out()
        return True

    def add_goal(self, title, due_date, hours):
        try:
            self._app.sync.add_goal(title.strip(), due_date, int(hours or 50))
            return dict(ok=True)
        except Exception as e:
            return dict(ok=False, msg=str(e))

    def set_autostart(self, on):
        set_autostart(bool(on))
        return autostart_enabled()

    # 경고창
    def overlay_info(self):
        o = self._app.monitor.offender
        g = self._app.sync.get().get("goal") or {}
        return dict(proc=o["proc"], title=o["title"], goal=g.get("title", ""))

    def overlay_back(self):
        hwnd = self._app.monitor.offender.get("hwnd")
        if IS_WIN and hwnd:
            try:
                win32gui.ShowWindow(hwnd, win32con.SW_MINIMIZE)
            except Exception:
                pass
        self._app.hide_overlay()

    def overlay_allow(self):
        proc = self._app.monitor.offender.get("proc")
        apps = list(self._app.sync.get()["settings"]["allowed_apps"])
        if proc and proc not in apps:
            self._app.sync.set_allowed_apps(apps + [proc])
        self._app.hide_overlay()


# ---------------- 자동 실행 ----------------
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def _exe_cmd():
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}"'
    return f'"{sys.executable.replace("python.exe", "pythonw.exe")}" "{os.path.abspath(__file__)}"'


def autostart_enabled():
    if not IS_WIN:
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
            winreg.QueryValueEx(k, APP_NAME)
            return True
    except OSError:
        return False


def set_autostart(on):
    if not IS_WIN:
        return
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
        if on:
            winreg.SetValueEx(k, APP_NAME, 0, winreg.REG_SZ, _exe_cmd())
        else:
            try:
                winreg.DeleteValue(k, APP_NAME)
            except OSError:
                pass


# ---------------- 앱 ----------------
class App:
    def __init__(self):
        self.supa = Supa()
        self.sync = Sync(self.supa)
        self.monitor = Monitor(self)
        self.api = Api(self)
        self._notice = None
        self._overlay_on = False
        self.main = webview.create_window(APP_NAME, url=os.path.join(WEB, "index.html"), js_api=self.api,
                                          width=400, height=780, min_size=(360, 640))
        self.overlay = webview.create_window("집중 경고", url=os.path.join(WEB, "overlay.html"), js_api=self.api,
                                             fullscreen=True, on_top=True, frameless=True, hidden=True)
        self.main.events.closing += self.on_closing

    def on_closing(self):
        # 세션 중에는 창을 닫아도 꺼지지 않고 최소화 (감시 유지)
        if self.sync.get()["session"].get("active"):
            self.main.minimize()
            return False
        try:
            self.overlay.destroy()  # 숨은 경고창까지 닫아야 프로그램이 종료됨
        except Exception:
            pass
        return True

    def show_overlay(self):
        if not self._overlay_on:
            self._overlay_on = True
            self.overlay.show()
            self.overlay.evaluate_js("window.refresh && refresh()")

    def hide_overlay(self):
        if self._overlay_on:
            self._overlay_on = False
            self.overlay.hide()

    def notify(self, text):
        self._notice = text
        try:
            self.main.restore()
            self.main.show()
        except Exception:
            pass

    def pop_notice(self):
        n, self._notice = self._notice, None
        return n

    def run(self):
        self.sync.start()
        self.monitor.start()
        webview.start(http_server=True, private_mode=False)


if __name__ == "__main__":
    share_web_assets()
    App().run()
