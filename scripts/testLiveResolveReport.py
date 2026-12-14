"""
Offline tests for scripts/runLiveResolveFull8Validation.py (no DaVinci Resolve needed):
PNG decoder (all five filters, Pillow and pure-Python paths), ResolveDebug.txt scanner, timecode carry,
PASS / FAIL / NOT TESTED verdict and Markdown rendering. Run: python scripts/testLiveResolveReport.py
"""

import importlib.util
import os
import struct
import sys
import tempfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("live", os.path.join(HERE, "runLiveResolveFull8Validation.py"))
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)

passed = failed = 0


def check(cond, msg):
    global passed, failed
    if cond:
        passed += 1
        print(f"  PASS  {msg}")
    else:
        failed += 1
        print(f"  FAIL  {msg}")


# ---- PNG with every scanline filter ---------------------------------------------------------------------------------
def encode_png(path, w, h, pixels, bpp, filters):
    """pixels: bytes of w*h*bpp; filters: per-row filter type (cycled). Writes an 8-bit RGB (bpp 3) / RGBA (bpp 4) PNG."""
    stride = w * bpp
    raw = bytearray()
    prev = bytes(stride)
    for y in range(h):
        row = pixels[y * stride : (y + 1) * stride]
        ft = filters[y % len(filters)]
        out = bytearray()
        for i in range(stride):
            a = row[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if ft == 0:
                pred = 0
            elif ft == 1:
                pred = a
            elif ft == 2:
                pred = b
            elif ft == 3:
                pred = (a + b) >> 1
            else:
                pred = live._paeth(a, b, c)
            out.append((row[i] - pred) & 0xFF)
        raw.append(ft)
        raw.extend(out)
        prev = row

    def chunk(ty, data):
        return struct.pack(">I", len(data)) + ty + data + struct.pack(">I", zlib.crc32(ty + data) & 0xFFFFFFFF)

    ct = 2 if bpp == 3 else 6
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, ct, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b"")
    open(path, "wb").write(png)


def test_png():
    print("PNG decoder")
    w, h = 13, 9
    rgb = bytes((x * 19 + y * 7 + c * 61 + (x * y) % 11) & 0xFF for y in range(h) for x in range(w) for c in range(3))
    rgba = bytearray()
    for i in range(w * h):
        rgba += rgb[i * 3 : i * 3 + 3] + b"\xff"
    with tempfile.TemporaryDirectory() as td:
        p3 = os.path.join(td, "rgb.png")
        p4 = os.path.join(td, "rgba.png")
        encode_png(p3, w, h, rgb, 3, [0, 1, 2, 3, 4])
        encode_png(p4, w, h, bytes(rgba), 4, [4, 3, 2, 1, 0])
        saved = sys.modules.get("PIL")
        sys.modules["PIL"] = None  # force the pure-Python decoder
        try:
            _, _, _, got3 = live.read_png_rgb(p3)
            _, _, _, got4 = live.read_png_rgb(p4)
        finally:
            if saved is None:
                del sys.modules["PIL"]
            else:
                sys.modules["PIL"] = saved
        check(got3 == rgb, "pure-Python decoder: RGB with filters 0,1,2,3,4 (Paeth/average included)")
        check(got4 == rgb, "pure-Python decoder: RGBA drops alpha, filters 4,3,2,1,0")
        try:
            import PIL  # noqa: F401

            _, _, _, fast = live.read_png_rgb(p3)
            check(fast == rgb, "Pillow fast path returns the same pixels")
        except ImportError:
            print("  (Pillow not installed: fast path not exercised)")
    d = live.diff_rgb(b"\x00\x10\x20\x30", b"\x00\x10\x20\x40")
    check(d["max_diff"] == round(16 / 255, 5) and d["pct_changed"] == 25.0, "diff_rgb max diff and % changed")
    check(live.diff_rgb(b"\x00", b"\x00\x00")["mae"] == -1.0, "diff_rgb flags a size mismatch")


# ---- ResolveDebug.txt scanner ---------------------------------------------------------------------------------------
LOG_HEAD = (
    "[0x1] | Main | INFO  | 2026-12-14 12:00:00,000 | Running DaVinci Resolve\n"
    "[0x1] | SyManager.DeckLink | ERROR | 2026-12-14 12:00:01,000 | Failed to create instance.\n"
)
LOG_RUN = (
    "[0x2] | OpenFX | INFO  | 2026-12-14 12:10:00,000 | OFX: loading com.gradesplit.film.engine\n"
    "[0x2] | SyManager | WARN  | 2026-12-14 12:10:01,000 | SyOFXPanelMaster :: Non-matching update com.gradesplit.film.engine:x\n"
    "[0x2] | SyManager.DeckLink | ERROR | 2026-12-14 12:10:02,000 | Failed to initialize DeckLink for input.\n"
    "[0x3] | SyManager.Gallery | ERROR | 2026-12-14 12:10:03,000 | Error detected while performing <Export Still>: Failed to retrieve still\n"
    "[0x3] | OpenFX | ERROR | 2026-12-14 12:10:04,000 | Plugin crashed in render\n"
    "[0x3] | IO | ERROR | 2026-12-14 12:10:05,000 | Failed to read image file C:\\gradesplit\\g.drx\n"
    "[0x3] | IO | ERROR | 2026-12-14 12:10:06,000 | Dolby Vision capable display not found.\n"
    "continuation line without structure\n"
)


def test_log():
    print("ResolveDebug.txt scanner")
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "ResolveDebug.txt")
        open(p, "w", encoding="utf-8").write(LOG_HEAD)
        offset = live.log_size(p)
        with open(p, "a", encoding="utf-8") as fp:
            fp.write(LOG_RUN)
        r = live.scan_debug_log(p, offset)
        check(r["available"] and len(r["errors"]) == 2, "only NEW non-benign errors count (Export Still + OpenFX error)")
        check(len(r["plugin_errors"]) == 1, "an OpenFX-module ERROR is plugin-related and never benign")
        check(r["benign_ignored"] == {"no DeckLink hardware/drivers installed": 1, "Resolve probes the .drx grade file as an image on Apply/ExportStills": 1, "no Dolby Vision display attached": 1}, "known noise (DeckLink, .drx probe, Dolby Vision) is listed, not hidden")
        check(len(r["plugin_warnings"]) == 1 and r["plugin_loaded_in_window"], "plugin WARN is informational; load line detected")
        old = live.scan_debug_log(p, 0)
        check(len(old["benign_ignored"]) == 3 and sum(old["benign_ignored"].values()) == 4, "offset 0 scans the whole file")
        open(p, "w", encoding="utf-8").write(LOG_HEAD)  # Resolve restarted: file smaller than the saved offset
        rot = live.scan_debug_log(p, offset + 5000)
        check(rot["available"] and rot["bytes_scanned"] == os.path.getsize(p), "rotated/truncated log is read from the start")
        clean = live.scan_debug_log(p, os.path.getsize(p))
        check(clean["available"] and not clean["errors"] and clean["bytes_scanned"] == 0, "no new lines -> zero errors")
    check(live.scan_debug_log(os.path.join(tempfile.gettempdir(), "nope_ResolveDebug.txt"), 0)["available"] is False, "missing file -> not available")


# ---- timecode, verdict, markdown ------------------------------------------------------------------------------------
def test_report():
    print("Timecode, verdict and report")
    check(live.next_timecode("01:00:00:23") == "01:00:01:00", "next frame carries into seconds")
    check(live.next_timecode("01:00:59:23") == "01:01:00:00", "next frame carries into minutes")
    check(live.next_timecode("00:59:59:23") == "01:00:00:00", "next frame carries into hours")

    c = live.Checks()
    for cid, _ in live.CHECK_DEFS:
        c.record(cid, "PASS", "ok")
    check(c.verdict() == ("PASS", 0), "all PASS -> verdict PASS, exit 0")
    c.record("render_6k", "NOT TESTED", "no timeline")
    check(c.verdict() == ("INCOMPLETE", 2), "NOT TESTED without FAIL -> INCOMPLETE, exit 2")
    c.record("render_4k", "FAIL", "timed out")
    check(c.verdict() == ("FAIL", 1), "any FAIL -> FAIL, exit 1")
    check(live.Checks().verdict() == ("INCOMPLETE", 2) and all(r[2] == "NOT TESTED" for r in live.Checks().rows()),
          "unrecorded checks default to NOT TESTED")
    c.fail_unrecorded(["render_4k", "api"], "x")
    check(c.results["render_4k"]["status"] == "FAIL" and c.results["render_4k"]["detail"] == "timed out", "fail_unrecorded never overwrites a recorded result")

    renders = {"render_1080p": {"ok": True, "resolution": "1920x1080", "frames": 120, "codec": "mp4/H264_NVIDIA", "elapsed_sec": 4.2,
                                 "fps": 28.6, "ms_per_frame": 35.0, "gpu_avg_pct": 71.0, "gpu_peak_pct": 99.0, "vram_peak_mib": 3100.0, "temp_peak_c": 64.0}}
    log = {"available": True, "path": "x", "bytes_scanned": 10, "errors": [], "plugin_errors": [], "plugin_warnings": [],
           "benign_ignored": {"no DeckLink hardware/drivers installed": 2}, "plugin_loaded_in_window": True}
    md = live.render_markdown({"date": "d", "resolve_version": "21.2"}, c, {"graded vs bypassed": {"mae": 0.1, "max_diff": 0.5, "pct_changed": 90.0}}, renders, log)
    check("**Verdict: FAIL**" in md and "| **NOT TESTED** |" in md.replace("| **NOT TESTED** | no timeline", "| **NOT TESTED** |"), "markdown shows verdict and NOT TESTED rows")
    check("| 1920x1080 | 120 |" in md and "| 4K UHD | - |" in md and "| 6K | - |" in md, "render table: measured 1080p row, unmeasured 4K and 6K marked NOT TESTED")
    check("2 x no DeckLink hardware/drivers installed" in md, "benign log noise is printed in the report")


if __name__ == "__main__":
    test_png()
    test_log()
    test_report()
    print(f"\nSUMMARY: {passed} passed, {failed} failed.")
    sys.exit(1 if failed else 0)
