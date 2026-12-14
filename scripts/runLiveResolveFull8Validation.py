"""
GradeSplitFilm - Full 8-Module Live DaVinci Resolve Studio Validation (Apache-2.0)

Drives a running DaVinci Resolve Studio (scripting API) through the validation project and writes
  full8_resolve_report.md   PASS / FAIL / NOT TESTED table, real 1080p / 4K / 6K render metrics, ResolveDebug.txt verdict
  full8_resolve_report.json the same data, machine readable
Exit code: 0 = every check PASS, 1 = at least one FAIL, 2 = no FAIL but something NOT TESTED.

Checks (each one is recorded independently: a failing stage never hides the others):
  api               Resolve scripting API reachable, validation project and 1080p timeline found
  plugin_drx        exported DRX contains com.gradesplit.film.engine and its gsf_* parameters
  graded_vs_bypass  graded frame differs from the bypassed frame (the plugin really changes pixels)
  frame_temporal    frame N and N+1 differ (temporal grain / PCG32 animates)
  reload_exact      save + close + reload gives a pixel-identical frame
  apply_4k/apply_6k the Full-8 grade applies to the 4K UHD and 6K (6144x3456) timelines
  render_1080p/4k/6k real Delivery renders (120 / 120 / 60 frames) complete, with nvidia-smi telemetry
  resolve_debug     zero NEW errors in ResolveDebug.txt during the run (known hardware noise is listed, not hidden)

Env overrides: GSF_VALIDATION_OUT (output dir), RESOLVE_SCRIPT_MODULES, RESOLVE_LIBZSTD, RESOLVE_DEBUG_LOG.
"""

import os
import re
import sys
import glob
import json
import time
import zlib
import ctypes
import struct
import hashlib
import datetime
import threading
import traceback
import subprocess

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.environ.get("GSF_VALIDATION_OUT") or os.path.join(REPO_ROOT, "test_output", "resolve_ofx_val")
PROJECT_NAME = "GradeSplitFilm_OFX_Validation"
PLUGIN_ID = "com.gradesplit.film.engine"
RESOLVE_MODULES = os.environ.get(
    "RESOLVE_SCRIPT_MODULES",
    r"C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting\Modules",
)
LIBZSTD = os.environ.get(
    "RESOLVE_LIBZSTD", r"C:\Program Files\Blackmagic Design\DaVinci Resolve\PGTools\libzstd.dll"
)
DEBUG_LOG = os.environ.get("RESOLVE_DEBUG_LOG") or os.path.join(
    os.environ.get("APPDATA", ""), "Blackmagic Design", "DaVinci Resolve", "Support", "logs", "ResolveDebug.txt"
)
RENDER_TIMEOUT_SEC = 1200

# Ordered check registry: (id, label). Anything not recorded by the end is reported as NOT TESTED.
CHECK_DEFS = [
    ("api", "Resolve scripting API + validation project and timelines"),
    ("plugin_drx", "OFX plugin present in the exported DRX (plugin id + gsf_* parameters)"),
    ("graded_vs_bypass", "Graded frame differs from the bypassed frame (plugin changes pixels)"),
    ("frame_temporal", "Frame N and N+1 differ (temporal grain animates)"),
    ("apply_4k", "Full-8 grade applied to the 4K UHD timeline"),
    ("apply_6k", "Full-8 grade applied to the 6K (6144x3456) timeline"),
    ("reload_exact", "Save + close + reload gives a pixel-identical frame"),
    ("render_1080p", "Delivery render 1080p (120 frames) completes"),
    ("render_4k", "Delivery render 4K UHD (120 frames) completes"),
    ("render_6k", "Delivery render 6K (60 frames) completes"),
    ("resolve_debug", "ResolveDebug.txt: zero new errors during the run"),
]

# Errors Resolve logs on every start-up of THIS machine, unrelated to the plugin. They are counted and listed in the
# report (never silently dropped); a line that mentions GradeSplit is never treated as benign.
KNOWN_BENIGN = [
    (r"DeckLink", "no DeckLink hardware/drivers installed"),
    (r"Failed to create device handle", "control-panel / device handle probing"),
    (r"s_PreCheckWin failed", "Resolve start-up pre-check"),
    (r"RemoteStream\(\) - Access token is empty", "remote streaming not configured"),
    (r"DRIVER: panel connection failed", "no control panel attached"),
    (r"ProRes RAW SDK raw conversion plug-in loading error", "optional ProRes RAW SDK not installed"),
    (r"Failed to parse key \(beta\)", "Resolve config key parsing"),
    (r"Failed to read image file .*\.drx\s*$", "Resolve probes the .drx grade file as an image on Apply/ExportStills"),
    (r"Dolby Vision capable display not found", "no Dolby Vision display attached"),
]
LOG_LINE = re.compile(r"^\[[^\]]*\]\s*\|\s*(?P<mod>[^|]*?)\s*\|\s*(?P<lvl>[A-Z]+)\s*\|\s*(?P<ts>[^|]*?)\s*\|\s*(?P<msg>.*)$")
ERROR_LEVELS = {"ERROR", "FATAL", "CRITICAL"}


# ---------------------------------------------------------------------------------------------------------------------
# Pure helpers (unit-tested by scripts/testLiveResolveReport.py, no Resolve needed)
# ---------------------------------------------------------------------------------------------------------------------

def parse_drx_params(drx_path):
    with open(drx_path, "r", encoding="utf-8", errors="ignore") as fp:
        txt = fp.read()
    m = re.search(r"<pClipFullVer>.*?<Body>([0-9a-fA-F]+)</Body>", txt, re.S)
    if not m:
        return {"ok": False, "error": "No pClipFullVer Body found"}
    raw = bytes.fromhex(m.group(1))
    zidx = raw.find(b"\x28\xb5\x2f\xfd")
    if zidx < 0:
        return {"ok": False, "error": "No zstd frame magic found"}
    zdata = raw[zidx:]
    lib = ctypes.CDLL(LIBZSTD)
    lib.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
    lib.ZSTD_decompress.restype = ctypes.c_size_t
    out = ctypes.create_string_buffer(1024 * 1024)
    n = lib.ZSTD_decompress(out, len(out), zdata, len(zdata))
    dec = out.raw[:n]

    params = {}
    for mm in re.finditer(rb"gsf_[a-z0-9_]+", dec):
        name = mm.group(0).decode("ascii")
        after = dec[mm.end() : mm.end() + 16]
        if len(after) >= 11 and after[0] == 0x12 and after[1] == 0x09 and after[2] == 0x11:
            params[name] = round(struct.unpack("<d", after[3:11])[0], 5)
        elif len(after) >= 4 and after[0] == 0x12 and after[1] == 0x02 and after[2] == 0x18:
            params[name] = bool(after[3])
        elif len(after) >= 6 and after[0] == 0x12 and after[1] == 0x04 and after[2] == 0x22:
            z = after[5]
            params[name] = (z >> 1) ^ -(z & 1)
        elif len(after) >= 6 and after[0] == 0x12 and after[2] == 0x08:
            params[name] = after[3]
        else:
            params[name] = after[:8].hex()

    return {
        "ok": True,
        "decompressed_bytes": int(n),
        "contains_plugin_id": PLUGIN_ID.encode() in dec,
        "param_count": len(params),
        "params": params,
    }


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def read_png_rgb(path):
    """Returns (width, height, sha16, rgb_bytes). 8-bit RGB/RGBA PNG, all five scanline filters.
    (Resolve writes Paeth-filtered rows; the previous decoder ignored filters 3 and 4 and returned garbage.)"""
    data = open(path, "rb").read()
    sha = hashlib.sha256(data).hexdigest()[:16]
    pos = 8
    idat = bytearray()
    w = h = bit_depth = color_type = 0
    while pos < len(data):
        ln = struct.unpack(">I", data[pos : pos + 4])[0]
        ty = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + ln]
        pos += 12 + ln
        if ty == b"IHDR":
            w, h, bit_depth, color_type = struct.unpack(">IIBB", chunk[:10])
        elif ty == b"IDAT":
            idat.extend(chunk)
    if bit_depth != 8 or color_type not in (2, 6):
        raise ValueError(f"unsupported PNG (bit depth {bit_depth}, color type {color_type}): need 8-bit RGB/RGBA")
    try:  # fast path when Pillow is installed (same pixels, much faster on 4K/6K stills)
        from PIL import Image

        with Image.open(path) as im:
            return w, h, sha, im.convert("RGB").tobytes()
    except ImportError:
        pass
    bpp = 3 if color_type == 2 else 4
    raw = zlib.decompress(bytes(idat))
    stride = w * bpp
    prev = bytearray(stride)
    rows = []
    idx = 0
    for _ in range(h):
        ft = raw[idx]
        idx += 1
        row = bytearray(raw[idx : idx + stride])
        idx += stride
        if ft == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 0xFF
        elif ft == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                ul = prev[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + _paeth(left, prev[i], ul)) & 0xFF
        elif ft != 0:
            raise ValueError(f"bad PNG filter type {ft}")
        prev = row
        if bpp == 4:
            rows.append(bytes(b for j, b in enumerate(row) if j % 4 != 3))
        else:
            rows.append(bytes(row))
    return w, h, sha, b"".join(rows)


def diff_rgb(a, b):
    if len(a) != len(b) or not a:
        return {"mae": -1.0, "max_diff": -1.0, "pct_changed": -1.0}
    tot = 0
    mx = 0
    ch = 0
    for x, y in zip(a, b):
        dd = abs(x - y)
        tot += dd
        if dd > mx:
            mx = dd
        if dd > 0:
            ch += 1
    return {
        "mae": round(tot / len(a) / 255.0, 5),
        "max_diff": round(mx / 255.0, 5),
        "pct_changed": round(ch / len(a) * 100.0, 3),
    }


def next_timecode(tc, fps=24):
    """hh:mm:ss:ff + 1 frame, with carry into seconds / minutes / hours (non drop-frame)."""
    hh, mm, ss, ff = (int(x) for x in re.split(r"[:;]", tc))
    total = ((hh * 60 + mm) * 60 + ss) * fps + ff + 1
    ff = total % fps
    total //= fps
    return f"{total // 3600:02d}:{total // 60 % 60:02d}:{total % 60:02d}:{ff:02d}"


def log_size(path):
    try:
        return os.path.getsize(path)
    except OSError:
        return None


def scan_debug_log(path, start_offset):
    """Scans only what Resolve appended after start_offset (a rotated/truncated file is read from 0).
    Structured lines are '[thread] | Module | LEVEL | timestamp | message'."""
    size = log_size(path)
    if size is None:
        return {"available": False, "path": path}
    start = start_offset if (start_offset is not None and size >= start_offset) else 0
    with open(path, "rb") as fp:
        fp.seek(start)
        text = fp.read().decode("utf-8", errors="replace")
    errors, plugin_errors, plugin_warnings = [], [], []
    benign = {}
    plugin_loaded = False
    for line in text.splitlines():
        m = LOG_LINE.match(line)
        if not m:
            continue
        lvl, mod, msg = m.group("lvl"), m.group("mod"), m.group("msg")
        # plugin-related = our plugin id, or an error raised by Resolve's OpenFX host (a file path containing "gradesplit" is not)
        mentions_plugin = PLUGIN_ID in line or mod == "OpenFX"
        if PLUGIN_ID in msg and "loading" in msg:
            plugin_loaded = True
        if lvl in ERROR_LEVELS:
            reason = None
            if not mentions_plugin:
                for pat, why in KNOWN_BENIGN:
                    if re.search(pat, f"{mod} | {msg}"):
                        reason = why
                        break
            if reason:
                benign[reason] = benign.get(reason, 0) + 1
            else:
                errors.append(f"{lvl} {mod}: {msg}"[:240])
                if mentions_plugin:
                    plugin_errors.append(errors[-1])
        elif lvl == "WARN" and mentions_plugin:
            plugin_warnings.append(f"{mod}: {msg}"[:240])
    return {
        "available": True,
        "path": path,
        "bytes_scanned": size - start,
        "errors": errors,
        "plugin_errors": plugin_errors,
        "plugin_warnings": plugin_warnings,
        "benign_ignored": benign,
        "plugin_loaded_in_window": plugin_loaded,
    }


class Checks:
    def __init__(self):
        self.results = {}  # id -> {status, detail}

    def record(self, cid, status, detail=""):
        assert status in ("PASS", "FAIL", "NOT TESTED")
        self.results[cid] = {"status": status, "detail": detail}

    def ok(self, cid, cond, detail_pass, detail_fail):
        self.record(cid, "PASS" if cond else "FAIL", detail_pass if cond else detail_fail)

    def skip(self, cid, reason):
        if cid not in self.results:
            self.record(cid, "NOT TESTED", reason)

    def fail_unrecorded(self, cids, reason):
        for cid in cids:
            if cid not in self.results:
                self.record(cid, "FAIL", reason)

    def rows(self):
        out = []
        for cid, label in CHECK_DEFS:
            r = self.results.get(cid, {"status": "NOT TESTED", "detail": "stage did not run"})
            out.append((cid, label, r["status"], r["detail"]))
        return out

    def verdict(self):
        statuses = [r[2] for r in self.rows()]
        if "FAIL" in statuses:
            return "FAIL", 1
        if "NOT TESTED" in statuses:
            return "INCOMPLETE", 2
        return "PASS", 0


def render_markdown(meta, checks, pixel, renders, log):
    verdict, _ = checks.verdict()
    rows = checks.rows()
    n = {s: sum(1 for r in rows if r[2] == s) for s in ("PASS", "FAIL", "NOT TESTED")}
    md = []
    md.append("# GradeSplitFilm - Live DaVinci Resolve validation")
    md.append("")
    md.append(f"**Verdict: {verdict}** ({n['PASS']} PASS / {n['FAIL']} FAIL / {n['NOT TESTED']} NOT TESTED)")
    md.append("")
    for k in ("date", "resolve_version", "project", "active_clip", "commit", "gpu"):
        if meta.get(k):
            md.append(f"- {k.replace('_', ' ').capitalize()}: {meta[k]}")
    if meta.get("fatal"):
        md.append(f"- Aborted: `{meta['fatal'].strip().splitlines()[-1]}`")
    md.append("")
    md.append("## Checks")
    md.append("")
    md.append("| Check | Result | Detail |")
    md.append("|---|---|---|")
    for _cid, label, status, detail in rows:
        md.append(f"| {label} | **{status}** | {detail} |")
    md.append("")
    md.append("## Render performance (real Resolve Delivery render, all 8 modules active)")
    md.append("")
    md.append("| Resolution | Frames | Codec | Elapsed (s) | FPS | ms/frame | GPU avg % | GPU peak % | VRAM peak (MiB) | Temp peak (C) | Status |")
    md.append("|---|---|---|---|---|---|---|---|---|---|---|")
    for key, label in (("render_1080p", "1080p"), ("render_4k", "4K UHD"), ("render_6k", "6K")):
        r = renders.get(key)
        if not r:
            md.append(f"| {label} | - | - | - | - | - | - | - | - | - | NOT TESTED |")
            continue
        md.append(
            f"| {r.get('resolution', label)} | {r.get('frames', '-')} | {r.get('codec', '-')} | {r.get('elapsed_sec', '-')} | "
            f"{r.get('fps', '-')} | {r.get('ms_per_frame', '-')} | {r.get('gpu_avg_pct', '-')} | {r.get('gpu_peak_pct', '-')} | "
            f"{r.get('vram_peak_mib', '-')} | {r.get('temp_peak_c', '-')} | {'PASS' if r.get('ok') else 'FAIL'} |"
        )
    md.append("")
    if pixel:
        md.append("## Pixel metrics (decoded Resolve stills)")
        md.append("")
        md.append("| Comparison | MAE | Max diff | % channels changed |")
        md.append("|---|---|---|---|")
        for name, d in pixel.items():
            md.append(f"| {name} | {d['mae']} | {d['max_diff']} | {d['pct_changed']} |")
        md.append("")
    md.append("## ResolveDebug.txt")
    md.append("")
    if not log.get("available"):
        md.append(f"- Not found at `{log.get('path')}` -> NOT TESTED")
    else:
        md.append(f"- File: `{log['path']}` - scanned {log['bytes_scanned']} new bytes (this run only)")
        md.append(f"- New errors: **{len(log['errors'])}** (plugin-related: {len(log['plugin_errors'])})")
        md.append(f"- Plugin load line seen in window: {log['plugin_loaded_in_window']}")
        md.append(f"- Plugin warnings (informational): {len(log['plugin_warnings'])}")
        if log["benign_ignored"]:
            md.append("- Known environment noise ignored (listed, not hidden):")
            for why, cnt in log["benign_ignored"].items():
                md.append(f"  - {cnt} x {why}")
        for e in log["errors"][:20]:
            md.append(f"  - `{e}`")
    md.append("")
    return "\n".join(md)


# ---------------------------------------------------------------------------------------------------------------------
# Live stages (need Resolve)
# ---------------------------------------------------------------------------------------------------------------------

def poll_nvidia_smi(stop_evt, samples):
    while not stop_evt.is_set():
        try:
            out = subprocess.check_output(
                [
                    "nvidia-smi",
                    "--query-gpu=utilization.gpu,utilization.memory,memory.used,temperature.gpu",
                    "--format=csv,noheader,nounits",
                ],
                text=True,
                timeout=2,
            ).strip()
            parts = [float(x.strip()) for x in out.split(",")]
            if len(parts) == 4:
                samples.append({"gpu_pct": parts[0], "mem_pct": parts[1], "vram_mib": parts[2], "temp_c": parts[3]})
        except Exception:
            pass
        time.sleep(0.25)


def run_resolve_render(proj, tl, target_name, mark_in_frame, mark_out_frame, width, height, codec_candidates):
    proj.SetCurrentTimeline(tl)
    proj.DeleteAllRenderJobs()
    job_id = None
    used_codec = None
    for fmt, codec in codec_candidates:
        if proj.SetCurrentRenderFormatAndCodec(fmt, codec):
            proj.SetRenderSettings(
                {
                    "SelectAllFrames": False,
                    "MarkIn": mark_in_frame,
                    "MarkOut": mark_out_frame,
                    "TargetDir": OUT_DIR,
                    "CustomName": target_name,
                    "FormatWidth": width,
                    "FormatHeight": height,
                    "FrameRate": 24,
                }
            )
            job_id = proj.AddRenderJob()
            if job_id:
                used_codec = f"{fmt}/{codec}"
                break
    if not job_id:
        return {"ok": False, "error": "AddRenderJob failed for all codecs", "resolution": f"{width}x{height}"}

    samples = []
    stop_evt = threading.Event()
    th = threading.Thread(target=poll_nvidia_smi, args=(stop_evt, samples), daemon=True)
    th.start()

    t0 = time.perf_counter()
    started = proj.StartRendering(job_id)
    timed_out = False
    while proj.IsRenderingInProgress():
        if time.perf_counter() - t0 > RENDER_TIMEOUT_SEC:
            proj.StopRendering()
            timed_out = True
            break
        time.sleep(0.1)
    elapsed = time.perf_counter() - t0
    stop_evt.set()
    th.join(timeout=2)

    status = proj.GetRenderJobStatus(job_id)
    frames = max(1, (mark_out_frame - mark_in_frame) + 1)
    fps = frames / max(0.01, elapsed)
    ms_per_frame = (elapsed * 1000.0) / frames

    peak_gpu = max((s["gpu_pct"] for s in samples), default=0.0)
    avg_gpu = sum((s["gpu_pct"] for s in samples)) / max(1, len(samples))
    peak_vram = max((s["vram_mib"] for s in samples), default=0.0)
    peak_temp = max((s["temp_c"] for s in samples), default=0.0)

    return {
        "ok": bool(started and not timed_out and status.get("JobStatus") == "Complete"),
        "timed_out": timed_out,
        "codec": used_codec,
        "resolution": f"{width}x{height}",
        "status": status,
        "frames": frames,
        "elapsed_sec": round(elapsed, 3),
        "fps": round(fps, 2),
        "ms_per_frame": round(ms_per_frame, 2),
        "gpu_avg_pct": round(avg_gpu, 1),
        "gpu_peak_pct": round(peak_gpu, 1),
        "vram_peak_mib": round(peak_vram, 0),
        "temp_peak_c": round(peak_temp, 0),
        "samples": len(samples),
    }


def find_timelines(proj):
    found = {"1080p": None, "4k": None, "6k": None}
    names = {"TL_1080p_Validation": "1080p", "TL_4K_Validation": "4k", "TL_6K_Validation": "6k"}
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t and t.GetName() in names:
            found[names[t.GetName()]] = t
    return found


def git_commit():
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=REPO_ROOT, text=True, timeout=5).strip()
    except Exception:
        return ""


def gpu_name():
    try:
        return subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"], text=True, timeout=5
        ).strip()
    except Exception:
        return ""


def stage_setup(ctx, checks):
    if RESOLVE_MODULES not in sys.path:
        sys.path.append(RESOLVE_MODULES)
    import DaVinciResolveScript as dvr

    r = dvr.scriptapp("Resolve")
    if not r:
        checks.record("api", "FAIL", "Resolve scripting API unreachable (is Resolve Studio running with external scripting enabled?)")
        return False
    pm = r.GetProjectManager()
    proj = pm.GetCurrentProject()
    if not proj or proj.GetName() != PROJECT_NAME:
        proj = pm.LoadProject(PROJECT_NAME)
    if not proj:
        checks.record("api", "FAIL", f"project '{PROJECT_NAME}' could not be loaded")
        return False
    tls = find_timelines(proj)
    if not tls["1080p"]:
        checks.record("api", "FAIL", "timeline TL_1080p_Validation not found")
        return False
    ctx.update(r=r, pm=pm, proj=proj, tls=tls)
    ctx["meta"]["resolve_version"] = r.GetVersionString()
    ctx["meta"]["project"] = proj.GetName()
    missing = [k for k in ("4k", "6k") if not tls[k]]
    note = "" if not missing else f" (timelines to create/skip: {', '.join(missing)})"
    checks.record("api", "PASS", f"Resolve {r.GetVersionString()}, project {proj.GetName()}{note}")
    return True


def stage_grade(ctx, checks):
    r, proj, tl = ctx["r"], ctx["proj"], ctx["tls"]["1080p"]
    proj.SetCurrentTimeline(tl)
    r.OpenPage("color")
    time.sleep(0.5)

    item = tl.GetCurrentVideoItem()
    if not item:
        for tr in range(tl.GetTrackCount("video"), 0, -1):
            lst = tl.GetItemListInTrack("video", tr) or []
            if lst:
                item = lst[0]
                break
    if not item:
        checks.record("plugin_drx", "FAIL", "no clip on the 1080p timeline")
        return
    ctx["active_item"] = item
    ctx["item_start"], ctx["item_end"] = item.GetStart(), item.GetEnd()
    ctx["meta"]["active_clip"] = item.GetName()
    tc = tl.GetCurrentTimecode()
    ctx["tc"] = tc

    p_n = os.path.join(OUT_DIR, "10_full8_graded.png")
    proj.ExportCurrentFrameAsStill(p_n)

    tl.SetCurrentTimecode(next_timecode(tc))
    time.sleep(0.4)
    p_n1 = os.path.join(OUT_DIR, "11_full8_next_frame.png")
    proj.ExportCurrentFrameAsStill(p_n1)
    tl.SetCurrentTimecode(tc)
    time.sleep(0.4)

    ng = item.GetNodeGraph()
    p_byp = os.path.join(OUT_DIR, "12_full8_bypassed.png")
    ng.SetNodeEnabled(1, False)
    try:
        time.sleep(0.4)
        proj.ExportCurrentFrameAsStill(p_byp)
    finally:
        ng.SetNodeEnabled(1, True)  # never leave the user's node bypassed, even if the export raised
    time.sleep(0.4)

    still = tl.GrabStill()
    album = proj.GetGallery().GetCurrentStillAlbum()
    drx_dir = os.path.join(OUT_DIR, "drx_full8")
    os.makedirs(drx_dir, exist_ok=True)
    for f in glob.glob(os.path.join(drx_dir, "*")):
        try:
            os.remove(f)
        except OSError:
            pass
    album.ExportStills([still], drx_dir, "gsf_full8", "drx")
    drx_files = glob.glob(os.path.join(drx_dir, "*.drx"))
    ctx["drx_path"] = drx_files[0] if drx_files else None
    drx = parse_drx_params(ctx["drx_path"]) if ctx["drx_path"] else {"ok": False, "error": "no DRX exported"}
    ctx["drx"] = {k: v for k, v in drx.items() if k != "params"}
    ctx["drx_params"] = drx.get("params", {})
    checks.ok(
        "plugin_drx",
        bool(drx.get("ok") and drx.get("contains_plugin_id") and drx.get("param_count", 0) > 0),
        f"{PLUGIN_ID} with {drx.get('param_count', 0)} gsf_* parameters",
        f"DRX check failed: {drx.get('error') or drx}",
    )

    _, _, _, rgb_n = read_png_rgb(p_n)
    _, _, _, rgb_n1 = read_png_rgb(p_n1)
    _, _, _, rgb_byp = read_png_rgb(p_byp)
    ctx["rgb_n"] = rgb_n
    ctx["pixel"]["graded vs bypassed"] = diff_rgb(rgb_n, rgb_byp)
    ctx["pixel"]["frame N vs N+1"] = diff_rgb(rgb_n, rgb_n1)
    g = ctx["pixel"]["graded vs bypassed"]
    checks.ok("graded_vs_bypass", g["mae"] > 0.0005, f"MAE {g['mae']}, max {g['max_diff']}", f"MAE {g['mae']} (<= 0.0005): plugin did not change the image")
    t = ctx["pixel"]["frame N vs N+1"]
    checks.ok("frame_temporal", t["pct_changed"] > 0, f"{t['pct_changed']}% of channels differ", "frames N and N+1 are identical")


def stage_scale(ctx, checks):
    r, proj, tls = ctx["r"], ctx["proj"], ctx["tls"]
    drx_path = ctx.get("drx_path")
    if not drx_path:
        checks.skip("apply_4k", "no DRX exported")
        checks.skip("apply_6k", "no DRX exported")
        return

    if tls["4k"]:
        proj.SetCurrentTimeline(tls["4k"])
        time.sleep(0.3)
        items = tls["4k"].GetItemListInTrack("video", 1) or []
        if items:
            ok = bool(items[0].GetNodeGraph().ApplyGradeFromDRX(drx_path, 0))
            checks.ok("apply_4k", ok, "ApplyGradeFromDRX succeeded", "ApplyGradeFromDRX returned False")
            time.sleep(0.4)
            proj.ExportCurrentFrameAsStill(os.path.join(OUT_DIR, "14_full8_4k_graded.png"))
        else:
            checks.record("apply_4k", "FAIL", "TL_4K_Validation has no clip")
    else:
        checks.skip("apply_4k", "TL_4K_Validation not found")

    mp = proj.GetMediaPool()
    mpi = ctx["active_item"].GetMediaPoolItem()
    tl6k = tls["6k"]
    if not tl6k and mpi:
        tl6k = mp.CreateTimelineFromClips("TL_6K_Validation", [mpi])
        if tl6k:
            tl6k.SetSetting("useCustomSettings", "1")
            tl6k.SetSetting("timelineResolutionWidth", "6144")
            tl6k.SetSetting("timelineResolutionHeight", "3456")
            tl6k.SetSetting("timelineFrameRate", "24")
    if tl6k:
        proj.SetCurrentTimeline(tl6k)
        time.sleep(0.4)
        items = tl6k.GetItemListInTrack("video", 1) or []
        if items:
            ok = bool(items[0].GetNodeGraph().ApplyGradeFromDRX(drx_path, 0))
            checks.ok("apply_6k", ok, "ApplyGradeFromDRX succeeded", "ApplyGradeFromDRX returned False")
        else:
            checks.record("apply_6k", "FAIL", "TL_6K_Validation has no clip")
    else:
        checks.skip("apply_6k", "TL_6K_Validation could not be created (no media pool item)")


def stage_reload(ctx, checks):
    r, pm, proj = ctx["r"], ctx["pm"], ctx["proj"]
    tl = ctx["tls"]["1080p"]
    proj.SetCurrentTimeline(tl)
    tl.SetCurrentTimecode(ctx["tc"])
    pm.SaveProject()
    pm.CloseProject(proj)
    time.sleep(0.6)
    proj = pm.LoadProject(PROJECT_NAME)
    if not proj:
        checks.record("reload_exact", "FAIL", "project did not load again after CloseProject")
        return
    time.sleep(0.8)
    r.OpenPage("color")
    time.sleep(0.5)
    ctx["proj"] = proj
    ctx["tls"] = find_timelines(proj)
    tl = ctx["tls"]["1080p"]
    if not tl:
        checks.record("reload_exact", "FAIL", "TL_1080p_Validation missing after reload")
        return
    proj.SetCurrentTimeline(tl)
    tl.SetCurrentTimecode(ctx["tc"])
    time.sleep(0.4)
    p_rel = os.path.join(OUT_DIR, "13_full8_after_reload.png")
    proj.ExportCurrentFrameAsStill(p_rel)
    _, _, _, rgb_rel = read_png_rgb(p_rel)
    d = diff_rgb(ctx["rgb_n"], rgb_rel)
    ctx["pixel"]["frame N vs after reload"] = d
    checks.ok("reload_exact", d["max_diff"] == 0.0, "pixel-identical after save/close/reload", f"max diff {d['max_diff']}, MAE {d['mae']}")


def stage_renders(ctx, checks):
    r, proj, tls = ctx["r"], ctx["proj"], ctx["tls"]
    r.OpenPage("deliver")
    time.sleep(0.4)
    jobs = [
        ("render_1080p", "1080p", tls["1080p"], "resolve_full8_1080p", ctx["item_start"], min(ctx["item_end"] - 1, ctx["item_start"] + 119),
         1920, 1080, [("mp4", "H264_NVIDIA"), ("mp4", "H264")]),
        ("render_4k", "4K", tls["4k"], "resolve_full8_4k", None, None, 3840, 2160,
         [("mp4", "H264_NVIDIA"), ("mp4", "H265_NVIDIA"), ("mp4", "H264")]),
        ("render_6k", "6K", tls["6k"], "resolve_full8_6k", None, None, 6144, 3456,
         [("mp4", "H265_NVIDIA"), ("mov", "DNxHRHQ"), ("mov", "H265_NVIDIA")]),
    ]
    for cid, label, tl, name, a, b, w, h, codecs in jobs:
        if not tl:
            checks.skip(cid, f"timeline for {label} not found")
            continue
        try:
            if a is None:
                a = tl.GetStartFrame()
                b = a + (119 if cid == "render_4k" else 59)
            res = run_resolve_render(proj, tl, name, a, b, w, h, codecs)
            ctx["renders"][cid] = res
            checks.ok(
                cid,
                res.get("ok"),
                f"{res.get('fps')} fps, {res.get('ms_per_frame')} ms/frame, VRAM peak {res.get('vram_peak_mib')} MiB",
                res.get("error") or ("render timed out" if res.get("timed_out") else f"job status {res.get('status')}"),
            )
        except Exception as e:  # one failed render must not hide the others
            checks.record(cid, "FAIL", f"{type(e).__name__}: {e}")
    proj.SetCurrentTimeline(tls["1080p"])
    r.OpenPage("color")
    ctx["pm"].SaveProject()


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    os.makedirs(OUT_DIR, exist_ok=True)
    checks = Checks()
    meta = {"date": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), "commit": git_commit(), "gpu": gpu_name()}
    ctx = {"meta": meta, "pixel": {}, "renders": {}}
    log_offset = log_size(DEBUG_LOG)

    # (stage, checks it owns, data it needs from an earlier stage)
    stages = [
        (stage_grade, ["plugin_drx", "graded_vs_bypass", "frame_temporal"], None),
        (stage_scale, ["apply_4k", "apply_6k"], "active_item"),
        (stage_reload, ["reload_exact"], "rgb_n"),
        (stage_renders, ["render_1080p", "render_4k", "render_6k"], "item_start"),
    ]
    try:
        if stage_setup(ctx, checks):
            for fn, owned, needs in stages:
                if needs and needs not in ctx:
                    for cid in owned:
                        checks.skip(cid, "an earlier stage failed before producing its input")
                    continue
                try:
                    fn(ctx, checks)
                except Exception as e:
                    checks.fail_unrecorded(owned, f"stage crashed: {type(e).__name__}: {e}")
                    meta.setdefault("stage_errors", []).append(traceback.format_exc())
    except Exception:
        meta["fatal"] = traceback.format_exc()
        checks.fail_unrecorded(["api"], "setup crashed (see report)")

    time.sleep(2.0)  # let Resolve flush its log
    log = scan_debug_log(DEBUG_LOG, log_offset)
    if not log.get("available"):
        checks.skip("resolve_debug", f"ResolveDebug.txt not found at {DEBUG_LOG}")
    elif not ctx.get("proj"):
        checks.skip("resolve_debug", "Resolve was never reached; nothing to verify")
    else:
        ne = len(log["errors"])
        checks.ok(
            "resolve_debug", ne == 0,
            f"0 new errors ({sum(log['benign_ignored'].values())} known environment lines listed)",
            f"{ne} new error line(s), {len(log['plugin_errors'])} plugin-related",
        )

    for cid, label in CHECK_DEFS:
        checks.skip(cid, "stage did not run")
    verdict, code = checks.verdict()
    report = {
        "verdict": verdict,
        "meta": meta,
        "checks": {cid: {"label": label, "status": st, "detail": d} for cid, label, st, d in checks.rows()},
        "drx": ctx.get("drx"),
        "drx_params": ctx.get("drx_params"),
        "pixel_metrics": ctx["pixel"],
        "renders": ctx["renders"],
        "resolve_debug": log,
    }
    with open(os.path.join(OUT_DIR, "full8_resolve_report.json"), "w", encoding="utf-8") as fp:
        json.dump(report, fp, indent=2)
    md = render_markdown(meta, checks, ctx["pixel"], ctx["renders"], log)
    with open(os.path.join(OUT_DIR, "full8_resolve_report.md"), "w", encoding="utf-8") as fp:
        fp.write(md)
    print(md)
    print(f"\nReport: {os.path.join(OUT_DIR, 'full8_resolve_report.md')}")
    sys.exit(code)


if __name__ == "__main__":
    main()
