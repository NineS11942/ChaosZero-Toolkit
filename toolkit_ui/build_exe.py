#!/usr/bin/env python3
"""
Build standalone single-file ChaosZeroToolkit.exe via PyInstaller (Open-Source PC Edition).
Output: ./ChaosZeroToolkit.exe
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from PIL import Image, ImageDraw

UI_DIR = Path(__file__).resolve().parent
REPO_ROOT = UI_DIR.parent
BUILD_WORK = UI_DIR / "build_pyi"
DIST_OUT = REPO_ROOT


def make_toolkit_icon(ico_path: Path) -> Path:
    """Render a crisp Obsidian Graphite + Signal Vermilion high-DPI icon."""
    size = 256
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(
        (12, 12, size - 12, size - 12),
        radius=52,
        fill=(23, 28, 36, 255),
        outline=(45, 55, 70, 255),
        width=10,
    )
    bolt = [
        (148, 48),
        (78, 140),
        (128, 140),
        (106, 208),
        (178, 116),
        (128, 116),
    ]
    draw.polygon(bolt, fill=(224, 80, 51, 255))
    ico_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(ico_path, format="ICO", sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
    return ico_path


def main() -> None:
    # 1. Build latest PC SpeedMod + OpenCC Auto-T2S bundle
    subprocess.run([sys.executable, "-X", "utf8", str(REPO_ROOT / "speedmod" / "tools" / "build_all.py")], check=True)

    ico_path = make_toolkit_icon(UI_DIR / "assets" / "toolkit.ico")

    web_dir = UI_DIR / "web"
    pc_js = REPO_ROOT / "speedmod" / "dist" / "pc" / "speedmod.js"
    speed_tools = REPO_ROOT / "speedmod" / "tools"
    direct_launch_py = REPO_ROOT / "tools" / "direct_launch.py"

    assert (web_dir / "index.html").is_file(), f"Missing web UI directory: {web_dir}"
    assert pc_js.is_file(), f"Missing PC speedmod.js bundle: {pc_js}"

    sep = ";"
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--noconsole",
        "--name",
        "ChaosZeroToolkit",
        "--icon",
        str(ico_path),
        "--distpath",
        str(DIST_OUT),
        "--workpath",
        str(BUILD_WORK / "work"),
        "--specpath",
        str(BUILD_WORK),
        "--paths",
        str(UI_DIR),
        "--paths",
        str(speed_tools),
        "--paths",
        str(REPO_ROOT / "tools"),
        "--collect-all",
        "webview",
        "--collect-all",
        "pythonnet",
        "--collect-all",
        "clr_loader",
        "--add-data",
        f"{web_dir}{sep}toolkit_web",
        "--add-data",
        f"{ico_path}{sep}bundled_assets",
        "--add-data",
        f"{pc_js}{sep}bundled_assets/pc",
        "--add-data",
        f"{speed_tools / 'patch_pc_exe.py'}{sep}bundled_tools",
        "--add-data",
        f"{speed_tools / 'patch_init_boot_jbin.py'}{sep}bundled_tools",
        "--add-data",
        f"{speed_tools / 'plpck_tool.py'}{sep}bundled_tools",
        "--add-data",
        f"{direct_launch_py}{sep}bundled_tools",
        "--hidden-import",
        "clr",
        "--hidden-import",
        "pefile",
        "--hidden-import",
        "win32file",
        "--hidden-import",
        "win32pipe",
        "--hidden-import",
        "win32security",
        "--hidden-import",
        "pywintypes",
        "--hidden-import",
        "cryptography",
        "--hidden-import",
        "cryptography.hazmat.primitives.padding",
        "--hidden-import",
        "cryptography.hazmat.primitives.serialization",
        "--hidden-import",
        "cryptography.hazmat.primitives.asymmetric.padding",
        "--hidden-import",
        "cryptography.hazmat.primitives.ciphers",
        "--hidden-import",
        "patch_pc_exe",
        "--hidden-import",
        "patch_init_boot_jbin",
        "--hidden-import",
        "plpck_tool",
        "--hidden-import",
        "direct_launch",
        str(UI_DIR / "app.py"),
    ]

    print("[BUILD] Running PyInstaller...", flush=True)
    subprocess.run(cmd, check=True)

    exe_out = DIST_OUT / "ChaosZeroToolkit.exe"
    assert exe_out.is_file(), f"Expected {exe_out} not found!"
    print(f"[OK] Built standalone GUI executable: {exe_out} ({exe_out.stat().st_size / (1024 * 1024):.2f} MB)")


if __name__ == "__main__":
    main()
