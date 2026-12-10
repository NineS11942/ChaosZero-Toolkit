#!/usr/bin/env python3
"""
ChaosZero Toolkit v3.2.0: 卡俄斯：零号梦魇 一体化桌面启动器 (Open-Source Edition)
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
from pathlib import Path
from typing import Any

if sys.stdout is None:
    sys.stdout = io.StringIO()
if sys.stderr is None:
    sys.stderr = io.StringIO()

import backend  # noqa: E402

WINDOW_TITLE = "ChaosZero Toolkit"
APP_VERSION = "3.2.0"
GITHUB_REPO = "NineS11942/ChaosZero-Toolkit"
GITHUB_REPO_URL = f"https://github.com/{GITHUB_REPO}"
GITHUB_LATEST_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
WINDOW_WIDTH = 980
WINDOW_HEIGHT = 760
WINDOW_MIN_SIZE = (760, 620)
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


def _apply_dark_titlebar(window: Any) -> None:
    """Apply Windows 10/11 immersive dark mode and match caption color to #0D1014."""
    try:
        native = getattr(window, "native", None)
        if native is None:
            return
        hwnd = int(native.Handle.ToInt32())
        if hwnd <= 0:
            return
        dwmapi = ctypes.windll.dwmapi
        use_dark = ctypes.c_int(1)
        res = dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(use_dark), ctypes.sizeof(use_dark))
        if res != 0:
            dwmapi.DwmSetWindowAttribute(hwnd, 19, ctypes.byref(use_dark), ctypes.sizeof(use_dark))
        caption_color = ctypes.c_int(0x0014100D)
        dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(caption_color), ctypes.sizeof(caption_color))
        text_color = ctypes.c_int(0x00F6F1ED)
        dwmapi.DwmSetWindowAttribute(hwnd, 36, ctypes.byref(text_color), ctypes.sizeof(text_color))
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


class LogRedirector:
    """Thread-safe stdout/stderr redirector into WebView log console."""

    def __init__(self, callback):
        self.callback = callback

    def write(self, text: str) -> None:
        if text:
            self.callback(text)

    def flush(self) -> None:
        pass


class ToolkitAPI:
    """Python JS-API exposed to the WebView frontend via pywebview."""

    def __init__(self) -> None:
        self._window: Any = None
        self._settings: dict[str, Any] = backend.load_ui_settings()
        self._current_bin: str = str(self._settings.get("game_bin", "") or "")
        self._busy_lock = threading.Lock()
        self._is_busy: bool = False
        self._update_check_started: bool = False

    def attach_window(self, window: Any) -> None:
        self._window = window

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

    def _acquire_busy(self) -> bool:
        with self._busy_lock:
            if self._is_busy:
                return False
            self._is_busy = True
        self._emit("busy", {"busy": True})
        return True

    def _release_busy(self) -> None:
        with self._busy_lock:
            self._is_busy = False
        self._emit("busy", {"busy": False})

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

        self._start_update_check_once()

        return {
            "settings": self._settings,
            "status": status_dict,
            "logs": logs,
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
        if not self._acquire_busy():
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
                self._release_busy()

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def install_patch(self, preset: dict[str, Any]) -> dict[str, Any]:
        saved = self._persist_preset_settings(preset)
        bin_dir = self._require_valid_bin(saved.get("game_bin", ""))
        if not bin_dir:
            return {"ok": False}
        if not self._acquire_busy():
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
                self._release_busy()

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def restore_vanilla(self, raw_path: str) -> dict[str, Any]:
        bin_dir = self._require_valid_bin(raw_path)
        if not bin_dir:
            return {"ok": False}
        if not self._acquire_busy():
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
                self._release_busy()

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def direct_launch(self, preset: dict[str, Any]) -> dict[str, Any]:
        saved = self._persist_preset_settings(preset)
        bin_dir = self._require_valid_bin(saved.get("game_bin", ""))
        if not bin_dir:
            return {"ok": False}

        running = backend.detect_running_game_pids()
        if running:
            self._modal("游戏已在运行", f"检测到游戏进程已在运行中 (PID {running[0][0]})。", "warn")
            return {"ok": False}

        if not self._acquire_busy():
            return {"ok": False}

        self._progress(0.20, "准备免 STOVE 启动环境...")
        self._log("开始免 STOVE 直接启动游戏（无需打开 STOVE 客户端）...", "step")

        def _worker() -> None:
            old_out, old_err = sys.stdout, sys.stderr
            sys.stdout = LogRedirector(self._raw_log)
            sys.stderr = LogRedirector(self._raw_log)
            try:
                self._progress(0.50, "正在执行免 STOVE 令牌刷新与 IPC 握手...")
                rc = backend.launch_game_direct(bin_dir=bin_dir, force_login=False, auth_only=False)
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
                sys.stdout, sys.stderr = old_out, old_err
                self._release_busy()

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True}

    def relogin_stove(self, raw_path: str = "") -> dict[str, Any]:
        if not self._acquire_busy():
            return {"ok": False}
        bin_dir = Path(str(raw_path or "").strip() or backend.EXE_DIR)
        self._progress(0.25, "正在打开浏览器进行 STOVE 账号授权...")
        self._log("正在拉起默认浏览器进行 STOVE 授权登录，请在网页完成登录...", "step")

        def _worker() -> None:
            old_out, old_err = sys.stdout, sys.stderr
            sys.stdout = LogRedirector(self._raw_log)
            sys.stderr = LogRedirector(self._raw_log)
            try:
                backend.launch_game_direct(bin_dir=bin_dir, force_login=True, auth_only=True)
                self._progress(1.0, "STOVE 登录凭证已更新")
                self._log("STOVE 账号凭证已保存，后续可直接免 STOVE 启动。", "ok")
                self._toast("STOVE 凭证已更新", "ok")
                if (bin_dir / backend.GAME_EXE_NAME).is_file():
                    status_dict, summary = self._inspect_and_record(bin_dir)
                    self._log(summary, "info")
                    self._emit("status", {"status": status_dict, "applyPreset": False})
            except Exception as exc:
                self._log(f"登录取消或失败: {exc}", "error")
                self._progress(0.0, "登录未完成")
            finally:
                sys.stdout, sys.stderr = old_out, old_err
                self._release_busy()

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
    print(
        f"[SELF_TEST_OK] web={web_dir.name} | bin={st.get('bin_dir', '')} | "
        f"exe={exe_txt} | zht={zht_txt} | auth={auth_txt}",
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
        background_color=CANVAS_BG_HEX,
        text_select=True,
    )
    api.attach_window(window)
    window.events.shown += lambda: _apply_dark_titlebar(window)

    start_kwargs: dict[str, Any] = {
        "gui": "edgechromium",
        "debug": "--debug" in sys.argv,
    }
    if ico is not None:
        start_kwargs["icon"] = str(ico)
    webview.start(**start_kwargs)


if __name__ == "__main__":
    main()
