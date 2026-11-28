"""Supabase REST 클라이언트 (requests 기반, 확장의 lib/supa.js 와 동일 테이블 사용)."""
import json
import os
import threading
import time

import requests

# 배포 시 값을 넣으면 사용자는 로그인만 하면 됩니다. (anon key는 공개용, 보호는 RLS)
DEFAULT_SUPABASE_URL = ""
DEFAULT_SUPABASE_ANON_KEY = ""

CONFIG_DIR = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "FocusTree")
CONFIG_PATH = os.path.join(CONFIG_DIR, "config.json")


class Supa:
    def __init__(self):
        self.lock = threading.RLock()  # 동기화 스레드와 UI(API) 스레드가 함께 씀
        self.cfg = {}
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, encoding="utf-8") as f:
                    self.cfg = json.load(f)
            except Exception:
                self.cfg = {}
        self.cfg.setdefault("url", DEFAULT_SUPABASE_URL)
        self.cfg.setdefault("key", DEFAULT_SUPABASE_ANON_KEY)

    def save(self):
        os.makedirs(CONFIG_DIR, exist_ok=True)
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(self.cfg, f, ensure_ascii=False, indent=2)

    @property
    def base(self):
        return (self.cfg.get("url") or "").rstrip("/")

    @property
    def logged_in(self):
        return bool(self.cfg.get("refresh_token"))

    # ---------- auth ----------
    def _auth(self, path, body):
        if not self.base or not self.cfg.get("key"):
            raise RuntimeError("Supabase URL/Key를 입력하세요.")
        r = requests.post(f"{self.base}/auth/v1/{path}", json=body,
                          headers={"apikey": self.cfg["key"]}, timeout=15)
        j = r.json() if r.content else {}
        if not r.ok:
            e = RuntimeError(j.get("error_description") or j.get("msg") or j.get("message") or f"인증 실패 ({r.status_code})")
            e.status = r.status_code
            raise e
        if j.get("access_token"):
            self.cfg.update(access_token=j["access_token"], refresh_token=j["refresh_token"],
                            expires_at=time.time() + j.get("expires_in", 3600),
                            email=(j.get("user") or {}).get("email"))
            self.save()
        return j

    def sign_in(self, email, password):
        with self.lock:
            self._auth("token?grant_type=password", {"email": email, "password": password})

    def sign_up(self, email, password):
        """True = 바로 로그인됨, False = 확인 메일 필요"""
        with self.lock:
            return bool(self._auth("signup", {"email": email, "password": password}).get("access_token"))

    def sign_out(self):
        for k in ("access_token", "refresh_token", "expires_at", "email"):
            self.cfg.pop(k, None)
        self.save()

    def _token(self):
        with self.lock:
            if not self.logged_in:
                return None
            if time.time() > self.cfg.get("expires_at", 0) - 60:
                try:
                    self._auth("token?grant_type=refresh_token", {"refresh_token": self.cfg["refresh_token"]})
                except RuntimeError as e:
                    if getattr(e, "status", 0) in (400, 401):  # 토큰 무효 → 로그아웃. 네트워크 오류면 유지
                        self.sign_out()
                    raise
            return self.cfg["access_token"]

    # ---------- rest ----------
    def rest(self, path, method="GET", body=None, prefer=None, headers=None):
        t = self._token()
        if not t:
            return None
        h = {"apikey": self.cfg["key"], "Authorization": f"Bearer {t}", "Content-Type": "application/json"}
        if prefer:
            h["Prefer"] = prefer
        h.update(headers or {})
        r = requests.request(method, f"{self.base}/rest/v1/{path}", headers=h,
                             data=json.dumps(body) if body is not None else None, timeout=15)
        if r.status_code == 401:
            self.cfg["expires_at"] = 0
        r.raise_for_status()
        if headers and "Range" in headers:
            return r.headers.get("content-range")
        return r.json() if r.content else []

    def count(self, path):
        cr = self.rest(path, prefer="count=exact", headers={"Range": "0-0"})
        return int(cr.split("/")[1]) if cr and "/" in cr else 0
