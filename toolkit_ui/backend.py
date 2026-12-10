#!/usr/bin/env python3
"""
Backend engine for ChaosZero Toolkit (Open-Source PC Edition).
Handles:
  - Resource path resolution (both source run and PyInstaller --onefile sys._MEIPASS)
  - Fast Win32 process & file-lock detection (zero console window flash)
  - Game directory & SSRA ZHT chunk inspection
  - Zero-header-diff SCBZ PE patching + external speedmod.js + speedmod_preset.json deployment
  - Clean vanilla restoration (.orig) with automatic version-upgrade backup rotation
  - STOVE-less direct game launch via direct_launch.py
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import hashlib
import io
import json
import os
import re
import shutil
import string
import struct
import subprocess
import sys
import threading
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

# Guard against None stdio in PyInstaller --noconsole mode
if sys.stdout is None:
    sys.stdout = io.StringIO()
if sys.stderr is None:
    sys.stderr = io.StringIO()

GAME_EXE_NAME = "ssr-stove-shield.exe"
UCLDR_EXE_NAME = "ucldr_ChaosZeroNightmare_GL_loader_x64.exe"
GAME_FOLDER_NAME = "ChaosZeroNightmare"


def get_exe_dir() -> Path:
    """Directory where ChaosZeroToolkit.exe (or launch script) lives on disk."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_bundle_root() -> Path:
    """Root directory containing bundled assets & helper modules."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


BUNDLE_ROOT = get_bundle_root()
EXE_DIR = get_exe_dir()

# Wire helper module search paths for both dev layout and PyInstaller bundle layout
for _p in (
    BUNDLE_ROOT / "speedmod" / "tools",
    BUNDLE_ROOT / "tools",
    BUNDLE_ROOT / "bundled_tools",
):
    if _p.is_dir() and str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from patch_init_boot_jbin import build_patched_boot_blob  # noqa: E402
from patch_pc_exe import (  # noqa: E402
    SCBZ_HDR_LEN,
    SCBZ_MAGIC,
    build_exact_size_patched_zip,
    find_res_242_entry,
    is_exe_vanilla,
    xor_5a,
)
from plpck_tool import parse_plpck_dict  # noqa: E402


def get_bundled_pc_js() -> Path:
    candidates = [
        BUNDLE_ROOT / "bundled_assets" / "pc" / "speedmod.js",
        BUNDLE_ROOT / "speedmod" / "dist" / "pc" / "speedmod.js",
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise FileNotFoundError("未找到 PC 端 speedmod.js，请先运行 python speedmod/tools/build_all.py 构建。")


def get_settings_path() -> Path:
    return EXE_DIR / "toolkit_settings.json"


def get_session_path() -> Path:
    """Locate stove_session.json (prefer existing session next to EXE or parent repo)."""
    candidates = [
        EXE_DIR / "stove_session.json",
        EXE_DIR.parent / "stove_session.json",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return EXE_DIR / "stove_session.json"


def load_ui_settings() -> dict:
    p = get_settings_path()
    if p.is_file():
        try:
            return json.loads(p.read_text("utf-8"))
        except Exception:
            pass
    return {}


def save_ui_settings(data: dict) -> None:
    try:
        get_settings_path().write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass


def is_running_as_admin() -> bool:
    """Return True if the current process has Windows Administrator privileges."""
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def relaunch_as_admin() -> tuple[bool, str]:
    """Prompt UAC elevation and relaunch this executable/script with Administrator rights."""
    try:
        if getattr(sys, "frozen", False):
            exe = str(Path(sys.executable).resolve())
            params = subprocess.list2cmdline(sys.argv[1:])
            cwd = str(Path(sys.executable).resolve().parent)
        else:
            exe = str(Path(sys.executable).resolve())
            script = str(Path(sys.argv[0]).resolve())
            params = subprocess.list2cmdline([script, *sys.argv[1:]])
            cwd = os.getcwd()
        shell32 = ctypes.windll.shell32
        shell32.ShellExecuteW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_wchar_p,
            ctypes.c_wchar_p,
            ctypes.c_wchar_p,
            ctypes.c_wchar_p,
            ctypes.c_int,
        ]
        shell32.ShellExecuteW.restype = ctypes.c_void_p
        raw_rc = shell32.ShellExecuteW(None, "runas", exe, params, cwd, 1)
        rc = int(raw_rc or 0) & ((1 << (ctypes.sizeof(ctypes.c_void_p) * 8)) - 1)
        if rc <= 32:
            return False, "未能获取管理员权限（可能已取消 UAC 确认）。"
        return True, ""
    except Exception as exc:
        return False, f"提权重启失败: {exc}"


def has_valid_stove_session() -> tuple[bool, str]:
    """Return (is_valid, region_code) based on persisted stove_session.json."""
    sess_file = get_session_path()
    if not sess_file.is_file():
        return False, ""
    try:
        sess = json.loads(sess_file.read_text("utf-8"))
        if not isinstance(sess, dict):
            return False, ""
        refresh_token = str(sess.get("refresh_token") or "").strip()
        access_token = str(sess.get("access_token") or "").strip()
        if not refresh_token:
            if not access_token:
                return False, ""
            raw_exp = sess.get("expires_at")
            if raw_exp not in (None, "") and not isinstance(raw_exp, bool):
                try:
                    exp_ts = float(raw_exp)
                except (ValueError, TypeError):
                    exp_ts = None
                if exp_ts is not None and exp_ts <= time.time() + 30:
                    return False, ""
        member = sess.get("member") if isinstance(sess.get("member"), dict) else {}
        region = str(member.get("country_cd") or sess.get("country_cd") or "GL")
        return True, region
    except Exception:
        pass
    return False, ""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# Pure Win32 Process Enumeration & File Lock Check (No Console Flash)
# ---------------------------------------------------------------------------
TH32CS_SNAPPROCESS = 0x00000002
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD),
        ("cntUsage", wt.DWORD),
        ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD),
        ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", wt.LONG),
        ("dwFlags", wt.DWORD),
        ("szExeFile", wt.WCHAR * 260),
    ]


def detect_running_pids_by_name(target_names: set[str]) -> list[tuple[int, str]]:
    """Return [(pid, exe_name), ...] for running processes matching target_names (lowercase)."""
    found: list[tuple[int, str]] = []
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
        k32.CreateToolhelp32Snapshot.restype = wt.HANDLE
        k32.Process32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32FirstW.restype = wt.BOOL
        k32.Process32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32NextW.restype = wt.BOOL
        k32.CloseHandle.argtypes = [wt.HANDLE]
        k32.CloseHandle.restype = wt.BOOL

        snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap == INVALID_HANDLE_VALUE or snap is None:
            return found
        try:
            pe = PROCESSENTRY32W()
            pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = k32.Process32FirstW(snap, ctypes.byref(pe))
            while ok:
                name = pe.szExeFile
                if name and name.lower() in target_names:
                    found.append((int(pe.th32ProcessID), name))
                ok = k32.Process32NextW(snap, ctypes.byref(pe))
        finally:
            k32.CloseHandle(snap)
    except Exception:
        pass
    return found


def detect_running_game_pids() -> list[tuple[int, str]]:
    """Return [(pid, exe_name), ...] for running game / ucldr processes."""
    return detect_running_pids_by_name({GAME_EXE_NAME.lower(), UCLDR_EXE_NAME.lower()})


def is_file_write_locked(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        with path.open("r+b"):
            return False
    except PermissionError:
        return True
    except OSError:
        return True


# ---------------------------------------------------------------------------
# Game Directory Discovery & Inspection
# ---------------------------------------------------------------------------
def resolve_game_bin_dir(raw_path: str | Path) -> Path:
    p = Path(raw_path).resolve()
    if p.is_file():
        p = p.parent
    if (p / GAME_EXE_NAME).is_file():
        return p
    if (p / "bin" / GAME_EXE_NAME).is_file():
        return p / "bin"
    if p.name.lower() == GAME_FOLDER_NAME.lower() and (p / "bin").is_dir():
        return p / "bin"
    return p


def auto_scan_game_bin(log_cb: Callable[[str], None] | None = None) -> Path | None:
    common_hints = [
        Path(r"C:\Games\ChaosZeroNightmare\bin"),
        Path(r"D:\Games\ChaosZeroNightmare\bin"),
        Path(r"E:\Games\ChaosZeroNightmare\bin"),
        Path(r"F:\Games\ChaosZeroNightmare\bin"),
        Path(r"G:\Games\ChaosZeroNightmare\bin"),
        EXE_DIR / "bin",
        EXE_DIR,
    ]
    for hint in common_hints:
        if (hint / GAME_EXE_NAME).is_file():
            return hint.resolve()

    drives = [f"{ch}:\\" for ch in string.ascii_uppercase if os.path.exists(f"{ch}:\\")]
    skip_dirs = {
        "windows",
        "$recycle.bin",
        "system volume information",
        "programdata",
        "recovery",
        "node_modules",
        ".git",
        "appdata",
    }
    for drv in drives:
        if log_cb:
            log_cb(f"正在扫描磁盘 {drv} ...")
        try:
            for root, dirs, _ in os.walk(drv):
                depth = root[len(drv) :].count(os.sep)
                if depth > 4:
                    dirs.clear()
                    continue
                dirs[:] = [d for d in dirs if not d.startswith(".") and d.lower() not in skip_dirs]
                for d in dirs:
                    if d.lower() == GAME_FOLDER_NAME.lower():
                        cand = Path(root) / d / "bin"
                        if (cand / GAME_EXE_NAME).is_file():
                            return cand.resolve()
        except PermissionError:
            continue
    return None


@dataclass
class GameStatus:
    bin_dir: Path
    exe_exists: bool = False
    exe_patched: bool = False
    orig_backup_exists: bool = False
    speedmod_js_exists: bool = False
    running_pids: list[tuple[int, str]] | None = None
    ssra_exists: bool = False
    zht_chunks_count: int = 0
    build_version: str = ""
    session_valid: bool = False
    session_region: str = ""
    preset: dict | None = None


def inspect_game_dir(bin_dir: Path) -> GameStatus:
    st = GameStatus(bin_dir=bin_dir, running_pids=detect_running_game_pids(), preset={})
    exe_path = bin_dir / GAME_EXE_NAME
    orig_path = bin_dir / f"{GAME_EXE_NAME}.orig"
    backup_local = EXE_DIR / "backup" / f"{GAME_EXE_NAME}.orig"

    st.exe_exists = exe_path.is_file()
    st.orig_backup_exists = orig_path.is_file() or backup_local.is_file()
    st.speedmod_js_exists = (bin_dir / "speedmod.js").is_file()

    if st.exe_exists:
        try:
            exe_bytes = exe_path.read_bytes()
            _, off, sz = find_res_242_entry(exe_bytes)
            st.exe_patched = not is_exe_vanilla(exe_bytes, off, sz)
        except Exception:
            st.exe_patched = False

    gameres_dir = bin_dir / "appdata" / "cznlive" / "gameres"
    manifest_path = gameres_dir / "manifest.ssra"
    st.ssra_exists = manifest_path.is_file()
    chunks_dir = gameres_dir / "chunks"
    if chunks_dir.is_dir():
        st.zht_chunks_count = len(list(chunks_dir.glob("lang_zht_*.ssrc")))

    patch_json = gameres_dir / "patch-complete.json"
    if patch_json.is_file():
        try:
            pj = json.loads(patch_json.read_text("utf-8"))
            ver = pj.get("version") or ""
            bnum = pj.get("build_number") or ""
            st.build_version = f"{ver} (b{bnum})" if ver and bnum else str(ver or bnum)
        except Exception:
            pass

    preset_file = bin_dir / "speedmod_preset.json"
    if preset_file.is_file():
        try:
            st.preset = json.loads(preset_file.read_text("utf-8"))
        except Exception:
            st.preset = {}

    st.session_valid, st.session_region = has_valid_stove_session()

    return st


# ---------------------------------------------------------------------------
# Patch Install / Preset Write / Restore / Direct Launch
# ---------------------------------------------------------------------------
_EXT_JS_BLOCK_RE = re.compile(
    r"(?m)^// === ([A-Z0-9_]+)_BEGIN ===\r?\n.*?^// === \1_END ===\r?\n?",
    re.DOTALL,
)


def _extract_external_js_blocks(dst_js: Path) -> list[str]:
    """Preserve third-party delimited plugin blocks appended to speedmod.js."""
    if not dst_js.is_file():
        return []
    try:
        old_text = dst_js.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return []
    return [m.group(0).strip("\r\n") for m in _EXT_JS_BLOCK_RE.finditer(old_text)]


def write_preset_and_js(bin_dir: Path, preset: dict) -> tuple[Path, Path]:
    payload = {
        "version": 3,
        "presetStamp": int(time.time() * 1000),
        "speed": round(float(preset.get("speed", 2.0)) * 2) / 2,
        "mode1": bool(preset.get("mode1", False)),
        "mode2": bool(preset.get("mode2", False)),
        "t2s": bool(preset.get("t2s", True)),
        "autoGuard": bool(preset.get("autoGuard", True)),
        "uiVisible": bool(preset.get("uiVisible", True)),
    }
    preset_json = json.dumps(payload, ensure_ascii=False, indent=2)

    preset_path = bin_dir / "speedmod_preset.json"
    preset_path.write_text(preset_json, encoding="utf-8")

    appdata_dir = bin_dir / "appdata" / "cznlive"
    if appdata_dir.is_dir():
        (appdata_dir / "speedmod_preset.json").write_text(preset_json, encoding="utf-8")

    src_js = get_bundled_pc_js()
    dst_js = bin_dir / "speedmod.js"
    ext_blocks = _extract_external_js_blocks(dst_js)
    if ext_blocks:
        base_text = src_js.read_text(encoding="utf-8")
        if base_text and not base_text.endswith("\n"):
            base_text += "\n"
        merged = base_text + "\n" + "\n\n".join(ext_blocks) + "\n"
        dst_js.write_text(merged, encoding="utf-8", newline="\n")
    else:
        shutil.copyfile(src_js, dst_js)
    return dst_js, preset_path


def install_or_update_pc_mod(
    bin_dir: Path,
    preset: dict,
    log_cb: Callable[[str], None],
    progress_cb: Callable[[float, str], None],
) -> None:
    exe_path = bin_dir / GAME_EXE_NAME
    if not exe_path.is_file():
        raise FileNotFoundError(f"未找到游戏主程序: {exe_path}")

    progress_cb(0.10, "检查主程序与备份状态...")
    cur_bytes = exe_path.read_bytes()
    _, cur_off, cur_sz = find_res_242_entry(cur_bytes)
    cur_is_vanilla = is_exe_vanilla(cur_bytes, cur_off, cur_sz)

    already_has_route_b = False
    if not cur_is_vanilla:
        try:
            hdr = cur_bytes[cur_off : cur_off + SCBZ_HDR_LEN]
            if hdr[:5] == SCBZ_MAGIC:
                zbytes = xor_5a(cur_bytes[cur_off + SCBZ_HDR_LEN : cur_off + cur_sz])
                with zipfile.ZipFile(io.BytesIO(zbytes), "r") as zf:
                    init_jbin = zf.read("pre/bin/x86_64/init.jbin")
                _, _, _, entries = parse_plpck_dict(init_jbin)
                already_has_route_b = b"speedmod.js" in entries["boot.js"][1]
        except Exception:
            already_has_route_b = False

    locked = is_file_write_locked(exe_path) or bool(detect_running_game_pids())

    if locked:
        if already_has_route_b:
            log_cb("检测到游戏正在运行，且主程序 EXE 引导器已是最新状态。")
            progress_cb(0.65, "热更新外置脚本与预设配置...")
            dst_js, preset_path = write_preset_and_js(bin_dir, preset)
            log_cb(f"已更新脚本: {dst_js.name} ({dst_js.stat().st_size:,} B)")
            log_cb(f"已写入预设: {preset_path.name}")
            progress_cb(1.0, "外置脚本与汉化预设已更新（重启游戏生效）")
            return
        raise RuntimeError("检测到游戏正在运行（文件被占用），首次注入主程序前请先关闭游戏！")

    exe_orig_in_bin = bin_dir / f"{GAME_EXE_NAME}.orig"
    local_backup_dir = EXE_DIR / "backup"
    local_backup_dir.mkdir(parents=True, exist_ok=True)
    exe_orig_local = local_backup_dir / f"{GAME_EXE_NAME}.orig"

    progress_cb(0.25, "校验原版备份 (.orig)...")
    if cur_is_vanilla:
        cur_sha = hashlib.sha256(cur_bytes).hexdigest()
        if exe_orig_in_bin.is_file():
            old_sha = sha256_file(exe_orig_in_bin)
            if old_sha != cur_sha:
                stamp = time.strftime("%Y%m%d_%H%M%S")
                archived = bin_dir / f"{GAME_EXE_NAME}.orig.{stamp}"
                shutil.move(str(exe_orig_in_bin), str(archived))
                log_cb(f"检测到游戏版本已更新，已归档旧版备份为 {archived.name}")
        if not exe_orig_in_bin.is_file():
            exe_orig_in_bin.write_bytes(cur_bytes)
            log_cb(f"已创建纯净原版备份: {exe_orig_in_bin.name} ({len(cur_bytes):,} B)")
        exe_orig_local.write_bytes(cur_bytes)
        src_bytes = cur_bytes
    else:
        if exe_orig_in_bin.is_file():
            src_bytes = exe_orig_in_bin.read_bytes()
            log_cb(f"读取纯净原版基准: {exe_orig_in_bin}")
            if not exe_orig_local.is_file():
                shutil.copy2(exe_orig_in_bin, exe_orig_local)
        elif exe_orig_local.is_file():
            src_bytes = exe_orig_local.read_bytes()
            log_cb(f"从工具目录恢复原版基准备份: {exe_orig_local}")
            shutil.copy2(exe_orig_local, exe_orig_in_bin)
        else:
            raise RuntimeError("当前 EXE 已被修改且未找到 .orig 备份，请先通过官方启动器修复一次文件后再安装。")

        _, v_off, v_sz = find_res_242_entry(src_bytes)
        if not is_exe_vanilla(src_bytes, v_off, v_sz):
            raise RuntimeError("现有的 .orig 备份文件并非原版纯净文件，已中止操作以保护客户端！")

    progress_cb(0.45, "提取当前版本 boot.js.bin 并生成 V8 字节码引导...")
    _, res_off, orig_res_size = find_res_242_entry(src_bytes)
    orig_hdr = src_bytes[res_off : res_off + SCBZ_HDR_LEN]
    if orig_hdr[:5] != SCBZ_MAGIC:
        raise RuntimeError(f"未识别的 SCBZ 资源头: {orig_hdr!r}")
    target_zip_size = orig_res_size - SCBZ_HDR_LEN
    if struct.unpack("<I", orig_hdr[5:9])[0] != target_zip_size:
        raise RuntimeError("SCBZ 头部记录的 ZIP 长度与 PE 资源长度不一致")

    orig_zip = xor_5a(src_bytes[res_off + SCBZ_HDR_LEN : res_off + orig_res_size])
    with zipfile.ZipFile(io.BytesIO(orig_zip), "r") as zf:
        init_jbin = zf.read("pre/bin/x86_64/init.jbin")
    _, _, _, init_entries = parse_plpck_dict(init_jbin)

    work_dir = local_backup_dir / "_work"
    work_dir.mkdir(parents=True, exist_ok=True)
    tmp_boot_in = work_dir / "boot.orig.js.bin"
    tmp_boot_in.write_bytes(init_entries["boot.js"][1])
    boot_patched = build_patched_boot_blob(tmp_boot_in)

    progress_cb(0.70, "重打包等字节长 SCBZ 资源并校验零头部差异...")
    new_zip = build_exact_size_patched_zip(orig_zip, boot_patched, target_zip_size)
    enc_payload = SCBZ_MAGIC + struct.pack("<I", len(new_zip)) + xor_5a(new_zip)
    if len(enc_payload) != orig_res_size:
        raise RuntimeError(f"资源体积不匹配: {len(enc_payload)} != {orig_res_size}")

    out_buf = bytearray(src_bytes)
    out_buf[res_off : res_off + orig_res_size] = enc_payload
    assert len(out_buf) == len(src_bytes)
    assert out_buf[:res_off] == src_bytes[:res_off]
    assert out_buf[res_off + orig_res_size :] == src_bytes[res_off + orig_res_size :]

    progress_cb(0.88, "原子写入主程序与加速/繁转简脚本...")
    tmp_exe = bin_dir / f"{GAME_EXE_NAME}.patching"
    tmp_exe.write_bytes(out_buf)
    os.replace(tmp_exe, exe_path)
    log_cb(f"已完成无损等长注入: {exe_path.name} (RES 242 = {orig_res_size:,} B, PE 头零改动)")

    dst_js, preset_path = write_preset_and_js(bin_dir, preset)
    log_cb(f"已部署核心模块（加速 + 跳动画 + OpenCC 繁转简）: {dst_js.name} ({dst_js.stat().st_size:,} B)")
    log_cb(f"已保存启动预设: {preset_path.name}")
    progress_cb(1.0, "补丁与自动繁转简部署完成！")


def uninstall_pc_mod(
    bin_dir: Path,
    log_cb: Callable[[str], None],
    progress_cb: Callable[[float, str], None],
) -> None:
    exe_path = bin_dir / GAME_EXE_NAME
    if is_file_write_locked(exe_path) or detect_running_game_pids():
        raise RuntimeError("检测到游戏正在运行，请先关闭游戏再执行纯净还原！")

    exe_orig_in_bin = bin_dir / f"{GAME_EXE_NAME}.orig"
    exe_orig_local = EXE_DIR / "backup" / f"{GAME_EXE_NAME}.orig"
    src = exe_orig_in_bin if exe_orig_in_bin.is_file() else exe_orig_local

    progress_cb(0.35, "正在校验原版备份...")
    if src.is_file():
        tmp = bin_dir / f"{GAME_EXE_NAME}.restoring"
        shutil.copyfile(src, tmp)
        os.replace(tmp, exe_path)
        log_cb(f"已从 {src.name} 完整还原纯净主程序: {exe_path.name}")
    else:
        if exe_path.is_file():
            b = exe_path.read_bytes()
            _, off, sz = find_res_242_entry(b)
            if is_exe_vanilla(b, off, sz):
                log_cb("当前主程序已经是纯净原版状态。")
            else:
                raise FileNotFoundError("未找到 .orig 备份文件，无法自动还原。")

    progress_cb(0.80, "清理外置脚本与预设文件...")
    for extra in (
        bin_dir / "speedmod.js",
        bin_dir / "speedmod_preset.json",
        bin_dir / "appdata" / "cznlive" / "speedmod_preset.json",
    ):
        if extra.is_file():
            extra.unlink()
            log_cb(f"已移除: {extra.name}")

    progress_cb(1.0, "已纯净还原为官方原版！")


def launch_game_direct(
    bin_dir: Path,
    force_login: bool = False,
    auth_only: bool = False,
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> int:
    import direct_launch as dl

    game_root = str(bin_dir.parent)
    sess_path = str(get_session_path())
    caller_detail, session, tok = dl.ensure_auth_session(
        session_path=sess_path,
        force_login=force_login,
        login_timeout=300,
        cancel_event=cancel_event,
        allow_interactive_login=bool(force_login or auth_only),
        allow_cached_game_token_on_network_error=not (force_login or auth_only),
        log_cb=log_cb,
    )
    req_info = dl.build_required_info(caller_detail, session, tok)
    if auth_only:
        dl._emit_log(
            f"[AUTH] 登录凭证已刷新保存! member_no={req_info['member_no']}, "
            f"region={req_info['country_cd']}, token={dl.mask_token(req_info['access_token'])}",
            log_cb,
        )
        return 0
    return dl.launch_game(
        game_root=game_root,
        req_info=req_info,
        pipe_timeout=35,
        wait_after=0.0,
        log_cb=log_cb,
    )


def stove_password_login(
    user_id: str,
    password: str,
    captcha_token: str = "",
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> dict:
    import direct_launch as dl

    return dl.stove_password_signin(
        session_path=str(get_session_path()),
        user_id=user_id,
        password=password,
        captcha_token=captcha_token,
        cancel_event=cancel_event,
        log_cb=log_cb,
    )


def stove_otp_login(
    authorization_code: str,
    otp_session: str,
    verify_type: str = "OTP",
    otp_code: str = "",
    cancel_event: threading.Event | None = None,
    log_cb: Callable[[str], None] | None = None,
) -> dict:
    import direct_launch as dl

    return dl.stove_otp_verify_and_finish(
        session_path=str(get_session_path()),
        authorization_code=authorization_code,
        otp_session=otp_session,
        verify_type=verify_type,
        otp_code=otp_code,
        cancel_event=cancel_event,
        log_cb=log_cb,
    )
