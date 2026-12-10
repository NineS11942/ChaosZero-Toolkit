#!/usr/bin/env python3
"""
ChaosZero Toolkit v3.2.2: 卡俄斯：零号梦魇 一体化桌面启动器 (Open-Source Edition)
基于 pywebview (Edge WebView2) 构建，业务逻辑复用 toolkit_ui/backend.py。
"""

from __future__ import annotations

import ctypes
import io
import json
import re
import sys
import threading
import time
import urllib.request
import webbrowser
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

if sys.stdout is None:
    sys.stdout = io.StringIO()
if sys.stderr is None:
    sys.stderr = io.StringIO()

import backend  # noqa: E402

WINDOW_TITLE = "ChaosZero Toolkit"
APP_VERSION = "3.2.2"
GITHUB_REPO = "NineS11942/ChaosZero-Toolkit"
GITHUB_REPO_URL = f"https://github.com/{GITHUB_REPO}"
GITHUB_LATEST_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
WINDOW_WIDTH = 1080
WINDOW_HEIGHT = 800
WINDOW_MIN_SIZE = (860, 680)
CANVAS_BG_HEX = "#0D1014"


def _parse_version_tuple(raw: str) -> tuple[int, ...]:
    m = re.search(r"(\d+(?:\.\d+)+)", str(raw or ""))
    if not m:
        return ()
    parts = [int(x) for x in m.group(1).split(".")]
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def get_web_dir() -> Path:
    candidates = [
        backend.BUNDLE_ROOT / "toolkit_web",
        Path(__file__).resolve().parent / "web",
    ]
    for c in candidates:
        if (c / "index.html").is_file():
            return c
    raise FileNotFoundError("未找到前端界面目录 toolkit_ui/web/index.html")


def get_icon_path() -> Path | None:
    candidates = [
        backend.BUNDLE_ROOT / "bundled_assets" / "toolkit.ico",
        Path(__file__).resolve().parent / "assets" / "toolkit.ico",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return None


def _configure_frameless_win32(window: Any) -> None:
    """Enable taskbar minimize/restore + subtle Win11 rounded corners on frameless WinForms window."""
    try:
        native = getattr(window, "native", None)
        if native is None:
            return
        hwnd = int(native.Handle.ToInt32())
        if hwnd <= 0:
            return
        user32 = ctypes.windll.user32
        GWL_STYLE = -16
        WS_MINIMIZEBOX = 0x00020000
        WS_MAXIMIZEBOX = 0x00010000
        style = user32.GetWindowLongW(hwnd, GWL_STYLE)
        user32.SetWindowLongW(hwnd, GWL_STYLE, style | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)
        # Win11 rounded corners + dark border (harmless no-op on Win10)
        dwmapi = ctypes.windll.dwmapi
        corner = ctypes.c_int(2)  # DWMWCP_ROUND
        dwmapi.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(corner), ctypes.sizeof(corner))
        border_color = ctypes.c_int(0x0043342A)  # #2A3443
        dwmapi.DwmSetWindowAttribute(hwnd, 34, ctypes.byref(border_color), ctypes.sizeof(border_color))
    except Exception:
        pass


def _serialize_status(st: backend.GameStatus) -> dict[str, Any]:
    return {
        "bin_dir": str(st.bin_dir),
        "exe_exists": bool(st.exe_exists),
        "exe_patched": bool(st.exe_patched),
        "orig_backup_exists": bool(st.orig_backup_exists),
        "speedmod_js_exists": bool(st.speedmod_js_exists),
        "running_pids": [[int(pid), str(name)] for pid, name in (st.running_pids or [])],
        "ssra_exists": bool(st.ssra_exists),
        "zht_chunks_count": int(st.zht_chunks_count),
        "build_version": str(st.build_version or ""),
        "session_valid": bool(st.session_valid),
        "session_region": str(st.session_region or ""),
        "preset": dict(st.preset or {}),
    }


@dataclass
class _LoginAttempt:
    """Encapsulated state for a single interactive STOVE/Google login attempt."""

    seq: int
    busy_tok: int
    cancel_evt: threading.Event = field(default_factory=threading.Event)
    captcha_child: Any = None
    captcha_done_evt: threading.Event | None = None
    cancelled: bool = False


class ToolkitAPI:
    """Python JS-API exposed to the WebView frontend via pywebview."""

    def __init__(self) -> None:
        self._window: Any = None
        self._settings: dict[str, Any] = backend.load_ui_settings()
        self._current_bin: str = str(self._settings.get("game_bin", "") or "")
        self._busy_lock = threading.Lock()
        self._is_busy: bool = False
        self._busy_token: int = 0
        self._login_lock = threading.Lock()
        self._login_seq: int = 0
        self._active_login: _LoginAttempt | None = None
        self._update_check_started: bool = False
        self._is_maximized: bool = False
        self._normal_bounds: tuple[int, int, int, int] | None = None

    def attach_window(self, window: Any) -> None:
        self._window = window

    def _get_hwnd(self) -> int:
        win = self._window
        if win is None:
            return 0
        native = getattr(win, "native", None)
        if native is None:
            return 0
        try:
            return int(native.Handle.ToInt32())
        except Exception:
            return 0

    def win_drag(self) -> None:
        """Start native Win32 caption drag (supports Windows Aero Snap)."""
        hwnd = self._get_hwnd()
        if hwnd <= 0:
            return
        try:
            if self._is_maximized:
                self.win_toggle_maximize()
            user32 = ctypes.windll.user32
            user32.ReleaseCapture()
            user32.PostMessageW(hwnd, 0x00A1, 2, 0)  # WM_NCLBUTTONDOWN, HTCAPTION
        except Exception:
            pass

    def win_resize(self, edge: str = "se") -> None:
        """Start native Win32 border resize for frameless window."""
        hwnd = self._get_hwnd()
        if hwnd <= 0 or self._is_maximized:
            return
        ht_map = {"e": 11, "s": 15, "se": 17, "w": 10, "sw": 16}
        ht = ht_map.get(str(edge).lower(), 17)
        try:
            user32 = ctypes.windll.user32
            user32.ReleaseCapture()
            user32.PostMessageW(hwnd, 0x00A1, ht, 0)
        except Exception:
            pass

    def win_minimize(self) -> None:
        if self._window is not None:
            try:
                self._window.minimize()
            except Exception:
                hwnd = self._get_hwnd()
                if hwnd > 0:
                    ctypes.windll.user32.ShowWindow(hwnd, 6)  # SW_MINIMIZE

    def win_toggle_maximize(self) -> dict[str, Any]:
        """Maximize cleanly to desktop WorkingArea (never covers Windows taskbar) or restore."""
        win = self._window
        if win is None:
            return {"maximized": False}
        native = getattr(win, "native", None)
        try:
            if native is not None:
                import System.Drawing as Drawing
                import System.Windows.Forms as WinForms

                def _do_toggle() -> None:
                    if not self._is_maximized:
                        b = native.Bounds
                        self._normal_bounds = (b.X, b.Y, b.Width, b.Height)
                        wa = WinForms.Screen.FromHandle(native.Handle).WorkingArea
                        native.Bounds = Drawing.Rectangle(wa.X, wa.Y, wa.Width, wa.Height)
                        self._is_maximized = True
                    else:
                        if self._normal_bounds:
                            x, y, w, h = self._normal_bounds
                            native.Bounds = Drawing.Rectangle(x, y, w, h)
                        self._is_maximized = False

                if native.InvokeRequired:
                    import System
                    native.Invoke(System.Action(_do_toggle))
                else:
                    _do_toggle()
        except Exception:
            self._is_maximized = not self._is_maximized
        return {"maximized": self._is_maximized}

    def on_window_closing(self) -> bool:
        """Called by pywebview window.events.closing."""
        self.cancel_login()
        return True

    def win_close(self) -> None:
        self.cancel_login()
        if self._window is not None:
            threading.Thread(target=self._window.destroy, daemon=True).start()

    def _emit(self, event_type: str, payload: dict[str, Any]) -> None:
        win = self._window
        if win is None:
            return
        try:
            js = (
                "window.__onBackendEvent && window.__onBackendEvent("
                f"{json.dumps(event_type, ensure_ascii=False)}, "
                f"{json.dumps(payload, ensure_ascii=False)}"
                ");"
            )
            win.evaluate_js(js)
        except Exception:
            pass

    def _log(self, msg: str, level: str = "info") -> dict[str, str]:
        entry = {"ts": time.strftime("%H:%M:%S"), "level": level, "msg": str(msg)}
        self._emit("log", entry)
        return entry

    def _raw_log(self, text: str) -> None:
        self._emit("raw_log", {"text": str(text)})

    def _progress(self, value: float, text: str = "") -> None:
        self._emit("progress", {"value": float(value), "text": str(text)})

    def _modal(self, title: str, body: str, tone: str = "info") -> None:
        self._emit("modal", {"title": title, "body": body, "tone": tone})

    def _toast(self, msg: str, tone: str = "ok") -> None:
        self._emit("toast", {"msg": msg, "tone": tone})

    def _acquire_busy(self) -> int:
        with self._busy_lock:
            if self._is_busy:
                return 0
            self._is_busy = True
            self._busy_token += 1
            tok = self._busy_token
        self._emit("busy", {"busy": True})
        return tok

    def _release_busy(self, tok: int | None = None) -> None:
        should_emit = False
        with self._busy_lock:
            if not self._is_busy:
                return
            if tok is not None and tok != self._busy_token:
                return
            self._is_busy = False
            should_emit = True
        if should_emit:
            self._emit("busy", {"busy": False})

    def _make_raw_log_cb(self):
        def _cb(text: str) -> None:
            msg = str(text)
            if not msg.endswith("\n"):
                msg += "\n"
            self._raw_log(msg)

        return _cb

    def _begin_login_attempt(self, busy_tok: int) -> _LoginAttempt:
        with self._login_lock:
            self._login_seq += 1
            attempt = _LoginAttempt(seq=self._login_seq, busy_tok=busy_tok)
            self._active_login = attempt
            return attempt

    def _end_login_attempt(self, attempt: _LoginAttempt) -> None:
        with self._login_lock:
            if self._active_login is attempt:
                self._active_login = None

    def _is_attempt_stale(self, attempt: _LoginAttempt) -> bool:
        with self._login_lock:
            return attempt.cancelled or attempt.cancel_evt.is_set() or (self._active_login is not attempt)

    def _make_attempt_log_cb(self, attempt: _LoginAttempt):
        def _cb(text: str) -> None:
            if self._is_attempt_stale(attempt):
                return
            msg = str(text)
            if not msg.endswith("\n"):
                msg += "\n"
            self._raw_log(msg)

        return _cb

    def _resolve_login_bin_dir(self, raw_path: str) -> tuple[Path, bool]:
        raw = str(raw_path or "").strip() or str(self._current_bin or "").strip()
        if raw:
            return backend.resolve_game_bin_dir(raw), True
        return backend.EXE_DIR, False

    def _emit_post_login_status(self, bin_dir: Path, has_path: bool) -> str:
        if (bin_dir / backend.GAME_EXE_NAME).is_file():
            status_dict, summary = self._inspect_and_record(bin_dir)
            self._log(summary, "info")
            self._emit("status", {"status": status_dict, "applyPreset": False})
            return str(status_dict.get("session_region") or "")
        ok_auth, region = backend.has_valid_stove_session()
        st = backend.inspect_game_dir(bin_dir)
        st.session_valid = bool(ok_auth)
        st.session_region = str(region or "")
        status_dict = _serialize_status(st)
        if not has_path:
            status_dict["bin_dir"] = ""
        self._emit("status", {"status": status_dict, "applyPreset": False})
        return str(region or "")

    def cancel_login(self) -> dict[str, Any]:
        """Cancel any active STOVE/Google login attempt and immediately unblock the UI."""
        with self._login_lock:
            attempt = self._active_login
            self._login_seq += 1
            self._active_login = None
            if attempt is not None:
                attempt.cancelled = True
                busy_tok = attempt.busy_tok
                cancel_evt = attempt.cancel_evt
                cap_evt = attempt.captcha_done_evt
                cap_child = attempt.captcha_child
                attempt.captcha_done_evt = None
                attempt.captcha_child = None
            else:
                busy_tok = 0
                cancel_evt = None
                cap_evt = None
                cap_child = None

        if cancel_evt is not None:
            cancel_evt.set()
        if cap_evt is not None:
            cap_evt.set()
        if cap_child is not None:
            def _destroy_cap() -> None:
                try:
                    cap_child.destroy()
                except Exception:
                    pass

            threading.Thread(target=_destroy_cap, daemon=True).start()

        was_active = attempt is not None
        if was_active:
            self._release_busy(busy_tok)
            self._progress(0.0, "登录已取消")
            self._log("已取消当前 STOVE 登录。", "warn")
        return {"ok": True, "cancelled": was_active}

    def restart_as_admin(self) -> dict[str, Any]:
        """Prompt UAC and relaunch the toolkit as Administrator."""
        if backend.is_running_as_admin():
            return {"ok": True, "already_admin": True}
        with self._busy_lock:
            if self._is_busy:
                return {"ok": False, "error": "当前有任务正在执行，请完成后再提权重启。"}
        ok, err = backend.relaunch_as_admin()
        if not ok:
            self._log(err, "warn")
            return {"ok": False, "error": err}
        self.cancel_login()
        self._log("已发起管理员权限重启，当前窗口即将关闭...", "step")
        if self._window is not None:
            def _close_later() -> None:
                time.sleep(0.18)
                try:
                    self._window.destroy()
                except Exception:
                    pass

            threading.Thread(target=_close_later, daemon=True).start()
        return {"ok": True}

    def _inspect_and_record(self, bin_dir: Path) -> tuple[dict[str, Any], str]:
        st = backend.inspect_game_dir(bin_dir)
        self._current_bin = str(bin_dir)
        self._settings = {**self._settings, "game_bin": str(bin_dir)}
        backend.save_ui_settings(self._settings)

        summary = (
            f"状态刷新完成: EXE={'已注入' if st.exe_patched else '原版'}, "
            f"繁中分卷={st.zht_chunks_count}, 运行进程={len(st.running_pids or [])}"
        )
        return _serialize_status(st), summary

    def _persist_preset_settings(self, preset: dict[str, Any]) -> dict[str, Any]:
        merged = {
            **self._settings,
            **preset,
            "speed": round(float(preset.get("speed", 2.0)) * 2) / 2,
            "game_bin": str(preset.get("game_bin", self._current_bin) or "").strip(),
        }
        self._settings = merged
        self._current_bin = merged["game_bin"]
        backend.save_ui_settings(merged)
        return merged

    def _require_valid_bin(self, raw_path: str) -> Path | None:
        raw = str(raw_path or "").strip()
        if not raw:
            self._modal("缺少游戏目录", "请先选择或自动扫描 ChaosZeroNightmare 游戏目录。", "warn")
            return None
        bin_dir = backend.resolve_game_bin_dir(raw)
        if not (bin_dir / backend.GAME_EXE_NAME).is_file():
            self._modal(
                "路径错误",
                f"在以下目录未找到 {backend.GAME_EXE_NAME}：\n{bin_dir}",
                "error",
            )
            return None
        return bin_dir

    def open_external_url(self, url: str = "") -> dict[str, Any]:
        target = str(url or GITHUB_REPO_URL).strip()
        if not target.startswith(("https://", "http://")):
            target = GITHUB_REPO_URL
        try:
            webbrowser.open(target)
            return {"ok": True}
        except Exception as exc:
            self._log(f"无法打开浏览器链接: {exc}", "warn")
            return {"ok": False}

    def _start_update_check_once(self) -> None:
        if self._update_check_started or self._window is None:
            return
        self._update_check_started = True

        def _worker() -> None:
            try:
                time.sleep(0.8)
                req = urllib.request.Request(
                    GITHUB_LATEST_API,
                    headers={
                        "Accept": "application/vnd.github+json",
                        "User-Agent": f"ChaosZero-Toolkit/{APP_VERSION}",
                    },
                )
                with urllib.request.urlopen(req, timeout=4.5) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                tag = str(data.get("tag_name") or "").strip()
                html_url = str(data.get("html_url") or f"{GITHUB_REPO_URL}/releases/latest").strip()
                remote_ver = _parse_version_tuple(tag)
                local_ver = _parse_version_tuple(APP_VERSION)
                if remote_ver and local_ver and remote_ver > local_ver:
                    self._emit(
                        "update_available",
                        {
                            "version": tag if tag.lower().startswith("v") else f"v{tag}",
                            "url": html_url,
                        },
                    )
            except Exception:
                pass

        threading.Thread(target=_worker, daemon=True).start()

    def init_app(self) -> dict[str, Any]:
        logs: list[dict[str, str]] = [
            {
                "ts": time.strftime("%H:%M:%S"),
                "level": "info",
                "msg": f"ChaosZero Toolkit v{APP_VERSION} 完全免费开源 (github.com/{GITHUB_REPO})，若为付费购买请立即申请退款。",
            }
        ]
        status_dict: dict[str, Any] | None = None

        saved = str(self._settings.get("game_bin", "") or "").strip()
        resolved: Path | None = None
        if saved and Path(saved).is_dir():
            resolved = backend.resolve_game_bin_dir(saved)
        else:
            found = backend.auto_scan_game_bin()
            if found:
                resolved = found
                logs.append(
                    {
                        "ts": time.strftime("%H:%M:%S"),
                        "level": "ok",
                        "msg": f"已自动识别游戏目录: {found}",
                    }
                )

        if resolved is not None:
            status_dict, summary = self._inspect_and_record(resolved)
            logs.append({"ts": time.strftime("%H:%M:%S"), "level": "info", "msg": summary})
        else:
            logs.append(
                {
                    "ts": time.strftime("%H:%M:%S"),
                    "level": "info",
                    "msg": "欢迎使用！请点击「自动扫描」或「浏览目录」指定游戏位置。",
                }
            )

        is_admin = backend.is_running_as_admin()
        if not is_admin:
            logs.append(
                {
                    "ts": time.strftime("%H:%M:%S"),
                    "level": "warn",
                    "msg": "当前未以管理员身份运行，修改游戏目录或免 STOVE 启动可能因权限不足失败，建议点击顶栏提权重启。",
                }
            )

        self._start_update_check_once()

        return {
            "settings": self._settings,
            "status": status_dict,
            "logs": logs,
            "is_admin": is_admin,
        }

    def refresh_status(self, raw_path: str) -> dict[str, Any]:
        raw = str(raw_path or "").strip()
        if not raw:
            self._log("请先选择或自动扫描游戏目录。", "warn")
            return {"ok": False}
        resolved = backend.resolve_game_bin_dir(raw)
        status_dict, summary = self._inspect_and_record(resolved)
        self._log(summary, "info")
        return {"ok": True, "status": status_dict}

    def browse_game_dir(self, current_path: str = "") -> dict[str, Any]:
        if self._window is None:
            return {"ok": False}
        import webview

        init_dir = str(current_path or "").strip()
        if not init_dir or not Path(init_dir).is_dir():
            init_dir = str(backend.EXE_DIR)
        picked = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=init_dir)
        if not picked:
            return {"ok": False}
        chosen = picked[0] if isinstance(picked, (list, tuple)) else str(picked)
        if not chosen:
            return {"ok": False}
        resolved = backend.resolve_game_bin_dir(chosen)
        status_dict, summary = self._inspect_and_record(resolved)
        self._log(f"已切换目录: {resolved}", "ok")
        self._log(summary, "info")
        return {"ok": True, "status": status_dict}

    def auto_find_game_dir(self) -> dict[str, Any]:
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False}
        self._progress(0.15, "正在检索 ChaosZeroNightmare 安装目录...")
        self._log("正在全盘快速检索 ChaosZeroNightmare 目录...", "step")

        def _worker() -> None:
            try:
                found = backend.auto_scan_game_bin(log_cb=lambda m: self._log(m, "info"))
                if found:
                    self._log(f"自动定位成功: {found}", "ok")
                    status_dict, summary = self._inspect_and_record(found)
                    self._log(summary, "info")
                    self._emit("status", {"status": status_dict, "applyPreset": True})
                    self._progress(1.0, "目录定位完成")
                    self._toast("已自动定位游戏目录", "ok")
                else:
                    self._log("未找到 ChaosZeroNightmare，请点击「浏览目录」手动指定。", "warn")
                    self._progress(0.0, "未找到游戏目录")
                    self._toast("未自动发现游戏目录，请手动浏览", "warn")
            except Exception as exc:
                self._log(f"自动扫描异常: {exc}", "error")
                self._progress(0.0, "扫描失败")
            finally:
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def install_patch(self, preset: dict[str, Any]) -> dict[str, Any]:
        saved = self._persist_preset_settings(preset)
        bin_dir = self._require_valid_bin(saved.get("game_bin", ""))
        if not bin_dir:
            return {"ok": False}
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False}

        self._progress(0.02, "准备安装补丁与繁转简模块...")
        self._log("开始安装/更新补丁与 OpenCC 自动繁转简模块...", "step")

        def _worker() -> None:
            try:
                backend.install_or_update_pc_mod(
                    bin_dir=bin_dir,
                    preset=saved,
                    log_cb=lambda m: self._log(m, "ok"),
                    progress_cb=self._progress,
                )
                self._log("补丁与 OpenCC 自动繁转简部署成功！直接启动游戏即可生效。", "ok")
                status_dict, summary = self._inspect_and_record(bin_dir)
                self._log(summary, "info")
                self._emit("status", {"status": status_dict, "applyPreset": False})
                self._modal(
                    "补丁部署完成",
                    "加速、跳动画与 OpenCC 自动繁转简模块已成功部署。\n\n"
                    "· 游戏语言保持「繁体中文」即自动渲染为简体中文，后续热更免维护。\n"
                    "· 局内快捷键：F7 繁简 / F8 丝滑出牌 / F9 倍速 / F10 重置 1x / F11 跳动画 / F12 悬浮球。",
                    "ok",
                )
            except Exception as exc:
                self._log(f"安装失败: {exc}", "error")
                self._progress(0.0, "操作中止")
                self._modal("安装失败", str(exc), "error")
            finally:
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def restore_vanilla(self, raw_path: str) -> dict[str, Any]:
        bin_dir = self._require_valid_bin(raw_path)
        if not bin_dir:
            return {"ok": False}
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False}

        self._progress(0.1, "开始还原官方原版...")
        self._log("开始执行官方纯净原版还原...", "step")

        def _worker() -> None:
            try:
                backend.uninstall_pc_mod(
                    bin_dir=bin_dir,
                    log_cb=lambda m: self._log(m, "ok"),
                    progress_cb=self._progress,
                )
                status_dict, summary = self._inspect_and_record(bin_dir)
                self._log(summary, "info")
                self._emit("status", {"status": status_dict, "applyPreset": False})
                self._modal("还原完成", "已完整恢复为官方纯净原版文件。", "ok")
            except Exception as exc:
                self._log(f"还原失败: {exc}", "error")
                self._progress(0.0, "还原中止")
                self._modal("还原失败", str(exc), "error")
            finally:
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def direct_launch(self, preset: dict[str, Any]) -> dict[str, Any]:
        ok_auth, _ = backend.has_valid_stove_session()
        if not ok_auth:
            self._log("未登录 STOVE 账号，已阻止启动游戏。", "warn")
            self._modal(
                "请先登录 STOVE 账号",
                "未检测到有效的 STOVE 登录凭证。请先点击「登录 STOVE 账号」完成登录后，再启动游戏。",
                "warn",
            )
            return {"ok": False, "error": "not_logged_in"}

        saved = self._persist_preset_settings(preset)
        bin_dir = self._require_valid_bin(saved.get("game_bin", ""))
        if not bin_dir:
            return {"ok": False}

        running = backend.detect_running_game_pids()
        if running:
            self._modal("游戏已在运行", f"检测到游戏进程已在运行中 (PID {running[0][0]})。", "warn")
            return {"ok": False}

        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False}

        self._progress(0.20, "准备免 STOVE 启动环境...")
        self._log("开始免 STOVE 直接启动游戏（无需打开 STOVE 客户端）...", "step")

        def _worker() -> None:
            try:
                self._progress(0.50, "正在执行免 STOVE 令牌刷新与 IPC 握手...")
                rc = backend.launch_game_direct(
                    bin_dir=bin_dir,
                    force_login=False,
                    auth_only=False,
                    log_cb=self._make_raw_log_cb(),
                )
                if rc == 0:
                    self._progress(1.0, "游戏已成功启动并通过认证")
                    self._log("游戏已启动并完成 STOVE IPC 认证！局内按 F12 唤出悬浮球调节倍速与动画。", "ok")
                    self._toast("游戏已启动", "ok")
                else:
                    self._progress(0.0, f"启动返回异常 (code={rc})")
                time.sleep(0.4)
                status_dict, summary = self._inspect_and_record(bin_dir)
                self._log(summary, "info")
                self._emit("status", {"status": status_dict, "applyPreset": False})
            except Exception as exc:
                self._log(f"免 STOVE 启动异常: {exc}", "error")
                self._progress(0.0, "启动失败")
                self._modal("启动失败", str(exc), "error")
            finally:
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def _open_stove_captcha_popup(
        self,
        attempt: _LoginAttempt,
        captcha_url: str,
        timeout_sec: int = 180,
    ) -> tuple[str, str]:
        """Open STOVE's official slider/image captcha page inside a child Edge WebView2 window."""
        if self._is_attempt_stale(attempt):
            return "", "已取消安全验证"

        import webview

        result: dict[str, str] = {"token": "", "error": ""}
        done_evt = threading.Event()
        child_ref: list[Any] = []

        def _destroy_window_async(w: Any) -> None:
            if w is None:
                return

            def _do_destroy() -> None:
                try:
                    w.destroy()
                except Exception:
                    pass

            threading.Thread(target=_do_destroy, daemon=True).start()

        def _close_child_async() -> None:
            if child_ref:
                _destroy_window_async(child_ref[0])

        class _CaptchaBridgeApi:
            def stove_captcha_cb(self, method: str = "", param: str = "") -> bool:
                m = str(method or "").strip()
                if m == "captchaValidated" and param:
                    result["token"] = str(param)
                    done_evt.set()
                    _close_child_async()
                elif m == "closeWebview":
                    if not result["token"]:
                        result["error"] = "已取消安全验证"
                    done_evt.set()
                    _close_child_async()
                elif m == "captchaError":
                    if not result["token"]:
                        result["error"] = "STOVE 安全验证加载失败，请重试"
                    done_evt.set()
                    _close_child_async()
                return True

        bridge_js = (
            "window._StoveJSBridge = {"
            "  invoke: function(method, param, cbId) {"
            "    try {"
            "      if (window.pywebview && window.pywebview.api && window.pywebview.api.stove_captcha_cb) {"
            "        window.pywebview.api.stove_captcha_cb(String(method || ''), param == null ? '' : String(param));"
            "      }"
            "    } catch (e) {}"
            "  }"
            "};"
        )

        win_w, win_h = 430, 540
        pos_kwargs: dict[str, Any] = {}
        try:
            if self._window is not None:
                cx = max(40, int(self._window.x) + max(0, (int(self._window.width) - win_w) // 2))
                cy = max(40, int(self._window.y) + max(0, (int(self._window.height) - win_h) // 2))
                pos_kwargs["x"] = cx
                pos_kwargs["y"] = cy
        except Exception:
            pass

        loading_html = (
            "<!doctype html><html><head><meta charset='utf-8'></head>"
            "<body style='margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
            "background:#ffffff;color:#222;font-family:\"Microsoft YaHei UI\",sans-serif;font-size:14px;'>"
            "正在加载 STOVE 安全验证...</body></html>"
        )

        if self._is_attempt_stale(attempt):
            return "", "已取消安全验证"

        child = webview.create_window(
            title="STOVE 安全验证",
            html=loading_html,
            width=win_w,
            height=win_h,
            resizable=False,
            on_top=True,
            js_api=_CaptchaBridgeApi(),
            **pos_kwargs,
        )

        already_cancelled = False
        with self._login_lock:
            if attempt.cancelled or attempt.cancel_evt.is_set() or self._active_login is not attempt:
                already_cancelled = True
            else:
                attempt.captcha_child = child
                attempt.captcha_done_evt = done_evt
        if already_cancelled:
            _destroy_window_async(child)
            return "", "已取消安全验证"

        child_ref.append(child)
        navigated = {"done": False}

        def _on_loaded() -> None:
            if navigated["done"] or self._is_attempt_stale(attempt):
                return
            navigated["done"] = True
            try:
                from System import Action

                form = child.native
                bv = form.browser.webview

                def _setup() -> None:
                    try:
                        core = bv.CoreWebView2
                        if core is not None:
                            core.AddScriptToExecuteOnDocumentCreatedAsync(bridge_js)
                            core.Navigate(captcha_url)
                    except Exception as exc:
                        result["error"] = f"安全验证窗口初始化失败: {exc}"
                        done_evt.set()

                if form.InvokeRequired:
                    form.Invoke(Action(_setup))
                else:
                    _setup()
            except Exception as exc:
                result["error"] = f"安全验证窗口初始化失败: {exc}"
                done_evt.set()

        def _on_closed() -> None:
            if not result["token"] and not result["error"]:
                result["error"] = "已关闭安全验证窗口"
            done_evt.set()

        child.events.loaded += _on_loaded
        child.events.closed += _on_closed

        try:
            deadline = time.time() + timeout_sec
            while not done_evt.wait(0.2):
                if self._is_attempt_stale(attempt):
                    result["error"] = "已取消安全验证"
                    _close_child_async()
                    break
                if time.time() >= deadline:
                    result["error"] = "安全验证超时，请重试"
                    _close_child_async()
                    break
        finally:
            with self._login_lock:
                if attempt.captcha_child is child:
                    attempt.captcha_child = None
                if attempt.captcha_done_evt is done_evt:
                    attempt.captcha_done_evt = None

        return result["token"], result["error"]

    def login_stove_password(self, user_id: str = "", password: str = "", raw_path: str = "") -> dict[str, Any]:
        uid = str(user_id or "").strip()
        pwd = str(password or "")
        if not uid or not pwd:
            return {"ok": False, "error": "请输入 STOVE 账号与密码。"}
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False, "error": "当前有任务正在执行，请稍候。"}

        attempt = self._begin_login_attempt(busy_tok)
        bin_dir, has_path = self._resolve_login_bin_dir(raw_path)
        self._progress(0.20, "正在使用 STOVE 账号密码登录...")
        self._log("正在通过 STOVE 官方协议校验账号密码...", "step")

        def _worker() -> None:
            attempt_log_cb = self._make_attempt_log_cb(attempt)
            try:
                captcha_token = ""
                res: dict[str, Any] = {}
                for retry_idx in range(3):
                    if self._is_attempt_stale(attempt):
                        return
                    res = backend.stove_password_login(
                        uid,
                        pwd,
                        captcha_token=captcha_token,
                        cancel_event=attempt.cancel_evt,
                        log_cb=attempt_log_cb,
                    )
                    if self._is_attempt_stale(attempt):
                        return
                    if res.get("status") != "captcha_required":
                        break
                    if retry_idx >= 2:
                        res = {"status": "error", "message": "安全验证未能通过，请稍后重试。"}
                        break
                    captcha_url = str(res.get("captcha_url") or "")
                    self._progress(0.45, "请在弹出窗口完成 STOVE 安全验证...")
                    self._log("STOVE 要求完成滑块/图形安全验证，已打开验证窗口...", "step")
                    token, cap_err = self._open_stove_captcha_popup(attempt, captcha_url)
                    if self._is_attempt_stale(attempt):
                        return
                    if not token:
                        self._log(cap_err or "已取消安全验证。", "warn")
                        self._progress(0.0, "登录已取消")
                        self._emit(
                            "stove_login_result",
                            {"status": "cancelled", "method": "stove", "message": cap_err or "已取消安全验证"},
                        )
                        return
                    captcha_token = token
                    self._progress(0.75, "安全验证通过，正在换取 STOVE 会话...")
                    self._log("安全验证通过，正在提交登录并获取游戏令牌...", "info")

                if self._is_attempt_stale(attempt):
                    return
                st_val = str(res.get("status") or "error")
                if st_val == "ok":
                    self._progress(1.0, "STOVE 登录凭证已更新")
                    self._log("STOVE 账号凭证已保存，后续可直接免 STOVE 启动。", "ok")
                    self._toast("STOVE 登录成功", "ok")
                    region = self._emit_post_login_status(bin_dir, has_path)
                    self._emit("stove_login_result", {"status": "ok", "method": "stove", "region": region})
                elif st_val == "otp_required":
                    self._progress(0.60, "等待输入 STOVE 二步验证码 (OTP)...")
                    self._log("该账号已开启 STOVE 二步验证，请输入验证码后继续。", "warn")
                    self._emit(
                        "stove_login_result",
                        {
                            "status": "otp_required",
                            "method": "stove",
                            "message": str(res.get("message") or "请完成 STOVE 二步验证"),
                            "authorization_code": str(res.get("authorization_code") or ""),
                            "session": str(res.get("session") or ""),
                            "verify_type": str(res.get("verify_type") or "OTP"),
                            "verify_code": str(res.get("verify_code") or ""),
                        },
                    )
                else:
                    msg = str(res.get("message") or "STOVE 登录失败")
                    self._log(msg, "error")
                    self._progress(0.0, "登录失败")
                    self._emit("stove_login_result", {"status": "error", "method": "stove", "message": msg})
            except Exception as exc:
                if not self._is_attempt_stale(attempt):
                    self._log(f"STOVE 登录异常: {exc}", "error")
                    self._progress(0.0, "登录失败")
                    self._emit("stove_login_result", {"status": "error", "method": "stove", "message": str(exc)})
            finally:
                self._end_login_attempt(attempt)
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def verify_stove_otp(
        self,
        authorization_code: str = "",
        otp_session: str = "",
        verify_type: str = "OTP",
        otp_code: str = "",
        raw_path: str = "",
    ) -> dict[str, Any]:
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False, "error": "当前有任务正在执行，请稍候。"}

        attempt = self._begin_login_attempt(busy_tok)
        bin_dir, has_path = self._resolve_login_bin_dir(raw_path)
        self._progress(0.75, "正在校验 STOVE 二步验证码...")
        self._log("正在提交 STOVE 二步验证并换取会话令牌...", "step")

        def _worker() -> None:
            attempt_log_cb = self._make_attempt_log_cb(attempt)
            try:
                res = backend.stove_otp_login(
                    authorization_code=authorization_code,
                    otp_session=otp_session,
                    verify_type=verify_type,
                    otp_code=otp_code,
                    cancel_event=attempt.cancel_evt,
                    log_cb=attempt_log_cb,
                )
                if self._is_attempt_stale(attempt):
                    return
                if res.get("status") == "ok":
                    self._progress(1.0, "STOVE 登录凭证已更新")
                    self._log("STOVE 二步验证通过，账号凭证已保存。", "ok")
                    self._toast("STOVE 登录成功", "ok")
                    region = self._emit_post_login_status(bin_dir, has_path)
                    self._emit("stove_login_result", {"status": "ok", "method": "stove", "region": region})
                else:
                    msg = str(res.get("message") or "二步验证失败")
                    self._log(msg, "error")
                    self._progress(0.0, "验证失败")
                    self._emit("stove_login_result", {"status": "error", "method": "otp", "message": msg})
            except Exception as exc:
                if not self._is_attempt_stale(attempt):
                    self._log(f"二步验证异常: {exc}", "error")
                    self._progress(0.0, "验证失败")
                    self._emit("stove_login_result", {"status": "error", "method": "otp", "message": str(exc)})
            finally:
                self._end_login_attempt(attempt)
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def relogin_stove(self, raw_path: str = "") -> dict[str, Any]:
        busy_tok = self._acquire_busy()
        if not busy_tok:
            return {"ok": False}
        attempt = self._begin_login_attempt(busy_tok)
        bin_dir, has_path = self._resolve_login_bin_dir(raw_path)
        self._progress(0.25, "正在打开浏览器进行 Google / STOVE 授权...")
        self._log("正在拉起默认浏览器进行 Google OAuth 授权，请在网页完成登录...", "step")

        def _worker() -> None:
            attempt_log_cb = self._make_attempt_log_cb(attempt)
            try:
                backend.launch_game_direct(
                    bin_dir=bin_dir,
                    force_login=True,
                    auth_only=True,
                    cancel_event=attempt.cancel_evt,
                    log_cb=attempt_log_cb,
                )
                if self._is_attempt_stale(attempt):
                    return
                self._progress(1.0, "STOVE 登录凭证已更新")
                self._log("STOVE 账号凭证已保存，后续可直接免 STOVE 启动。", "ok")
                self._toast("STOVE 凭证已更新", "ok")
                region = self._emit_post_login_status(bin_dir, has_path)
                self._emit("stove_login_result", {"status": "ok", "method": "google", "region": region})
            except Exception as exc:
                if not self._is_attempt_stale(attempt):
                    self._log(f"登录取消或失败: {exc}", "error")
                    self._progress(0.0, "登录未完成")
                    self._emit("stove_login_result", {"status": "error", "method": "google", "message": str(exc)})
            finally:
                self._end_login_attempt(attempt)
                self._release_busy(busy_tok)

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}


def run_self_test() -> int:
    web_dir = get_web_dir()
    for fname in ("index.html", "styles.css", "app.js", "donate_qr.jpg", "donate_qr_thumb.jpg"):
        fpath = web_dir / fname
        assert fpath.is_file() and fpath.stat().st_size > 0, f"Missing web asset: {fpath}"

    api = ToolkitAPI()
    init_res = api.init_app()
    st = init_res.get("status") or {}
    exe_txt = "已安装" if (st.get("exe_patched") and st.get("speedmod_js_exists")) else ("原版" if st.get("exe_exists") else "未找到")
    zht_txt = f"就绪({st.get('zht_chunks_count', 0)}卷)" if st.get("zht_chunks_count", 0) > 0 else "未检出"
    auth_txt = f"有效({st.get('session_region', '')})" if st.get("session_valid") else "未登录"
    admin_txt = "管理员" if init_res.get("is_admin") else "普通权限"
    print(
        f"[SELF_TEST_OK] web={web_dir.name} | bin={st.get('bin_dir', '')} | "
        f"exe={exe_txt} | zht={zht_txt} | auth={auth_txt} | role={admin_txt}",
        flush=True,
    )
    return 0


def main() -> None:
    if "--self-test" in sys.argv:
        raise SystemExit(run_self_test())

    import webview

    web_dir = get_web_dir()
    index_url = (web_dir / "index.html").resolve().as_uri()
    ico = get_icon_path()

    api = ToolkitAPI()
    window = webview.create_window(
        title=WINDOW_TITLE,
        url=index_url,
        js_api=api,
        width=WINDOW_WIDTH,
        height=WINDOW_HEIGHT,
        min_size=WINDOW_MIN_SIZE,
        resizable=True,
        frameless=True,
        easy_drag=False,
        background_color=CANVAS_BG_HEX,
        text_select=True,
    )
    api.attach_window(window)
    window.events.shown += lambda: _configure_frameless_win32(window)
    window.events.closing += api.on_window_closing

    start_kwargs: dict[str, Any] = {
        "gui": "edgechromium",
        "debug": "--debug" in sys.argv,
    }
    if ico is not None:
        start_kwargs["icon"] = str(ico)
    webview.start(**start_kwargs)


if __name__ == "__main__":
    main()
