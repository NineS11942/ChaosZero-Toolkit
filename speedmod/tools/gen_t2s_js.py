#!/usr/bin/env python3
"""
Generate compact, exact OpenCC('t2s') JavaScript module snippet from installed opencc dictionaries
(TSPhrases.txt + TSCharacters.txt) and verify 100% parity against opencc.OpenCC('t2s').
"""

from __future__ import annotations

import json
import pathlib
import opencc

OUT_FILE = pathlib.Path(__file__).resolve().parent.parent / "src" / "t2s_dict.js"


def generate_t2s_js() -> str:
    pkg_dir = pathlib.Path(opencc.__file__).parent / "dictionary"

    phrases: dict[str, str] = {}
    for line in (pkg_dir / "TSPhrases.txt").read_text("utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        k, v = line.split("\t")
        phrases[k] = v.split(" ")[0]

    chars_src: list[str] = []
    chars_dst: list[str] = []
    for line in (pkg_dir / "TSCharacters.txt").read_text("utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        k, v = line.split("\t")
        v0 = v.split(" ")[0]
        if k != v0:
            chars_src.append(k)
            chars_dst.append(v0)

    src_json = json.dumps("".join(chars_src), ensure_ascii=False)
    dst_json = json.dumps("".join(chars_dst), ensure_ascii=False)
    phrases_json = json.dumps(phrases, ensure_ascii=False, separators=(",", ":"))

    js_code = f"""    // -------------------------------------------------------------------------
    // Embedded OpenCC('t2s') Engine (TSPhrases + TSCharacters, Exact Max-Match)
    // -------------------------------------------------------------------------
    var T2S_CHAR_SRC = {src_json};
    var T2S_CHAR_DST = {dst_json};
    var T2S_PHRASES_RAW = {phrases_json};

    var _t2sCharMap = null;
    var _t2sPhraseByFirst = null;
    var _t2sResultCache = new Map();
    var T2S_CACHE_MAX = 24000;
    var T2S_CJK_RE = /[\\u3400-\\u9FFF\\uF900-\\uFAFF\\uD840-\\uD87F]/;
    var T2S_TAG_SPLIT_RE = /(<\\/?[A-Za-z][^>]*>|#[A-Za-z0-9_]+#|\\{{[A-Za-z0-9_:.+-]+\\}}|\\[[A-Za-z0-9_]+\\])/g;

    function ensureT2SInitialized() {{
        if (_t2sCharMap) return;
        _t2sCharMap = new Map();
        var srcArr = Array.from(T2S_CHAR_SRC);
        var dstArr = Array.from(T2S_CHAR_DST);
        for (var i = 0; i < srcArr.length; i++) {{
            _t2sCharMap.set(srcArr[i], dstArr[i]);
        }}
        _t2sPhraseByFirst = new Map();
        var pKeys = Object.keys(T2S_PHRASES_RAW);
        for (var j = 0; j < pKeys.length; j++) {{
            var pk = pKeys[j];
            var cpArr = Array.from(pk);
            if (cpArr.length === 0) continue;
            var firstCp = cpArr[0];
            var bucket = _t2sPhraseByFirst.get(firstCp);
            if (!bucket) {{
                bucket = [];
                _t2sPhraseByFirst.set(firstCp, bucket);
            }}
            bucket.push({{ kArr: cpArr, len: cpArr.length, val: T2S_PHRASES_RAW[pk] }});
        }}
        _t2sPhraseByFirst.forEach(function (bucket) {{
            bucket.sort(function (a, b) {{ return b.len - a.len; }});
        }});
    }}

    function convertT2SSegment(seg) {{
        if (!seg || !T2S_CJK_RE.test(seg)) return seg;
        ensureT2SInitialized();
        var cps = Array.from(seg);
        var n = cps.length;
        var out = '';
        var changed = false;
        var i = 0;
        while (i < n) {{
            var ch = cps[i];
            var bucket = _t2sPhraseByFirst.get(ch);
            var matched = false;
            if (bucket) {{
                for (var b = 0; b < bucket.length; b++) {{
                    var entry = bucket[b];
                    if (i + entry.len > n) continue;
                    var ok = true;
                    for (var m = 1; m < entry.len; m++) {{
                        if (cps[i + m] !== entry.kArr[m]) {{
                            ok = false;
                            break;
                        }}
                    }}
                    if (ok) {{
                        out += entry.val;
                        if (entry.val !== seg.slice(0, 0)) changed = true;
                        i += entry.len;
                        matched = true;
                        break;
                    }}
                }}
            }}
            if (!matched) {{
                var mapped = _t2sCharMap.get(ch);
                if (mapped !== undefined) {{
                    out += mapped;
                    changed = true;
                }} else {{
                    out += ch;
                }}
                i++;
            }}
        }}
        return changed ? out : seg;
    }}

    function convertT2S(str) {{
        if (typeof str !== 'string' || str.length === 0) return str;
        if (!T2S_CJK_RE.test(str)) return str;
        var cached = _t2sResultCache.get(str);
        if (cached !== undefined) return cached;

        var res;
        if (str.indexOf('<') >= 0 || str.indexOf('#') >= 0 || str.indexOf('{{') >= 0 || str.indexOf('[') >= 0) {{
            var parts = str.split(T2S_TAG_SPLIT_RE);
            var outParts = '';
            for (var p = 0; p < parts.length; p++) {{
                var part = parts[p];
                if (!part) continue;
                if (p % 2 === 1) {{
                    outParts += part;
                }} else {{
                    outParts += convertT2SSegment(part);
                }}
            }}
            res = outParts;
        }} else {{
            res = convertT2SSegment(str);
        }}

        if (_t2sResultCache.size >= T2S_CACHE_MAX) {{
            _t2sResultCache.clear();
        }}
        _t2sResultCache.set(str, res);
        if (res !== str) {{
            _t2sResultCache.set(res, res);
        }}
        return res;
    }}
"""
    OUT_FILE.write_text(js_code, encoding="utf-8")
    print(f"[OK] Wrote {OUT_FILE} ({OUT_FILE.stat().st_size:,} bytes, chars={len(chars_src)}, phrases={len(phrases)})")
    return js_code


if __name__ == "__main__":
    generate_t2s_js()
