#!/usr/bin/env python3
"""
Build PC distribution for ChaosZero Toolkit (SpeedMod + Animation Skip + OpenCC Auto-T2S).

Output:
  - speedmod/dist/pc/speedmod.js
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SRC_CORE = ROOT_DIR / "src" / "speedmod_core.js"
SRC_T2S_DICT = ROOT_DIR / "src" / "t2s_dict.js"
DIST_PC = ROOT_DIR / "dist" / "pc"

NODE_BIN = shutil.which("node") or str(Path(r"C:\Program Files\nodejs\node.exe"))


def check_js_syntax(js_path: Path) -> None:
    if not NODE_BIN or not Path(NODE_BIN).exists():
        return
    res = subprocess.run([str(NODE_BIN), "--check", str(js_path)], capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Syntax check failed for {js_path}:\n{res.stderr}")


def main() -> None:
    if not SRC_T2S_DICT.exists():
        from gen_t2s_js import generate_t2s_js

        generate_t2s_js()

    t2s_js = SRC_T2S_DICT.read_text("utf-8")
    core_js_tpl = SRC_CORE.read_text("utf-8")
    assert "/* __INJECT_T2S_DICT__ */" in core_js_tpl, "Missing /* __INJECT_T2S_DICT__ */ placeholder in speedmod_core.js"
    pc_js = core_js_tpl.replace("/* __INJECT_T2S_DICT__ */", t2s_js, 1)

    DIST_PC.mkdir(parents=True, exist_ok=True)
    pc_js_path = DIST_PC / "speedmod.js"
    pc_js_path.write_text(pc_js, encoding="utf-8")
    check_js_syntax(pc_js_path)

    print(f"[OK] Built PC speedmod.js: {pc_js_path} ({pc_js_path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
