#!/usr/bin/env python3
"""
Patch `boot.js.bin` inside `init.jbin` (V8 12.4.254.21 x64, no pointer compression)
to execute plain-text `<bin_dir>/speedmod.js` via:
    const _fu = cc.FileUtils.getInstance();
    const _path = _fu.getDefaultResourceRootPath().concat("speedmod.js");
    const _src = _fu.getStringFromFile(_path);
    if (_src) global.Function(_src).call(global);
Uses zero new feedback slots (`Runtime::kGetProperty` + `Runtime::kCall`).
"""

from __future__ import annotations

import struct
from pathlib import Path

ORIG_BOOT_BIN = Path(__file__).resolve().parent.parent / "build" / "boot.orig.js.bin"

# Ignition registers in frame_size=64 (r0=-7 is generator; use r2..r7 = -9..-14):
R2 = 0xF7  # -9
R3 = 0xF6  # -10
R4 = 0xF5  # -11
R5 = 0xF4  # -12
R6 = 0xF3  # -13
R7 = 0xF2  # -14

STAR1 = 0xC8
STAR2 = 0xC7
STAR3 = 0xC6
STAR4 = 0xC5
STAR5 = 0xC4
STAR6 = 0xC3
STAR7 = 0xC2

RUNTIME_CALL = 108          # Runtime::kCall(target, receiver, ...args)
RUNTIME_GET_PROPERTY = 258  # Runtime::kGetProperty(obj, key)


def enc_u30(val: int) -> bytes:
    if val < (1 << 6):
        return struct.pack("<B", (val << 2) | 0)
    if val < (1 << 14):
        return struct.pack("<H", (val << 2) | 1)
    if val < (1 << 22):
        v = (val << 2) | 2
        return bytes([v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF])
    v = (val << 2) | 3
    return struct.pack("<I", v)


def serialize_seq_one_byte_string(s: str) -> bytes:
    """Serialize V8 SeqOneByteString (kOld=0x01, root 17=0x51, kEmptyHashField=3)."""
    raw_chars = s.encode("latin-1")
    char_slots = (len(raw_chars) + 7) // 8
    size_in_tagged = 2 + char_slots
    n_raw_slots = 1 + char_slots
    padded_chars = raw_chars.ljust(char_slots * 8, b"\x00")

    out = bytearray()
    out.append(0x01)          # kNewObject(SnapshotSpace::kOld)
    out.extend(enc_u30(size_in_tagged))
    out.append(0x40 + 17)     # kRootArrayConstants(seq_one_byte_string_map = 17)
    if n_raw_slots <= 32:
        out.append(0x60 + n_raw_slots - 1)
    else:
        out.append(0x10)
        out.extend(enc_u30(n_raw_slots))
    out.extend(struct.pack("<II", 3, len(raw_chars)))
    out.extend(padded_chars)
    return bytes(out)


def build_loader_bytecode(cp_base: int) -> tuple[bytes, list[str]]:
    extra_strings = [
        "FileUtils",            # cp_base + 0 (23)
        "getInstance",          # cp_base + 1 (24)
        "getWritablePath",      # cp_base + 2 (25)
        "concat",               # cp_base + 3 (26)
        "/../../speedmod.js",   # cp_base + 4 (27)
        "/speedmod.js",         # cp_base + 5 (28)
        "getStringFromFile",    # cp_base + 6 (29)
        "Function",             # cp_base + 7 (30)
    ]
    I_FU = cp_base + 0
    I_GI = cp_base + 1
    I_WP = cp_base + 2
    I_CONCAT = cp_base + 3
    I_BIN_REL = cp_base + 4
    I_APP_REL = cp_base + 5
    I_GS = cp_base + 6
    I_FN = cp_base + 7

    bc = bytearray()

    def emit_lda_const(idx: int):
        bc.extend([0x13, idx])

    def emit_mov(src: int, dst: int):
        bc.extend([0x19, src, dst])

    def emit_call_runtime(rt_id: int, first_reg: int, count: int):
        bc.append(0x68)
        bc.extend(struct.pack("<H", rt_id))
        bc.extend([first_reg, count])

    # r7 = global (cp[3], slot 0)
    bc.extend([0x21, 3, 0])
    bc.append(STAR7)

    # r5 = cc (cp[5], slot 4)
    bc.extend([0x21, 5, 4])
    bc.append(STAR5)

    # if (!cc) jump end
    j1_pos = len(bc)
    bc.extend([0x9C, 0])

    # r5 = cc.FileUtils
    emit_mov(R5, R2)
    emit_lda_const(I_FU)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR5)

    # r5 = FileUtils.getInstance()
    emit_mov(R5, R2)
    emit_lda_const(I_GI)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R5, R3)
    emit_call_runtime(RUNTIME_CALL, R2, 2)
    bc.append(STAR5)  # r5 = fu

    # r6 = fu.getWritablePath()
    emit_mov(R5, R2)
    emit_lda_const(I_WP)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R5, R3)
    emit_call_runtime(RUNTIME_CALL, R2, 2)
    bc.append(STAR6)  # r6 = wp

    # r4 = wp.concat("/../../speedmod.js")
    emit_mov(R6, R2)
    emit_lda_const(I_CONCAT)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R6, R3)
    emit_lda_const(I_BIN_REL)
    bc.append(STAR4)
    emit_call_runtime(RUNTIME_CALL, R2, 3)
    bc.append(STAR4)  # r4 = binPath

    # r4 = fu.getStringFromFile(binPath)
    emit_mov(R5, R2)
    emit_lda_const(I_GS)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R5, R3)
    emit_call_runtime(RUNTIME_CALL, R2, 3)
    bc.append(STAR4)  # r4 = src

    # if (src) jump have_src (0x9B = JumpIfToBooleanTrue)
    j_have_pos = len(bc)
    bc.extend([0x9B, 0])

    # fallback: r4 = wp.concat("/speedmod.js")
    emit_mov(R6, R2)
    emit_lda_const(I_CONCAT)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R6, R3)
    emit_lda_const(I_APP_REL)
    bc.append(STAR4)
    emit_call_runtime(RUNTIME_CALL, R2, 3)
    bc.append(STAR4)  # r4 = appPath

    # r4 = fu.getStringFromFile(appPath)
    emit_mov(R5, R2)
    emit_lda_const(I_GS)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    emit_mov(R5, R3)
    emit_call_runtime(RUNTIME_CALL, R2, 3)
    bc.append(STAR4)  # r4 = src

    have_src_pos = len(bc)
    bc[j_have_pos + 1] = have_src_pos - j_have_pos

    # if (!src) jump end
    j2_pos = len(bc)
    bc.extend([0x9C, 0])

    # r2 = global.Function(src)
    emit_mov(R7, R2)
    emit_lda_const(I_FN)
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_GET_PROPERTY, R2, 2)
    bc.append(STAR2)
    bc.append(0x0E)  # LdaUndefined
    bc.append(STAR3)
    emit_call_runtime(RUNTIME_CALL, R2, 3)
    bc.append(STAR2)

    # fn.call(global)
    emit_mov(R7, R3)
    emit_call_runtime(RUNTIME_CALL, R2, 2)

    end_pos = len(bc)
    assert end_pos - j1_pos < 256, f"Jump offset overflow: {end_pos - j1_pos}"
    bc[j1_pos + 1] = end_pos - j1_pos
    bc[j2_pos + 1] = end_pos - j2_pos

    return bytes(bc), extra_strings


def build_patched_boot_blob(orig_path: Path = ORIG_BOOT_BIN) -> bytes:
    raw = orig_path.read_bytes()
    header = bytearray(raw[:32])
    payload = raw[32:]

    assert payload[3:8] == bytes.fromhex("037407b460"), f"Unexpected BCA header: {payload[3:8].hex()}"
    assert payload[116:122] == bytes.fromhex("036407710163"), f"Unexpected CP header: {payload[116:122].hex()}"
    assert payload[2030] == 0x76, f"Unexpected BCA raw tag: 0x{payload[2030]:02x}"
    assert payload[2211:2213] == bytes.fromhex("c8ae"), f"Expected Star1+Return at 2211, got {payload[2211:2213].hex()}"

    orig_bc_before_ret = payload[2047:2211]
    injected_bc, extra_strings = build_loader_bytecode(cp_base=23)

    new_bc = orig_bc_before_ret + bytes([STAR1]) + injected_bc + bytes([0x0E, STAR1, 0xAE])
    new_bc_len = len(new_bc)
    new_bc_slots = (new_bc_len + 7) // 8
    new_bc_padded = new_bc.ljust(new_bc_slots * 8, b"\x00")

    new_bca_size_tagged = 8 + new_bc_slots
    new_bca_raw_slots = 2 + new_bc_slots
    bca_header_16 = payload[2031:2047]

    if new_bca_raw_slots <= 32:
        bca_raw_prefix = bytes([0x60 + new_bca_raw_slots - 1])
    else:
        bca_raw_prefix = b"\x10" + enc_u30(new_bca_raw_slots)

    new_cp_len = 23 + len(extra_strings)
    new_cp_size_tagged = 2 + new_cp_len
    serialized_extra_strings = b"".join(serialize_seq_one_byte_string(s) for s in extra_strings)

    new_payload = bytearray()
    new_payload.extend(payload[0:4])
    new_payload.extend(enc_u30(new_bca_size_tagged))
    new_payload.extend(payload[5:8])
    new_payload.extend(struct.pack("<II", 0, new_bc_len))
    new_payload.extend(payload[16:117])
    new_payload.extend(enc_u30(new_cp_size_tagged))
    new_payload.extend(payload[118:122])
    new_payload.extend(struct.pack("<II", 0, new_cp_len))
    new_payload.extend(payload[130:2030])
    new_payload.extend(serialized_extra_strings)
    new_payload.extend(bca_raw_prefix)
    new_payload.extend(bca_header_16)
    new_payload.extend(new_bc_padded)
    new_payload.extend(payload[2215:2282])

    while len(new_payload) % 8 != 0:
        new_payload.append(0x0A)

    struct.pack_into("<I", header, 20, len(new_payload))
    struct.pack_into("<I", header, 24, 0)
    return bytes(header) + bytes(new_payload)


if __name__ == "__main__":
    out_path = Path(__file__).resolve().parent.parent / "build" / "boot.patched.js.bin"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    blob = build_patched_boot_blob()
    out_path.write_bytes(blob)
    print(f"Wrote {out_path} ({len(blob)} bytes)")
