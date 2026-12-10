#!/usr/bin/env python3
"""
Direct launcher for Chaos Zero Nightmare (STOVE_CHAOSZERO) without STOVE.exe.

Flow:
  1. Reuse cached refresh_token from stove_session.json via STOVE pc/refresh
     (persisting rotated refresh_token immediately, never calling /signout).
  2. If no valid session exists (or --login is specified), open Google OAuth
     in the default system browser via STOVE's /sim/oauth/code (sign_type=sl),
     poll /sim/oauth/sl/check/{state} for the Google token exchanged on STOVE's
     backend (no client_secret or registry edits needed), and sign in via
     /sign/v2.1/pc/signin.
  3. Exchange the Launcher token for a STOVE_CHAOSZERO game-scoped token via
     /sign/v2.1/game/signin (falling back to v2.0/game/signin or Launcher token).
  4. Host the STOVE PCSDK Named Pipe IPC handshake (Packets 1000 -> 2000 -> 2001)
     with exit_when_launcher_yn="n" and launch the game directly.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import http.server
import json
import os
import secrets
import socketserver
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
import winreg
from typing import Any, Callable
from urllib.parse import parse_qs, urlencode, urlparse

import pywintypes
import win32file
import win32pipe
import win32security
from cryptography.hazmat.primitives import padding as sym_padding
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import padding as asym_padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# Constants
# PC Launcher client_id (PINE_LAUNCHER_APP_KEY in STOVE.exe / IdentityLib.dll), paired with PINE_ENCRYPT_KEY_STRING
STOVE_CLIENT_ID = "5faa0926311687ccc34a598d9640a48909a86a0e93afdf586ab088a3d01a93d3"
# Legacy Portal_Web client_id kept only so older stove_session.json files can still refresh silently
LEGACY_WEB_CLIENT_ID = "ade4eef6ece95851357ac0b0276361d3d65078938cd33ad4718365b05119f24f"
GAME_ID = "STOVE_CHAOSZERO"
PIPE_NAME = rf"\\.\pipe\15BADE76-0E87-422B-A75B-B2049FE5F5F5\{GAME_ID}"
DEFAULT_GAME_ROOT = r"C:\Games\ChaosZeroNightmare"
UCLDR_REL = os.path.join("bin", "ucldr_ChaosZeroNightmare_GL_loader_x64.exe")
GAME_EXE_ARG = r"bin\ssr-stove-shield.exe"

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SESSION_PATH = os.path.join(REPO_ROOT, "stove_session.json")

SIM_OAUTH_CODE_URL = "https://api.onstove.com/sim/oauth/code"
SIM_OAUTH_CALLBACK_URL = "https://api.onstove.com/sim/oauth/callback"
SIM_SL_CHECK_URL = "https://api.onstove.com/sim/oauth/sl/check/{state}"
SIGN_PC_SIGNIN_URL = "https://s-api.onstove.com/sign/v2.1/pc/signin"
SIGN_PC_TOKEN_URL = "https://s-api.onstove.com/sign/v2.1/pc/token"
SIGN_PC_REFRESH_URL = "https://s-api.onstove.com/sign/v2.0/pc/refresh"
GAME_CHECK_URL = f"https://s-api.onstove.com/gc/v1.4/check/{GAME_ID}"
STOVE_AUTH_CAPTCHA_URL = "https://accounts.onstove.com/auth/captcha"
OTP_SESSION_URL = "https://api.onstove.com/auth-secure/v1.0/otp/session"
OTP_SESSION_VERIFY_URL = "https://api.onstove.com/auth-secure/v1.0/otp/session/verify"
OTP_SESSION_STATUS_URL = "https://api.onstove.com/auth-secure/v1.0/otp/session/status"

# Verified against STOVE IdentityLib.dll (AES-128-ECB + PKCS7 + Uppercase Hex)
PINE_ENCRYPT_KEY_HEX = "5d41037aadbc92a755ee6b86257d5ee9"
CAPTCHA_SITE_SIGN_IN_KEY = "4lmwALnopGieNmBSYs9jKsH5meeAbtSj"

COUNTRY_TZ_MAP = {
    "HK": ("Asia/Hong_Kong", 480),
    "TW": ("Asia/Taipei", 480),
    "CN": ("Asia/Shanghai", 480),
    "SG": ("Asia/Singapore", 480),
    "JP": ("Asia/Tokyo", 540),
    "KR": ("Asia/Seoul", 540),
    "US": ("America/Los_Angeles", -480),
}


class LoginCancelledError(RuntimeError):
    """Raised when an in-progress interactive login is cancelled by the user."""


class StoveNetworkError(RuntimeError):
    """Raised when STOVE API endpoints cannot be reached due to network/TLS/accelerator issues."""

    def __init__(self, url: str, raw_error: str) -> None:
        self.url = url
        self.raw_error = raw_error
        host = urlparse(url).netloc or url
        msg = (
            f"连接 STOVE 服务器失败（{host}）：{raw_error}\n"
            "常见原因：游戏加速器仅接管了游戏/STOVE 进程，未代理本启动器的网络请求，导致连接被重置。\n"
            "解决方法：\n"
            "1. 在加速器中切换为「路由模式 / TUN / 全局加速」或同时加速「STOVE 平台」后重试；\n"
            "2. 若使用代理软件（Clash 等），请开启系统代理或 TUN 模式；\n"
            "3. 也可直接通过官方 STOVE 客户端启动游戏，已安装的加速与汉化补丁依然生效。"
        )
        super().__init__(msg)


_SESSION_FILE_LOCK = threading.Lock()


def _emit_log(msg: str, log_cb: Callable[[str], None] | None = None) -> None:
    if log_cb is not None:
        try:
            log_cb(str(msg))
        except Exception:
            pass
        return
    print(msg, flush=True)


def mask_token(tok: str) -> str:
    if not tok:
        return "<empty>"
    if len(tok) <= 12:
        return f"<{len(tok)} chars>"
    return f"{tok[:6]}~{tok[-4:]} (len={len(tok)})"


def read_sgup_registry() -> dict[str, str]:
    info: dict[str, str] = {}
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"SOFTWARE\SGUP") as key:
            for name in ("CallerDetail", "defaultLang"):
                try:
                    val, _ = winreg.QueryValueEx(key, name)
                    if val:
                        info[name] = str(val)
                except OSError:
                    pass
    except OSError:
        pass
    return info


def get_or_create_caller_detail(session: dict[str, Any]) -> str:
    reg = read_sgup_registry()
    if reg.get("CallerDetail"):
        return reg["CallerDetail"]
    if session.get("caller_detail"):
        return str(session["caller_detail"])
    seed = f"{os.environ.get('COMPUTERNAME', 'PC')}-{uuid.getnode()}-stove"
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()


def build_gds_info(country_cd: str = "HK", lang: str = "zh-cn", member: dict[str, Any] | None = None) -> dict[str, Any]:
    member = member or {}
    cc = str(member.get("country_cd") or country_cd or "HK").upper()
    default_tz, default_off = COUNTRY_TZ_MAP.get(cc, ("Asia/Hong_Kong", 480))
    tz = str(member.get("timezone") or default_tz)
    raw_off = member.get("utc_offset")
    try:
        parsed_off = int(raw_off) if raw_off not in (None, "") else 0
    except (ValueError, TypeError):
        parsed_off = 0
    # STOVE signin often returns utc_offset=0 even for Asia/* timezones; fall back to timezone default.
    utc_off = parsed_off if (parsed_off != 0 or tz in ("UTC", "Etc/UTC", "Europe/London")) else default_off
    return {
        "is_default": False,
        "nation": cc,
        "regulation": "NONE",
        "timezone": tz,
        "utc_offset": utc_off,
        "lang": lang.lower(),
    }


def _get_system_proxy_url(url: str) -> str:
    """Resolve system proxy URL (including WinINET HTTP/HTTPS/SOCKS) for target URL."""
    try:
        proxies = urllib.request.getproxies() or {}
    except Exception:
        proxies = {}
    scheme = (urlparse(url).scheme or "https").lower()
    for key in (scheme, "https", "http", "all", "socks"):
        val = str(proxies.get(key) or "").strip()
        if not val:
            continue
        low = val.lower()
        if "://" not in val:
            if key == "socks":
                val = f"socks5h://{val}"
            else:
                val = f"http://{val}"
        elif low.startswith("socks4://"):
            val = "socks5h://" + val[len("socks4://") :]
        elif low.startswith("socks://"):
            val = "socks5h://" + val[len("socks://") :]
        return val
    return ""


def _resolve_curl_exe() -> str | None:
    """Resolve Windows built-in System32 curl.exe (Schannel) first; never pick a CWD-hijacked curl.exe."""
    sys_root = os.environ.get("SystemRoot", r"C:\Windows")
    sys_curl = os.path.normpath(os.path.join(sys_root, "System32", "curl.exe"))
    if os.path.isfile(sys_curl):
        return sys_curl

    try:
        cwd_norm = os.path.normcase(os.path.abspath(os.getcwd()))
    except OSError:
        cwd_norm = ""

    for entry in os.environ.get("PATH", "").split(os.pathsep):
        raw = entry.strip().strip('"')
        if not raw or raw in (".", "./", ".\\"):
            continue
        try:
            dir_abs = os.path.abspath(raw)
            dir_norm = os.path.normcase(dir_abs)
        except OSError:
            continue
        if cwd_norm and (dir_norm == cwd_norm or dir_norm.startswith(cwd_norm + os.sep)):
            continue
        cand = os.path.join(dir_abs, "curl.exe")
        if os.path.isfile(cand):
            return cand
    return None


def _terminate_proc(proc: subprocess.Popen[bytes]) -> None:
    try:
        proc.terminate()
        try:
            proc.wait(timeout=1.0)
        except Exception:
            proc.kill()
            try:
                proc.wait(timeout=1.0)
            except Exception:
                pass
    except Exception:
        pass


def _http_json_via_curl(
    url: str,
    method: str,
    data: bytes | None,
    req_headers: dict[str, str],
    timeout: int,
    proxy_url: str = "",
    cancel_event: threading.Event | None = None,
    err_out: list[str] | None = None,
) -> tuple[int, dict[str, Any]] | None:
    """Fallback HTTP client using Windows built-in curl.exe (Schannel TLS + IPv4 + HTTP/1.1 + SOCKS5)."""
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消网络请求")

    curl_exe = _resolve_curl_exe()
    if not curl_exe or not os.path.isfile(curl_exe):
        if err_out is not None:
            err_out.append("curl.exe unavailable")
        return None

    cfg_lines: list[str] = []
    for k, v in req_headers.items():
        v_clean = str(v).replace("\\", "\\\\").replace('"', '\\"').replace("\r", "").replace("\n", "")
        cfg_lines.append(f'header = "{k}: {v_clean}"')
    if proxy_url:
        p_clean = str(proxy_url).replace("\\", "\\\\").replace('"', '\\"').replace("\r", "").replace("\n", "")
        cfg_lines.append(f'proxy = "{p_clean}"')
    else:
        cfg_lines.append('noproxy = "*"')

    cfg_path = ""
    proc: subprocess.Popen[bytes] | None = None
    try:
        fd, cfg_path = tempfile.mkstemp(prefix="czn_http_", suffix=".cfg")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("\n".join(cfg_lines) + "\n")

        conn_timeout = max(5, min(int(timeout), 12))
        cmd = [
            curl_exe,
            "-sS",
            "-L",
            "--ssl-no-revoke",
            "--http1.1",
            "--ipv4",
            "--connect-timeout",
            str(conn_timeout),
            "--max-time",
            str(max(8, int(timeout))),
            "-X",
            method,
            "-K",
            cfg_path,
        ]
        stdin_bytes: bytes | None = None
        if data is not None:
            cmd.extend(["--data-binary", "@-"])
            stdin_bytes = data
        cmd.extend(["-w", "\n__HTTP_STATUS__:%{http_code}", url])

        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消网络请求")

        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE if stdin_bytes is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

        stdout_chunks: list[bytes] = []
        stderr_chunks: list[bytes] = []

        def _drain(stream: Any, bucket: list[bytes]) -> None:
            if stream is None:
                return
            try:
                while True:
                    chunk = stream.read(8192)
                    if not chunk:
                        break
                    bucket.append(chunk)
            except Exception:
                pass
            finally:
                try:
                    stream.close()
                except Exception:
                    pass

        t_out = threading.Thread(target=_drain, args=(proc.stdout, stdout_chunks), daemon=True)
        t_err = threading.Thread(target=_drain, args=(proc.stderr, stderr_chunks), daemon=True)
        t_out.start()
        t_err.start()

        if stdin_bytes is not None and proc.stdin is not None:
            try:
                proc.stdin.write(stdin_bytes)
                proc.stdin.close()
            except OSError:
                try:
                    proc.stdin.close()
                except OSError:
                    pass

        max_wait = max(10, int(timeout)) + 5
        deadline = time.monotonic() + max_wait
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                _terminate_proc(proc)
                raise LoginCancelledError("已取消网络请求")
            if time.monotonic() >= deadline:
                _terminate_proc(proc)
                if err_out is not None:
                    err_out.append(f"curl timed out ({max_wait}s)")
                return None
            if cancel_event is not None:
                if cancel_event.wait(0.1):
                    _terminate_proc(proc)
                    raise LoginCancelledError("已取消网络请求")
            else:
                time.sleep(0.1)

        t_out.join(1.0)
        t_err.join(1.0)

        out = b"".join(stdout_chunks).decode("utf-8", errors="replace")
        err_txt = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
        marker = "\n__HTTP_STATUS__:"
        idx = out.rfind(marker)
        if proc.returncode == 0 and idx >= 0:
            body = out[:idx]
            status_str = out[idx + len(marker) :].strip()
            status = int(status_str) if status_str.isdigit() else 0
            if status > 0:
                try:
                    parsed = json.loads(body) if body.strip() else {}
                except json.JSONDecodeError:
                    parsed = {"raw": body[:300]}
                return status, parsed
        if err_out is not None:
            snippet = " ".join(err_txt.splitlines())[:200].strip() if err_txt else f"exit={proc.returncode}"
            if snippet:
                err_out.append(snippet)
        return None
    except LoginCancelledError:
        raise
    except Exception as exc:
        if err_out is not None:
            err_out.append(str(exc)[:200])
        return None
    finally:
        if proc is not None and proc.poll() is None:
            _terminate_proc(proc)
        if cfg_path:
            try:
                os.unlink(cfg_path)
            except OSError:
                pass


def http_json(
    url: str,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 20,
    retries: int = 2,
    cancel_event: threading.Event | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(payload, separators=(",", ":")).encode("utf-8") if payload is not None else None
    req_headers = dict(headers or {})
    if data is not None and "Content-Type" not in req_headers:
        req_headers["Content-Type"] = "application/json"
    if not any(k.lower() == "connection" for k in req_headers):
        req_headers["Connection"] = "close"

    sys_proxy = _get_system_proxy_url(url)
    is_http_proxy = bool(sys_proxy) and sys_proxy.lower().startswith(("http://", "https://"))
    is_socks_proxy = bool(sys_proxy) and not is_http_proxy

    curl_errors: list[str] = []
    if is_socks_proxy:
        # stdlib urllib cannot speak SOCKS: go straight to curl.exe + SOCKS5h before falling back to direct
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消网络请求")
        res = _http_json_via_curl(
            url=url,
            method=method,
            data=data,
            req_headers=req_headers,
            timeout=timeout,
            proxy_url=sys_proxy,
            cancel_event=cancel_event,
            err_out=curl_errors,
        )
        if res is not None:
            return res

    # Build urllib openers: prefer explicit HTTP/HTTPS proxy first when configured (covers HTTP_PROXY-only),
    # and deduplicate to direct-only when no HTTP/HTTPS proxy is configured.
    https_handler = urllib.request.HTTPSHandler(context=ssl.create_default_context())
    direct_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), https_handler)
    if is_http_proxy:
        proxy_opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": sys_proxy, "https": sys_proxy}),
            https_handler,
        )
        openers = [("proxy", proxy_opener), ("direct", direct_opener)]
    else:
        openers = [("direct", direct_opener)]

    last_err: Exception | None = None
    max_rounds = max(1, int(retries))
    per_try_timeout = max(6, min(int(timeout), 12))

    for round_idx in range(max_rounds):
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消网络请求")
        for _, opener in openers:
            if cancel_event is not None and cancel_event.is_set():
                raise LoginCancelledError("已取消网络请求")
            req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
            try:
                with opener.open(req, timeout=per_try_timeout) as resp:
                    raw = resp.read().decode("utf-8", errors="replace")
                    try:
                        parsed = json.loads(raw) if raw.strip() else {}
                    except json.JSONDecodeError:
                        parsed = {"raw": raw[:300]}
                    return resp.status, parsed
            except urllib.error.HTTPError as he:
                try:
                    raw = he.read().decode("utf-8", errors="replace")
                except (http.client.HTTPException, OSError):
                    raw = ""
                try:
                    parsed = json.loads(raw) if raw.strip() else {}
                except json.JSONDecodeError:
                    parsed = {"raw": raw[:300]}
                return he.code, parsed
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ssl.SSLError, OSError) as exc:
                last_err = exc
                continue
        if round_idx + 1 < max_rounds:
            # Short backoff before next urllib round (interruptible by cancel_event)
            if cancel_event is not None:
                if cancel_event.wait(0.4 * (round_idx + 1)):
                    raise LoginCancelledError("已取消网络请求")
            else:
                time.sleep(0.4 * (round_idx + 1))

    # Fallback: Windows native Schannel via curl.exe (handles IPv4 / accelerator TLS quirks)
    curl_proxies = [sys_proxy, ""] if is_http_proxy else [""]
    for p_url in curl_proxies:
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消网络请求")
        res = _http_json_via_curl(
            url=url,
            method=method,
            data=data,
            req_headers=req_headers,
            timeout=timeout,
            proxy_url=p_url,
            cancel_event=cancel_event,
            err_out=curl_errors,
        )
        if res is not None:
            return res

    err_parts: list[str] = []
    if last_err is not None:
        err_parts.append(str(last_err))
    if curl_errors:
        uniq = list(dict.fromkeys(e.strip() for e in curl_errors if e.strip()))
        if uniq:
            err_parts.append("curl: " + "; ".join(uniq[:2]))
    raise StoveNetworkError(url, " | ".join(err_parts) if err_parts else "网络连接失败")


def stove_api_headers(
    caller_detail: str,
    caller_id: str,
    gds: dict[str, Any],
    bearer_token: str | None = None,
    platform_type: str | None = None,
) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "*/*",
        "Accept-Language": "zh-CN",
        "Caller-Detail": caller_detail,
        "Caller-ID": caller_id,
        "Transaction-ID": str(uuid.uuid4()),
        "User-Agent": "STOVEAPIClient/3.0",
        "X-Lang": str(gds.get("lang", "zh-cn")),
        "X-Nation": str(gds.get("nation", "HK")),
        "X-Timezone": str(gds.get("timezone", "Asia/Hong_Kong")),
        "X-Utc-Offset": str(gds.get("utc_offset", 480)),
    }
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    if platform_type:
        headers["platform-type"] = platform_type
    return headers


def load_session(path: str, log_cb: Callable[[str], None] | None = None) -> dict[str, Any]:
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception as exc:
        _emit_log(f"[WARN] Failed reading {path}: {exc}", log_cb)
        return {}


def save_session(
    path: str,
    session: dict[str, Any],
    cancel_event: threading.Event | None = None,
) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消保存会话")
    abs_path = os.path.abspath(path)
    parent_dir = os.path.dirname(abs_path) or "."
    with _SESSION_FILE_LOCK:
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消保存会话")
        os.makedirs(parent_dir, exist_ok=True)
        tmp_path = ""
        try:
            fd, tmp_path = tempfile.mkstemp(prefix="stove_session_", suffix=".tmp", dir=parent_dir)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(session, f, ensure_ascii=False, indent=2)
                f.flush()
            if cancel_event is not None and cancel_event.is_set():
                raise LoginCancelledError("已取消保存会话")
            os.replace(tmp_path, abs_path)
            tmp_path = ""
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass


class _DoneCallbackServer:
    """Tiny localhost HTTP page shown to the browser after Google login finishes."""

    def __init__(self) -> None:
        self.hit_event = threading.Event()
        hit_evt = self.hit_event

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                hit_evt.set()
                html = (
                    "<!doctype html><html><head><meta charset='utf-8'>"
                    "<title>STOVE Google Login</title>"
                    "<style>body{font-family:system-ui,sans-serif;background:#12151c;color:#e6edf3;"
                    "display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}"
                    ".card{background:#1b2130;border:1px solid #2e384d;border-radius:12px;"
                    "padding:28px 36px;text-align:center;max-width:420px;}"
                    "h2{margin:0 0 10px;color:#58d68d;}p{margin:0;color:#b8c2d1;line-height:1.6;}</style>"
                    "</head><body><div class='card'><h2>Google 登录已完成</h2>"
                    "<p>正在获取 STOVE 会话并启动《卡厄思梦境》，你可以直接关闭此标签页。</p>"
                    "</div></body></html>"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                self.wfile.write(html)

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

        class ReusableTCPServer(socketserver.TCPServer):
            allow_reuse_address = True

        self._httpd = ReusableTCPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def done_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/done"

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        try:
            self._httpd.shutdown()
            self._httpd.server_close()
        except Exception:
            pass


def google_browser_login(
    caller_detail: str,
    gds: dict[str, Any],
    timeout_sec: int = 300,
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Perform Google OAuth via default browser + STOVE /sim/oauth/sl/check polling."""

    def _check_cancelled() -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 Google 登录")

    _check_cancelled()
    done_srv = _DoneCallbackServer()
    done_srv.start()
    try:
        sim_headers = {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Origin": "https://accounts.onstove.com",
            "Referer": "https://accounts.onstove.com/",
        }
        code_payload = {
            "client_id": STOVE_CLIENT_ID,
            "sns_type": "google",
            "callback_url": SIM_OAUTH_CALLBACK_URL,
            "redirect_url": done_srv.done_url,
            "inflow_path": "LAUNCHER",
            "sign_type": "sl",
            "forever": True,
            "game_no": 0,
        }
        status, body = http_json(
            SIM_OAUTH_CODE_URL,
            method="POST",
            payload=code_payload,
            headers=sim_headers,
            cancel_event=cancel_event,
        )
        _check_cancelled()
        if status != 200 or body.get("code") != 0:
            raise RuntimeError(f"/sim/oauth/code failed: HTTP {status}, body={body}")

        val = body.get("value") or {}
        popup_url = str(val.get("popup_url") or "")
        state = str(val.get("state") or parse_qs(urlparse(popup_url).query).get("state", [""])[0])
        if not popup_url or not state:
            raise RuntimeError(f"/sim/oauth/code missing popup_url/state: {body}")

        _emit_log("[AUTH] 正在打开系统默认浏览器进行 Google 登录...", log_cb)
        _emit_log(f"[AUTH] 如果浏览器未自动弹出，请手动打开：\n       {popup_url}", log_cb)
        webbrowser.open(popup_url, new=1, autoraise=True)

        # Poll /sim/oauth/sl/check/{state}
        deadline = time.time() + timeout_sec
        sns_access_token = ""
        check_url = SIM_SL_CHECK_URL.format(state=state)
        _emit_log("[AUTH] 等待 Google 授权完成...", log_cb)
        consecutive_net_errs = 0
        while time.time() < deadline:
            _check_cancelled()
            try:
                c_status, c_body = http_json(
                    check_url,
                    method="GET",
                    headers=sim_headers,
                    timeout=12,
                    retries=1,
                    cancel_event=cancel_event,
                )
                consecutive_net_errs = 0
            except StoveNetworkError:
                consecutive_net_errs += 1
                if consecutive_net_errs >= 5:
                    raise
                if cancel_event is not None:
                    if cancel_event.wait(1.2):
                        raise LoginCancelledError("已取消 Google 登录")
                else:
                    time.sleep(1.2)
                continue
            _check_cancelled()
            c_code = c_body.get("code")
            if c_status == 200 and c_code == 0:
                c_val = c_body.get("value") or {}
                sns_access_token = str(c_val.get("sns_access_token") or "")
                if sns_access_token:
                    _emit_log("[AUTH] 已收到 Google OAuth 授权令牌，正在换取 STOVE 会话...", log_cb)
                    break
            elif c_code == 91032:
                # 91032 = Not Signed Yet
                pass
            else:
                raise RuntimeError(f"/sim/oauth/sl/check failed: HTTP {c_status}, code={c_code}, msg={c_body.get('message')}")

            # Wake promptly on cancel or /done callback, otherwise poll every 1.2s
            wait_until = min(deadline, time.time() + 1.2)
            while time.time() < wait_until:
                _check_cancelled()
                if done_srv.hit_event.wait(0.2):
                    done_srv.hit_event.clear()
                    break

        _check_cancelled()
        if not sns_access_token:
            raise TimeoutError(f"等待 Google 登录超时 ({timeout_sec}s)")

        # Exchange Google sns_access_token for STOVE Launcher session
        signin_payload = {
            "client_id": STOVE_CLIENT_ID,
            "service_id": "Launcher",
            "provider_cd": "GP",
            "provider_data": {"token": sns_access_token},
            "inflow_path": "LAUNCHER",
            "game_no": 0,
            "gds_info": gds,
        }
        s_headers = stove_api_headers(caller_detail, "STOVE_LAUNCHER", gds)
        s_status, s_body = http_json(
            SIGN_PC_SIGNIN_URL,
            method="POST",
            payload=signin_payload,
            headers=s_headers,
            cancel_event=cancel_event,
        )
        _check_cancelled()
        if s_status != 200 or s_body.get("code") != 0:
            raise RuntimeError(
                f"STOVE pc/signin failed: HTTP {s_status}, code={s_body.get('code')}, msg={s_body.get('message')}"
            )

        s_val = s_body.get("value") or {}
        if not s_val.get("access_token") or not s_val.get("refresh_token"):
            raise RuntimeError(f"STOVE pc/signin returned unexpected keys: {list(s_val.keys())}")
        return s_val
    finally:
        done_srv.stop()


def encrypt_stove_password(plain_password: str) -> str:
    """Encrypt STOVE account password with AES-128-ECB + PKCS7 + uppercase hex (IdentityLib protocol)."""
    key = bytes.fromhex(PINE_ENCRYPT_KEY_HEX)
    padder = sym_padding.PKCS7(128).padder()
    padded = padder.update(plain_password.encode("utf-8")) + padder.finalize()
    cipher = Cipher(algorithms.AES(key), modes.ECB())
    enc = cipher.encryptor()
    return (enc.update(padded) + enc.finalize()).hex().upper()


def get_session_context(
    session_path: str,
    log_cb: Callable[[str], None] | None = None,
) -> tuple[str, dict[str, Any], str, dict[str, Any]]:
    session = load_session(session_path, log_cb=log_cb)
    caller_detail = get_or_create_caller_detail(session)
    reg = read_sgup_registry()
    lang = reg.get("defaultLang") or session.get("lang") or "zh-cn"
    cached_member = session.get("member") if isinstance(session.get("member"), dict) else {}
    gds = build_gds_info(str(cached_member.get("country_cd") or "HK"), lang=lang, member=cached_member)
    return caller_detail, session, lang, gds


def build_stove_captcha_url(caller_detail: str, lang: str = "zh-cn") -> str:
    qs = urlencode(
        {
            "callerDetail": caller_detail,
            "callerId": "STOVE_LAUNCHER",
            "siteKey": CAPTCHA_SITE_SIGN_IN_KEY,
            "lang": lang or "zh-cn",
        }
    )
    return f"{STOVE_AUTH_CAPTCHA_URL}?{qs}"


def _format_stove_signin_error(code: Any, msg: str) -> str:
    low = str(msg or "").lower()
    if code in (49700, 49701, 49702) or "captcha" in low:
        return "需要完成 STOVE 安全验证。"
    if (
        code in (43000, 49001, 49002, 49101, 49102, 49104)
        or "id or pw" in low
        or "password" in low
        or "not match" in low
    ):
        return f"STOVE 账号或密码错误 (code={code}: {msg})"
    if "block" in low or "lock" in low or "suspend" in low:
        return f"该账号当前受限或已锁定，请先在 STOVE 网页端确认状态 (code={code}: {msg})"
    return f"STOVE 登录失败 (code={code}: {msg or 'unknown error'})"


def stove_password_signin(
    session_path: str,
    user_id: str,
    password: str,
    captcha_token: str = "",
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Sign in directly with STOVE ID/Email + Password (provider_cd='SO')."""
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消 STOVE 登录")

    uid = str(user_id or "").strip()
    pwd = str(password or "")
    if not uid or not pwd:
        return {"status": "error", "code": -1, "message": "请输入 STOVE 账号与密码。"}

    caller_detail, session, lang, gds = get_session_context(session_path, log_cb=log_cb)
    signin_payload = {
        "client_id": STOVE_CLIENT_ID,
        "service_id": "Launcher",
        "provider_cd": "SO",
        "provider_data": {
            "user_id": uid,
            "password": encrypt_stove_password(pwd),
        },
        "gds_info": gds,
    }
    s_headers = stove_api_headers(caller_detail, "STOVE_LAUNCHER", gds)
    if captcha_token:
        s_headers["Captcha-Token"] = str(captcha_token).strip()

    s_status, s_body = http_json(
        SIGN_PC_SIGNIN_URL,
        method="POST",
        payload=signin_payload,
        headers=s_headers,
        cancel_event=cancel_event,
    )
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消 STOVE 登录")

    s_code = s_body.get("code")
    s_msg = str(s_body.get("message") or "")
    s_val = s_body.get("value") if isinstance(s_body.get("value"), dict) else {}

    # 1. Direct sign-in succeeded
    if s_status == 200 and s_code == 0 and s_val.get("access_token") and s_val.get("refresh_token"):
        _emit_log(
            f"[AUTH] STOVE 账密登录成功! access_token={mask_token(str(s_val.get('access_token', '')))}",
            log_cb,
        )
        session, gds = _persist_launcher_session(
            session_path,
            session,
            caller_detail,
            lang,
            s_val,
            provider_cd="SO",
            client_id=STOVE_CLIENT_ID,
            fresh_login=True,
            cancel_event=cancel_event,
            log_cb=log_cb,
        )
        _, game_val = fetch_game_session(
            caller_detail,
            str(session["access_token"]),
            gds,
            cancel_event=cancel_event,
            log_cb=log_cb,
        )
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 STOVE 登录")
        if game_val is None:
            return {"status": "error", "code": -2, "message": f"STOVE 账号已登录，但换取 {GAME_ID} 游戏令牌失败。"}
        _persist_game_session(session_path, session, game_val, cancel_event=cancel_event)
        member = session.get("member") if isinstance(session.get("member"), dict) else {}
        return {
            "status": "ok",
            "member_no": str(member.get("member_no") or ""),
            "nickname": str(member.get("nickname") or ""),
            "region": str(member.get("country_cd") or gds.get("nation") or "HK"),
        }

    # 2. Captcha required / expired
    if s_code in (49700, 49701, 49702) or "captcha" in s_msg.lower():
        return {
            "status": "captcha_required",
            "code": s_code,
            "message": s_msg or "captcha is required",
            "captcha_url": build_stove_captcha_url(caller_detail, lang),
        }

    # 3. Secondary OTP / Authenticator challenge
    auth_code = str(s_val.get("authorization_code") or (s_val.get("code") if s_val.get("is_otp") else "") or "").strip()
    if auth_code:
        verify_type = str(s_val.get("verify_type") or "OTP").strip()
        otp_session = str(s_val.get("session") or "").strip()
        verify_code = ""
        if not otp_session:
            otp_payload = {
                "authorization_code": auth_code,
                "verify_type": verify_type,
                "gds_info": gds,
            }
            o_status, o_body = http_json(
                OTP_SESSION_URL,
                method="POST",
                payload=otp_payload,
                headers=s_headers,
                cancel_event=cancel_event,
            )
            if cancel_event is not None and cancel_event.is_set():
                raise LoginCancelledError("已取消 STOVE 登录")
            o_val = o_body.get("value") if isinstance(o_body.get("value"), dict) else {}
            if o_status == 200 and o_body.get("code") == 0 and o_val.get("session"):
                otp_session = str(o_val.get("session") or "")
                verify_code = str(o_val.get("verify_code") or "")
        return {
            "status": "otp_required",
            "code": s_code,
            "message": s_msg or "需要进行二步验证 (OTP)",
            "authorization_code": auth_code,
            "verify_type": verify_type,
            "session": otp_session,
            "verify_code": verify_code,
        }

    return {
        "status": "error",
        "code": s_code,
        "message": _format_stove_signin_error(s_code, s_msg),
    }


def stove_otp_verify_and_finish(
    session_path: str,
    authorization_code: str,
    otp_session: str,
    verify_type: str = "OTP",
    otp_code: str = "",
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Verify STOVE 2FA/OTP challenge and exchange authorization_code for Launcher + Game tokens."""
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消 STOVE 二步验证")

    caller_detail, session, lang, gds = get_session_context(session_path, log_cb=log_cb)
    headers = stove_api_headers(caller_detail, "STOVE_LAUNCHER", gds)

    code_clean = str(otp_code or "").strip()
    if code_clean:
        v_payload = {
            "verify_type": verify_type or "OTP",
            "session": otp_session,
            "verify_data": {"code": code_clean},
        }
        v_status, v_body = http_json(
            OTP_SESSION_VERIFY_URL,
            method="POST",
            payload=v_payload,
            headers=headers,
            cancel_event=cancel_event,
        )
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 STOVE 二步验证")
        if v_status != 200 or v_body.get("code") != 0:
            return {
                "status": "error",
                "code": v_body.get("code"),
                "message": f"二步验证码校验失败 (code={v_body.get('code')}: {v_body.get('message')})",
            }
    elif otp_session:
        st_url = f"{OTP_SESSION_STATUS_URL}?{urlencode({'session': otp_session})}"
        st_status, st_body = http_json(st_url, method="GET", headers=headers, cancel_event=cancel_event)
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 STOVE 二步验证")
        st_val = st_body.get("value") if isinstance(st_body.get("value"), dict) else {}
        if st_status != 200 or st_body.get("code") != 0 or str(st_val.get("status") or "").lower() != "success":
            return {
                "status": "error",
                "code": st_body.get("code"),
                "message": "尚未检测到验证通过，请输入 6 位动态验证码或在 STOVE App 确认后重试。",
            }

    tok_payload = {
        "client_id": STOVE_CLIENT_ID,
        "service_id": "Launcher",
        "grant_type": "authorization_code",
        "code": authorization_code,
        "gds_info": gds,
    }
    t_status, t_body = http_json(
        SIGN_PC_TOKEN_URL,
        method="POST",
        payload=tok_payload,
        headers=headers,
        cancel_event=cancel_event,
    )
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消 STOVE 二步验证")

    t_val = t_body.get("value") if isinstance(t_body.get("value"), dict) else {}
    if t_status != 200 or t_body.get("code") != 0 or not t_val.get("access_token"):
        return {
            "status": "error",
            "code": t_body.get("code"),
            "message": f"换取 STOVE 会话令牌失败 (code={t_body.get('code')}: {t_body.get('message')})",
        }

    session, gds = _persist_launcher_session(
        session_path,
        session,
        caller_detail,
        lang,
        t_val,
        provider_cd="SO",
        client_id=STOVE_CLIENT_ID,
        fresh_login=True,
        cancel_event=cancel_event,
        log_cb=log_cb,
    )
    _, game_val = fetch_game_session(
        caller_detail,
        str(session["access_token"]),
        gds,
        cancel_event=cancel_event,
        log_cb=log_cb,
    )
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消 STOVE 二步验证")
    if game_val is None:
        return {"status": "error", "code": -2, "message": f"验证通过，但换取 {GAME_ID} 游戏令牌失败。"}
    _persist_game_session(session_path, session, game_val, cancel_event=cancel_event)
    member = session.get("member") if isinstance(session.get("member"), dict) else {}
    return {
        "status": "ok",
        "member_no": str(member.get("member_no") or ""),
        "nickname": str(member.get("nickname") or ""),
        "region": str(member.get("country_cd") or gds.get("nation") or "HK"),
    }


def refresh_launcher_session(
    caller_detail: str,
    refresh_token: str,
    gds: dict[str, Any],
    client_id: str = "",
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> tuple[bool, dict[str, Any]]:
    payload = {
        "client_id": client_id or STOVE_CLIENT_ID,
        "service_id": "Launcher",
        "refresh_token": refresh_token,
        "gds_info": gds,
    }
    headers = stove_api_headers(caller_detail, "STOVE_LAUNCHER", gds)
    status, body = http_json(
        SIGN_PC_REFRESH_URL,
        method="POST",
        payload=payload,
        headers=headers,
        cancel_event=cancel_event,
    )
    if status == 200 and body.get("code") == 0 and isinstance(body.get("value"), dict):
        return True, body["value"]
    _emit_log(
        f"[AUTH] 静默刷新失败 (HTTP {status}, code={body.get('code')}, msg={body.get('message')!r})，需要重新登录 STOVE。",
        log_cb,
    )
    return False, body


def fetch_game_session(
    caller_detail: str,
    launcher_access_token: str,
    gds: dict[str, Any],
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> tuple[int, dict[str, Any] | None]:
    """Call STOVE GameCheckerRequest (/gc/v1.4/check/STOVE_CHAOSZERO) to obtain GUID game token."""
    payload = {
        "device_info": {
            "device_id": caller_detail,
            "device_key": caller_detail,
        },
        "gds_info": gds,
        "skip_provider_check": False,
        "skip_session_check": False,
        "build_id": "",
    }
    headers = stove_api_headers(
        caller_detail,
        "STOVE_LAUNCHER",
        gds,
        bearer_token=launcher_access_token,
        platform_type="PC",
    )
    status, body = http_json(
        GAME_CHECK_URL,
        method="POST",
        payload=payload,
        headers=headers,
        cancel_event=cancel_event,
    )
    code = body.get("code")
    val = body.get("value") if isinstance(body.get("value"), dict) else {}
    _emit_log(
        f"[AUTH] gc/v1.4/check/{GAME_ID} -> HTTP {status}, code={code}, msg={body.get('message')!r}",
        log_cb,
    )
    if status == 200 and code == 0 and val.get("access_token"):
        return status, val
    return status, None


def _persist_launcher_session(
    session_path: str,
    session: dict[str, Any],
    caller_detail: str,
    lang: str,
    launcher_val: dict[str, Any],
    provider_cd: str = "",
    client_id: str = "",
    fresh_login: bool = False,
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消保存会话")

    cached_member = session.get("member") if isinstance(session.get("member"), dict) else {}
    prev_member_no = str(cached_member.get("member_no") or "").strip()
    incoming_member = launcher_val.get("member") if isinstance(launcher_val.get("member"), dict) else {}
    new_member_no = str(incoming_member.get("member_no") or "").strip()

    account_changed = bool(fresh_login) or (
        bool(new_member_no) and bool(prev_member_no) and new_member_no != prev_member_no
    )

    if account_changed:
        member = dict(incoming_member)
        if provider_cd:
            member["provider_cd"] = provider_cd
        session.pop("game_session", None)
        session.pop("game_expires_at", None)
        session.pop("game_session_member_no", None)
        session.pop("country_cd", None)
        user_obj = launcher_val.get("user") if isinstance(launcher_val.get("user"), dict) else {}
        resolved_provider = str(
            provider_cd or member.get("provider_cd") or member.get("login_provider_cd") or "GP"
        )
        new_rt = str(launcher_val.get("refresh_token") or "")
    else:
        member = dict(cached_member)
        if incoming_member:
            member.update(incoming_member)
        if provider_cd:
            member["provider_cd"] = provider_cd
        cur_member_no = str(member.get("member_no") or "").strip()
        gs_owner = str(session.get("game_session_member_no") or "").strip()
        if not cur_member_no or not gs_owner or gs_owner != cur_member_no:
            session.pop("game_session", None)
            session.pop("game_expires_at", None)
            session.pop("game_session_member_no", None)
        user_obj = (
            launcher_val.get("user")
            if isinstance(launcher_val.get("user"), dict)
            else (session.get("user") if isinstance(session.get("user"), dict) else {})
        )
        resolved_provider = str(
            provider_cd
            or member.get("provider_cd")
            or member.get("login_provider_cd")
            or session.get("provider_cd")
            or "GP"
        )
        new_rt = str(launcher_val.get("refresh_token") or session.get("refresh_token") or "")

    now = int(time.time())
    expire_in = int(launcher_val.get("expire_in") or 21600)
    expires_in = int(launcher_val.get("expires_in") or expire_in * 1000)
    new_at = str(launcher_val.get("access_token") or "")
    gds = build_gds_info(str(member.get("country_cd") or "HK"), lang=lang, member=member)

    session.update(
        {
            "caller_detail": caller_detail,
            "client_id": str(client_id or session.get("client_id") or STOVE_CLIENT_ID),
            "lang": lang,
            "provider_cd": resolved_provider,
            "access_token": new_at,
            "refresh_token": new_rt,
            "expire_in": expire_in,
            "expires_in": expires_in,
            "expires_at": now + expire_in,
            "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "member": member,
            "user": user_obj,
        }
    )
    save_session(session_path, session, cancel_event=cancel_event)
    _emit_log(
        f"[AUTH] 已持久化会话到 {session_path} (member_no={member.get('member_no')}, nickname={member.get('nickname')}, cc={member.get('country_cd')})",
        log_cb,
    )
    return session, gds


def _persist_game_session(
    session_path: str,
    session: dict[str, Any],
    game_val: dict[str, Any],
    cancel_event: threading.Event | None = None,
) -> None:
    """Persist latest STOVE_CHAOSZERO game token for resilience against transient accelerator resets."""
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消保存游戏会话")
    if not isinstance(game_val, dict) or not game_val.get("access_token"):
        return
    now = int(time.time())
    try:
        g_expire_in = int(game_val.get("expire_in") or 21599)
    except (ValueError, TypeError):
        g_expire_in = 21599
    member = session.get("member") if isinstance(session.get("member"), dict) else {}
    game_member = game_val.get("member") if isinstance(game_val.get("member"), dict) else {}
    cur_member_no = str(member.get("member_no") or game_member.get("member_no") or "").strip()
    session["game_session"] = game_val
    session["game_expires_at"] = now + max(60, g_expire_in)
    session["game_session_member_no"] = cur_member_no
    save_session(session_path, session, cancel_event=cancel_event)


def _get_usable_cached_game_session(
    session: dict[str, Any],
    now: int,
) -> dict[str, Any] | None:
    gs = session.get("game_session")
    if not isinstance(gs, dict) or not str(gs.get("access_token") or "").strip():
        return None
    member = session.get("member") if isinstance(session.get("member"), dict) else {}
    cur_member_no = str(member.get("member_no") or "").strip()
    gs_member_no = str(session.get("game_session_member_no") or "").strip()
    if not cur_member_no or not gs_member_no or gs_member_no != cur_member_no:
        return None
    try:
        g_exp = int(session.get("game_expires_at") or 0)
    except (ValueError, TypeError):
        g_exp = 0
    if g_exp - now > 60:
        return gs
    return None


def ensure_auth_session(
    session_path: str,
    force_login: bool = False,
    login_timeout: int = 300,
    cancel_event: threading.Event | None = None,
    allow_interactive_login: bool = True,
    allow_cached_game_token_on_network_error: bool = True,
    log_cb: Callable[[str], None] | None = None,
) -> tuple[str, dict[str, Any], dict[str, Any]]:
    """
    Ensure we have a valid Launcher session (persisted to session_path) and a
    fresh STOVE_CHAOSZERO GUID game token from /gc/v1.4/check/STOVE_CHAOSZERO.
    """
    if cancel_event is not None and cancel_event.is_set():
        raise LoginCancelledError("已取消登录")

    session = load_session(session_path, log_cb=log_cb)
    caller_detail = get_or_create_caller_detail(session)
    reg = read_sgup_registry()
    lang = reg.get("defaultLang") or session.get("lang") or "zh-cn"
    cached_member = session.get("member") if isinstance(session.get("member"), dict) else {}
    gds = build_gds_info(str(cached_member.get("country_cd") or "HK"), lang=lang, member=cached_member)
    now = int(time.time())

    game_val: dict[str, Any] | None = None
    net_error: StoveNetworkError | None = None

    # Fast path: if cached launcher access_token is still well within validity, try gc/check directly first.
    if (
        not force_login
        and session.get("access_token")
        and int(session.get("expires_at") or 0) - now > 1800
    ):
        _emit_log("[AUTH] 使用本地有效会话换取游戏令牌...", log_cb)
        try:
            gc_status, game_val = fetch_game_session(
                caller_detail,
                str(session["access_token"]),
                gds,
                cancel_event=cancel_event,
                log_cb=log_cb,
            )
            if game_val is not None:
                _persist_game_session(session_path, session, game_val, cancel_event=cancel_event)
            elif gc_status == 401:
                _emit_log("[AUTH] 本地 access_token 已失效，尝试静默刷新...", log_cb)
        except StoveNetworkError as exc:
            net_error = exc

    # Refresh path: use persisted refresh_token if fast path didn't yield a game token
    if game_val is None and net_error is None and not force_login and session.get("refresh_token"):
        _emit_log("[AUTH] 尝试通过 refresh_token 静默刷新 STOVE 会话...", log_cb)
        refresh_cid = str(session.get("client_id") or LEGACY_WEB_CLIENT_ID)
        try:
            ok, res = refresh_launcher_session(
                caller_detail,
                str(session["refresh_token"]),
                gds,
                client_id=refresh_cid,
                cancel_event=cancel_event,
                log_cb=log_cb,
            )
            if ok:
                _emit_log(
                    f"[AUTH] 静默刷新成功! access_token={mask_token(str(res.get('access_token', '')))}",
                    log_cb,
                )
                session, gds = _persist_launcher_session(
                    session_path,
                    session,
                    caller_detail,
                    lang,
                    res,
                    client_id=refresh_cid,
                    fresh_login=False,
                    cancel_event=cancel_event,
                    log_cb=log_cb,
                )
                _, game_val = fetch_game_session(
                    caller_detail,
                    str(session["access_token"]),
                    gds,
                    cancel_event=cancel_event,
                    log_cb=log_cb,
                )
                if game_val is not None:
                    _persist_game_session(session_path, session, game_val, cancel_event=cancel_event)
        except StoveNetworkError as exc:
            net_error = exc

    # Network fallback: if STOVE endpoint is blocked (e.g. accelerator only routes game process),
    # try reusing an unexpired cached game_session token before failing with actionable guidance.
    if game_val is None and net_error is not None:
        if allow_cached_game_token_on_network_error and not force_login:
            cached_gs = _get_usable_cached_game_session(session, now)
            if cached_gs is not None:
                _emit_log(
                    "[AUTH] 连接 STOVE 服务器受阻，检测到本地缓存游戏令牌仍在有效期内，尝试使用缓存令牌启动游戏...",
                    log_cb,
                )
                game_val = cached_gs
        if game_val is None:
            raise net_error

    # Interactive Google OAuth path (first login, --login, or refresh_token expired)
    if game_val is None:
        if not allow_interactive_login:
            raise RuntimeError("STOVE 登录凭证已过期或失效，请先重新登录 STOVE 账号后再启动游戏。")
        launcher_val = google_browser_login(
            caller_detail,
            gds,
            timeout_sec=login_timeout,
            cancel_event=cancel_event,
            log_cb=log_cb,
        )
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 Google 登录")
        _emit_log(
            f"[AUTH] Google 登录成功! access_token={mask_token(str(launcher_val.get('access_token', '')))}",
            log_cb,
        )
        session, gds = _persist_launcher_session(
            session_path,
            session,
            caller_detail,
            lang,
            launcher_val,
            provider_cd="GP",
            client_id=STOVE_CLIENT_ID,
            fresh_login=True,
            cancel_event=cancel_event,
            log_cb=log_cb,
        )
        _, game_val = fetch_game_session(
            caller_detail,
            str(session["access_token"]),
            gds,
            cancel_event=cancel_event,
            log_cb=log_cb,
        )
        if cancel_event is not None and cancel_event.is_set():
            raise LoginCancelledError("已取消 Google 登录")
        if game_val is not None:
            _persist_game_session(session_path, session, game_val, cancel_event=cancel_event)

    if game_val is None:
        raise RuntimeError(f"无法获取 {GAME_ID} 游戏专用令牌 (/gc/v1.4/check/{GAME_ID})")

    user_info = game_val.get("user") if isinstance(game_val.get("user"), dict) else {}
    _emit_log(
        f"[AUTH] 已获取 {GAME_ID} 游戏令牌: token={mask_token(str(game_val.get('access_token', '')))}, "
        f"guid={user_info.get('user_id')}",
        log_cb,
    )
    return caller_detail, session, game_val


# --- Named Pipe IPC (verified against BaseSDK.dll 3.4.0) ---

def make_packet(packet_id: int, obj: dict[str, Any]) -> bytes:
    body = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    total_len = 4 + len(body)
    return struct.pack("<HH", total_len, packet_id) + body


def read_full_packet(pipe_handle: Any) -> tuple[int, dict[str, Any]]:
    buf = bytearray()
    expected_len: int | None = None
    while True:
        _, chunk = win32file.ReadFile(pipe_handle, 65536)
        if not chunk:
            break
        buf.extend(chunk)
        if expected_len is None and len(buf) >= 4:
            expected_len, _ = struct.unpack_from("<HH", buf, 0)
        if expected_len is not None and len(buf) >= expected_len:
            break
    if len(buf) < 4:
        raise RuntimeError(f"Short IPC packet ({len(buf)} bytes)")
    total_len, packet_id = struct.unpack_from("<HH", buf, 0)
    payload_str = bytes(buf[4:total_len]).decode("utf-8", errors="replace")
    return packet_id, json.loads(payload_str)


def load_rsa_pubkey(pk_str: str):
    pk_str = pk_str.strip()
    if "BEGIN" in pk_str:
        return serialization.load_pem_public_key(pk_str.encode("ascii"))
    raw = base64.b64decode(pk_str)
    try:
        return serialization.load_der_public_key(raw)
    except Exception:
        pem = b"-----BEGIN RSA PUBLIC KEY-----\n" + base64.encodebytes(raw) + b"-----END RSA PUBLIC KEY-----\n"
        return serialization.load_pem_public_key(pem)


def aes_cbc_encrypt_hex(aes_key_str: str, plaintext_str: str) -> str:
    key = aes_key_str.encode("ascii")
    if len(key) != 32:
        raise ValueError(f"Expected 32-byte AES key, got {len(key)}")
    iv = key[:16]
    padder = sym_padding.PKCS7(128).padder()
    padded = padder.update(plaintext_str.encode("utf-8")) + padder.finalize()
    cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
    enc = cipher.encryptor()
    ct = enc.update(padded) + enc.finalize()
    return ct.hex().upper()


def build_required_info(caller_detail: str, session: dict[str, Any], tok: dict[str, Any]) -> dict[str, str]:
    member = dict(session.get("member") or {})
    if isinstance(tok.get("member"), dict):
        member.update(tok["member"])
    user = tok.get("user") if isinstance(tok.get("user"), dict) else (session.get("user") or {})

    lang = str(session.get("lang") or "zh-cn").lower()
    gds = build_gds_info(str(member.get("country_cd") or "HK"), lang=lang, member=member)

    access_token = str(tok.get("access_token") or session.get("access_token") or "")
    refresh_token = str(tok.get("refresh_token") or session.get("refresh_token") or "")
    cached_gs = session.get("game_session") if isinstance(session.get("game_session"), dict) else None
    using_cached_gs = (
        cached_gs is not None
        and (
            tok is cached_gs
            or (bool(access_token) and access_token == str(cached_gs.get("access_token") or ""))
        )
        and session.get("game_expires_at") not in (None, "")
    )
    if using_cached_gs:
        try:
            g_exp_at = int(session.get("game_expires_at") or 0)
        except (ValueError, TypeError):
            g_exp_at = 0
        if g_exp_at > 0:
            expire_in = max(60, int(g_exp_at - time.time()))
            expires_in = expire_in * 1000
        else:
            expire_in = int(tok.get("expire_in") or session.get("expire_in") or 21599)
            expires_in = int(tok.get("expires_in") or expire_in * 1000)
    else:
        expire_in = int(tok.get("expire_in") or session.get("expire_in") or 21599)
        expires_in = int(tok.get("expires_in") or expire_in * 1000)

    member_no = str(member.get("member_no") or "")
    guid = str(user.get("user_id") or member.get("guid") or member_no)
    nickname = str(member.get("nickname") or f"User{member_no}")
    country_cd = str(member.get("country_cd") or gds["nation"])
    provider_cd = str(member.get("provider_cd") or member.get("login_provider_cd") or session.get("provider_cd") or "GP")
    account_type = str(member.get("account_type") if member.get("account_type") not in (None, "") else "9")
    person_verify = "1" if str(member.get("person_verify_yn") or "N").upper() in ("Y", "1", "TRUE") else "0"
    parent_verify = "1" if str(member.get("parent_verify_yn") or "N").upper() in ("Y", "1", "TRUE") else "0"
    email_verify = "1" if str(member.get("email_verify_yn") or "Y").upper() in ("Y", "1", "TRUE") else "0"
    reg_dt = str(member.get("reg_dt") or "")
    birth_dt = str(member.get("birth_dt") or "")

    return {
        "caller_id": "STOVE_LAUNCHER",
        "device_id": caller_detail,
        "game_id": GAME_ID,
        "market_game_id": GAME_ID,
        "env": "live",
        "game_type": "ONLINE",
        "heartbeat_interval": "60",
        "playtime_interval": "60",
        "playtime_retry_interval": "10",
        "exit_when_launcher_yn": "n",
        "ref_session_id": str(uuid.uuid4()),
        "ref_source_type": "stove_launcher",
        "uuid": str(uuid.uuid4()),
        "service_protocol": "https",
        "studio_game_yn": "N",
        "dlc_list": "",
        "gds_isdefault_yn": "N",
        "gds_nation": str(gds["nation"]),
        "gds_regulation": str(gds["regulation"]),
        "gds_timezone": str(gds["timezone"]),
        "gds_utcoffset": str(gds["utc_offset"]),
        "language": lang,
        "gds_language": lang,
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expire_in": str(expire_in),
        "expires_in": str(expires_in),
        "expire_time": "0",
        "account_type": account_type,
        "guid": guid,
        "provider_cd": provider_cd,
        "country_cd": country_cd,
        "member_no": member_no,
        "member_nickname": nickname,
        "person_verify_yn": person_verify,
        "parent_verify_yn": parent_verify,
        "email_verify_yn": email_verify,
        "reg_dt": reg_dt,
        "birth_dt": birth_dt,
        "streaming_yn": "N",
    }


def run_pipe_server(
    req_info: dict[str, str],
    ready_evt: threading.Event,
    done_evt: threading.Event,
    result: dict[str, Any],
    log_cb: Callable[[str], None] | None = None,
) -> None:
    sa = win32security.SECURITY_ATTRIBUTES()
    sa.SECURITY_DESCRIPTOR = win32security.ConvertStringSecurityDescriptorToSecurityDescriptor(
        "D:(A;;GA;;;WD)", win32security.SDDL_REVISION_1
    )
    try:
        pipe = win32pipe.CreateNamedPipe(
            PIPE_NAME,
            win32pipe.PIPE_ACCESS_DUPLEX,
            win32pipe.PIPE_TYPE_BYTE | win32pipe.PIPE_READMODE_BYTE | win32pipe.PIPE_WAIT,
            win32pipe.PIPE_UNLIMITED_INSTANCES,
            65536,
            65536,
            0,
            sa,
        )
    except pywintypes.error as exc:
        result["error"] = f"创建 Named Pipe 失败 ({exc})，请确认 STOVE.exe 未运行。"
        ready_evt.set()
        done_evt.set()
        return

    _emit_log(f"[IPC] Named Pipe 已就绪: {PIPE_NAME}", log_cb)
    ready_evt.set()
    try:
        win32pipe.ConnectNamedPipe(pipe, None)
        _emit_log("[IPC] 游戏进程已连接!", log_cb)
        pid, msg = read_full_packet(pipe)
        if pid != 1000:
            raise RuntimeError(f"Expected Packet 1000, got {pid}")
        val = msg.get("value") or {}
        pk_str = str(val.get("publicKey") or "")
        client_pid = val.get("processId")
        pubkey = load_rsa_pubkey(pk_str)
        _emit_log(f"[IPC] 收到 Packet 1000 (client_pid={client_pid}, RSA={pubkey.key_size}bit)", log_cb)

        aes_key = secrets.token_hex(16)
        aes_inner = json.dumps({"aesKey": aes_key}, separators=(",", ":")).encode("utf-8")
        rsa_ct_b64 = base64.b64encode(pubkey.encrypt(aes_inner, asym_padding.PKCS1v15())).decode("ascii")
        pkt2000 = make_packet(2000, {"code": 0, "message": "Success", "value": rsa_ct_b64})
        win32file.WriteFile(pipe, pkt2000)

        time.sleep(0.05)

        req_json = json.dumps(req_info, separators=(",", ":"), ensure_ascii=False)
        aes_ct_hex = aes_cbc_encrypt_hex(aes_key, req_json)
        pkt2001 = make_packet(2001, {"code": 0, "message": "Success", "value": aes_ct_hex})
        win32file.WriteFile(pipe, pkt2001)
        _emit_log(
            f"[IPC] 已下发 Packet 2000 + 2001 (member_no={req_info['member_no']}, guid={req_info['guid']}, "
            f"cc={req_info['country_cd']}, token={mask_token(req_info['access_token'])})",
            log_cb,
        )
        result["handshake_ok"] = True
        result["client_pid"] = client_pid

        # Keep pipe alive briefly so BaseSDK finishes reading before closing cleanly
        time.sleep(3.0)
    except Exception as exc:
        result["error"] = str(exc)
        _emit_log(f"[IPC] 握手异常: {exc}", log_cb)
    finally:
        try:
            win32pipe.DisconnectNamedPipe(pipe)
        except Exception:
            pass
        try:
            win32file.CloseHandle(pipe)
        except Exception:
            pass
        done_evt.set()


def launch_game(
    game_root: str,
    req_info: dict[str, str],
    pipe_timeout: int = 30,
    wait_after: float = 0.0,
    log_cb: Callable[[str], None] | None = None,
) -> int:
    ucldr = os.path.join(game_root, UCLDR_REL)
    game_exe = os.path.join(game_root, GAME_EXE_ARG)
    if not os.path.isfile(ucldr):
        raise FileNotFoundError(f"找不到游戏启动器: {ucldr}")
    if not os.path.isfile(game_exe):
        raise FileNotFoundError(f"找不到游戏主程序: {game_exe}")

    ready_evt = threading.Event()
    done_evt = threading.Event()
    result: dict[str, Any] = {}

    srv_thread = threading.Thread(
        target=run_pipe_server,
        args=(req_info, ready_evt, done_evt, result, log_cb),
        daemon=True,
    )
    srv_thread.start()
    ready_evt.wait(5.0)
    if result.get("error"):
        raise RuntimeError(result["error"])

    _emit_log(f"[LAUNCH] 正在启动游戏: {ucldr} {GAME_EXE_ARG}", log_cb)
    # Try to detach cleanly so closing the console/wrapper never terminates the game.
    flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    breakaway = 0x01000000  # CREATE_BREAKAWAY_FROM_JOB
    try:
        proc = subprocess.Popen([ucldr, GAME_EXE_ARG], cwd=game_root, creationflags=flags | breakaway, close_fds=True)
    except OSError:
        proc = subprocess.Popen([ucldr, GAME_EXE_ARG], cwd=game_root, creationflags=flags, close_fds=True)
    _emit_log(f"[LAUNCH] ucldr 已启动 (pid={proc.pid})，等待 BaseSDK IPC 握手...", log_cb)

    if not done_evt.wait(pipe_timeout):
        raise TimeoutError(f"等待游戏连接 Named Pipe 超时 ({pipe_timeout}s)")
    if result.get("error"):
        raise RuntimeError(f"IPC 握手失败: {result['error']}")

    _emit_log(
        f"[OK] 游戏启动并完成 STOVE IPC 认证! (game_pid={result.get('client_pid')})",
        log_cb,
    )
    if wait_after > 0:
        time.sleep(wait_after)
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Direct launch Chaos Zero Nightmare without STOVE.exe")
    parser.add_argument("--login", action="store_true", help="Force fresh browser Google login")
    parser.add_argument("--auth-only", action="store_true", help="Authenticate & save session without launching game")
    parser.add_argument("--game-root", default=DEFAULT_GAME_ROOT, help=f"Game root directory (default: {DEFAULT_GAME_ROOT})")
    parser.add_argument("--session-file", default=DEFAULT_SESSION_PATH, help=f"Session cache file (default: {DEFAULT_SESSION_PATH})")
    parser.add_argument("--login-timeout", type=int, default=300, help="Browser Google login timeout in seconds")
    parser.add_argument("--pipe-timeout", type=int, default=30, help="Named Pipe handshake timeout in seconds")
    parser.add_argument("--wait-after", type=float, default=0.0, help="Seconds to wait after IPC handshake before exiting")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        caller_detail, session, tok = ensure_auth_session(
            session_path=args.session_file,
            force_login=args.login,
            login_timeout=args.login_timeout,
            allow_cached_game_token_on_network_error=not (args.login or args.auth_only),
        )
        req_info = build_required_info(caller_detail, session, tok)
        if args.auth_only:
            print(
                f"[AUTH-ONLY] 认证完成! member_no={req_info['member_no']}, guid={req_info['guid']}, "
                f"account_type={req_info['account_type']}, cc={req_info['country_cd']}, "
                f"access_token={mask_token(req_info['access_token'])}",
                flush=True,
            )
            return 0
        return launch_game(
            args.game_root,
            req_info,
            pipe_timeout=args.pipe_timeout,
            wait_after=args.wait_after,
        )
    except KeyboardInterrupt:
        print("\n[ABORT] 用户已取消。", flush=True)
        return 130
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
