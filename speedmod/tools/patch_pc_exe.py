#!/usr/bin/env python3
"""
Route B In-Place Embedded `init.jbin` (`boot.js`) Patcher for `ssr-stove-shield.exe`.

Key Uncheater (`ucldr`) requirement verified against working `ssr-stove-shield_embedded_patch.exe`:
- ZERO bytes outside `RES (242, 241, 1033)` payload `[res_off : res_off + orig_res_size]` may change!
- Uses `pre/dummy_padding.bin` (`ZIP_STORED`) so the rebuilt `XOR 0x5A` ZIP matches `orig_res_size`
  (`57,222,612` bytes) to the exact single byte — leaving PE headers, `CheckSum`, `Security Directory`,
  `.rsrc` directory entries, and `.reloc` 100% untouched!
"""

from __future__ import annotations

import argparse
import io
import os
import shutil
import struct
import sys
import zipfile
from pathlib import Path

import pefile

TOOLS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_DIR))
from patch_init_boot_jbin import build_patched_boot_blob
from plpck_tool import build_plpck, parse_plpck_dict

DEFAULT_GAME_BIN = Path(r"C:\Games\ChaosZeroNightmare\bin")
LOCAL_BACKUP_DIR = TOOLS_DIR.parent / "backup"


def xor_5a(buf: bytes) -> bytes:
    tbl = bytes(i ^ 0x5A for i in range(256))
    return buf.translate(tbl)


SCBZ_MAGIC = b"SCBZ\x5a"
SCBZ_HDR_LEN = 9


def find_res_242_entry(exe_bytes: bytes) -> tuple[int, int, int]:
    pe = pefile.PE(data=exe_bytes, fast_load=True)
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"]])
    try:
        for rt in pe.DIRECTORY_ENTRY_RESOURCE.entries:
            if rt.id == 242:
                for rn in rt.directory.entries:
                    if rn.id == 241:
                        for rl in rn.directory.entries:
                            d = rl.data.struct
                            return d.get_file_offset(), pe.get_offset_from_rva(d.OffsetToData), d.Size
    finally:
        pe.close()
    raise RuntimeError("Resource (242, 241, 1033) not found in PE")


def is_exe_vanilla(exe_bytes: bytes, payload_off: int, payload_sz: int) -> bool:
    hdr = exe_bytes[payload_off : payload_off + SCBZ_HDR_LEN]
    if hdr[:5] != SCBZ_MAGIC:
        return False
    zbytes = xor_5a(exe_bytes[payload_off + SCBZ_HDR_LEN : payload_off + payload_sz])
    try:
        with zipfile.ZipFile(io.BytesIO(zbytes), "r") as zf:
            if "pre/dummy_padding.bin" in zf.namelist():
                return False
            if zf.testzip() is not None:
                return False
            init_jbin = zf.read("pre/bin/x86_64/init.jbin")
    except zipfile.BadZipFile:
        return False
    if len(init_jbin) == 0:
        return False
    _, _, _, entries = parse_plpck_dict(init_jbin)
    _, boot_val, _, _ = entries["boot.js"]
    return b"speedmod.js" not in boot_val


def _assemble_zip(entries_list: list[tuple[zipfile.ZipInfo, bytes]], pad_len: int | None) -> bytes:
    out_bio = io.BytesIO()
    with zipfile.ZipFile(out_bio, "w", compression=zipfile.ZIP_STORED) as zout:
        for orig_zi, raw_entry in entries_list:
            new_zi = zipfile.ZipInfo(filename=orig_zi.filename, date_time=orig_zi.date_time)
            new_zi.compress_type = zipfile.ZIP_STORED
            new_zi.create_system = orig_zi.create_system
            new_zi.create_version = orig_zi.create_version
            new_zi.extract_version = orig_zi.extract_version
            new_zi.flag_bits = orig_zi.flag_bits
            new_zi.external_attr = orig_zi.external_attr
            new_zi.internal_attr = orig_zi.internal_attr
            zout.writestr(new_zi, raw_entry)
        if pad_len is not None:
            pad_zi = zipfile.ZipInfo(filename="pre/dummy_padding.bin", date_time=(2026, 1, 1, 0, 0, 0))
            pad_zi.compress_type = zipfile.ZIP_STORED
            zout.writestr(pad_zi, b"\x00" * pad_len)
    return out_bio.getvalue()


def build_exact_size_patched_zip(orig_zip_bytes: bytes, boot_patched_blob: bytes, target_size: int) -> bytes:
    entries_list: list[tuple[zipfile.ZipInfo, bytes]] = []
    with zipfile.ZipFile(io.BytesIO(orig_zip_bytes), "r") as zin:
        for zi in zin.infolist():
            if zi.filename == "pre/dummy_padding.bin":
                continue
            raw_entry = zin.read(zi.filename)
            if zi.filename == "pre/bin/x86_64/init.jbin":
                h38, v5, hc, entries = parse_plpck_dict(raw_entry)
                flags, _, meta, has_null = entries["boot.js"]
                entries["boot.js"] = (flags, boot_patched_blob, meta, has_null)
                raw_entry = build_plpck(h38, v5, hc, entries)
            elif zi.filename == "pre/bin/arm64l/init.jbin":
                # Valid minimal PLPcK on unused Android ARM64L slot to create padding headroom
                h38, v5, hc, entries = parse_plpck_dict(raw_entry)
                minimal = {k: v for k, v in entries.items() if k in ("@gitsha", "cheat.js")}
                # Keep entry_count header field accurate at offset 17
                h38_arr = bytearray(h38)
                h38_arr[17:21] = len(minimal).to_bytes(4, "little")
                raw_entry = build_plpck(bytes(h38_arr), v5, hc, minimal)
            entries_list.append((zi, raw_entry))

    probe_0 = _assemble_zip(entries_list, pad_len=0)
    pad_needed = target_size - len(probe_0)
    if pad_needed < 0:
        raise RuntimeError(f"Base ZIP with 0-byte pad ({len(probe_0)}) exceeds target_size ({target_size})!")
    final_zip = _assemble_zip(entries_list, pad_len=pad_needed)
    assert len(final_zip) == target_size, f"Size mismatch: {len(final_zip)} != {target_size}"
    return final_zip


def install_patch(game_bin: Path, speedmod_js_src: Path | None = None) -> None:
    exe_path = game_bin / "ssr-stove-shield.exe"
    exe_orig_in_bin = game_bin / "ssr-stove-shield.exe.orig"
    LOCAL_BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    exe_orig_local = LOCAL_BACKUP_DIR / "ssr-stove-shield.exe.orig"

    if exe_orig_in_bin.exists():
        src_bytes = exe_orig_in_bin.read_bytes()
        print(f"[INFO] Reading clean vanilla base from {exe_orig_in_bin}")
        if not exe_orig_local.exists():
            shutil.copy2(exe_orig_in_bin, exe_orig_local)
    elif exe_orig_local.exists():
        src_bytes = exe_orig_local.read_bytes()
        print(f"[INFO] Reading clean vanilla base from {exe_orig_local}")
        shutil.copy2(exe_orig_local, exe_orig_in_bin)
    else:
        cur_bytes = exe_path.read_bytes()
        _, payload_off, payload_sz = find_res_242_entry(cur_bytes)
        if not is_exe_vanilla(cur_bytes, payload_off, payload_sz):
            raise RuntimeError("Target exe is already modified and no .orig backup was found!")
        print(f"[BACKUP] Saving clean vanilla backup ({len(cur_bytes):,} bytes)...")
        exe_orig_in_bin.write_bytes(cur_bytes)
        exe_orig_local.write_bytes(cur_bytes)
        src_bytes = cur_bytes

    _, res_off, orig_res_size = find_res_242_entry(src_bytes)
    orig_hdr = src_bytes[res_off : res_off + SCBZ_HDR_LEN]
    assert orig_hdr[:5] == SCBZ_MAGIC, f"Unexpected SCBZ header: {orig_hdr!r}"
    target_zip_size = orig_res_size - SCBZ_HDR_LEN
    assert struct.unpack("<I", orig_hdr[5:9])[0] == target_zip_size

    orig_zip = xor_5a(src_bytes[res_off + SCBZ_HDR_LEN : res_off + orig_res_size])
    with zipfile.ZipFile(io.BytesIO(orig_zip), "r") as zf:
        init_jbin = zf.read("pre/bin/x86_64/init.jbin")
    _, _, _, init_entries = parse_plpck_dict(init_jbin)
    latest_boot_path = TOOLS_DIR.parent / "build" / "boot.orig.js.bin"
    latest_boot_path.parent.mkdir(parents=True, exist_ok=True)
    latest_boot_path.write_bytes(init_entries["boot.js"][1])

    boot_patched = build_patched_boot_blob(latest_boot_path)
    new_zip = build_exact_size_patched_zip(orig_zip, boot_patched, target_zip_size)
    enc_payload = SCBZ_MAGIC + struct.pack("<I", len(new_zip)) + xor_5a(new_zip)
    assert len(enc_payload) == orig_res_size

    out_buf = bytearray(src_bytes)
    out_buf[res_off : res_off + orig_res_size] = enc_payload
    assert len(out_buf) == len(src_bytes)
    assert out_buf[:res_off] == src_bytes[:res_off]
    assert out_buf[res_off + orig_res_size :] == src_bytes[res_off + orig_res_size :]

    tmp_exe = game_bin / "ssr-stove-shield.exe.patching"
    tmp_exe.write_bytes(out_buf)
    os.replace(tmp_exe, exe_path)
    print(
        f"[OK] Patched {exe_path} in-place with ZERO header diffs! "
        f"(Exact RES 242 SCBZ+ZIP size preserved: {orig_res_size:,} bytes)"
    )

    if speedmod_js_src and speedmod_js_src.exists():
        dst_js = game_bin / "speedmod.js"
        shutil.copyfile(speedmod_js_src, dst_js)
        print(f"[OK] Deployed {dst_js} ({dst_js.stat().st_size:,} bytes)")


def uninstall_patch(game_bin: Path) -> None:
    exe_path = game_bin / "ssr-stove-shield.exe"
    exe_orig_in_bin = game_bin / "ssr-stove-shield.exe.orig"
    exe_orig_local = LOCAL_BACKUP_DIR / "ssr-stove-shield.exe.orig"
    src = exe_orig_in_bin if exe_orig_in_bin.exists() else exe_orig_local
    if not src.exists():
        raise FileNotFoundError("No .orig backup found to restore!")
    tmp = game_bin / "ssr-stove-shield.exe.restoring"
    shutil.copyfile(src, tmp)
    os.replace(tmp, exe_path)
    js_path = game_bin / "speedmod.js"
    if js_path.exists():
        js_path.unlink()
    print(f"[OK] Restored clean vanilla {exe_path} and removed speedmod.js")


def main() -> None:
    ap = argparse.ArgumentParser(description="Patch or restore Chaos Zero Nightmare PC exe (Route B)")
    ap.add_argument("action", choices=["install", "uninstall", "status"])
    ap.add_argument("--game-bin", type=Path, default=DEFAULT_GAME_BIN)
    ap.add_argument("--js", type=Path, default=TOOLS_DIR.parent / "dist" / "pc" / "speedmod.js")
    args = ap.parse_args()

    if args.action == "install":
        install_patch(args.game_bin, args.js if args.js.exists() else None)
    elif args.action == "uninstall":
        uninstall_patch(args.game_bin)
    elif args.action == "status":
        exe_path = args.game_bin / "ssr-stove-shield.exe"
        b = exe_path.read_bytes()
        _, off, sz = find_res_242_entry(b)
        vanilla = is_exe_vanilla(b, off, sz)
        print(
            f"exe={exe_path} ({len(b):,}B) | status={'VANILLA' if vanilla else 'PATCHED'} "
            f"| speedmod.js={(args.game_bin / 'speedmod.js').exists()}"
        )


if __name__ == "__main__":
    main()
