"""
GradeSplitFilm 1.0 — Full 8-Module Live DaVinci Resolve Studio 21.2 Validation (Apache-2.0)

Validates all 8 modules (Film Engine + Multi-Pass CUDA Optical Engine) live inside DaVinci Resolve:
  1. Exports Frame N (10_full8_graded.png), Frame N+1 (11_full8_next_frame.png),
     Bypassed (12_full8_bypassed.png), and Post-Reload Frame N (13_full8_after_reload.png)
  2. Decompresses Resolve 21.2 zstd DRX to verify com.gradesplit.film.engine & all active SSOT params
  3. Copies DRX to 4K UHD (TL_4K_Validation) and 6K (TL_6K_Validation, 6144x3456)
  4. Benchmarks real DaVinci Resolve Delivery renders at 1080p (120f), 4K UHD (120f), and 6K (60f)
     with live nvidia-smi GPU %, VRAM MiB, and temperature telemetry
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
import threading
import subprocess

sys.path.append(r"C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting\Modules")
import DaVinciResolveScript as dvr

OUT_DIR = r"C:\Users\SPARTAN PC\.gemini\antigravity\scratch\gradesplit\test_output\resolve_ofx_val"
os.makedirs(OUT_DIR, exist_ok=True)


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
    lib = ctypes.CDLL(r"C:\Program Files\Blackmagic Design\DaVinci Resolve\PGTools\libzstd.dll")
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
        "contains_plugin_id": b"com.gradesplit.film.engine" in dec,
        "param_count": len(params),
        "params": params,
    }


def read_png_rgb(path):
    data = open(path, "rb").read()
    sha = hashlib.sha256(data).hexdigest()[:16]
    pos = 8
    idat = bytearray()
    w = h = 0
    while pos < len(data):
        ln = struct.unpack(">I", data[pos : pos + 4])[0]
        ty = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + ln]
        pos += 12 + ln
        if ty == b"IHDR":
            w, h = struct.unpack(">II", chunk[:8])
        elif ty == b"IDAT":
            idat.extend(chunk)
    raw = zlib.decompress(bytes(idat))
    stride = w * 3
    rows = []
    idx = 0
    for _ in range(h):
        ft = raw[idx]
        idx += 1
        row = bytearray(raw[idx : idx + stride])
        idx += stride
        if ft == 1:
            for i in range(3, stride):
                row[i] = (row[i] + row[i - 3]) & 0xFF
        elif ft == 2:
            prev = rows[-1]
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        rows.append(row)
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
                samples.append(
                    {"gpu_pct": parts[0], "mem_pct": parts[1], "vram_mib": parts[2], "temp_c": parts[3]}
                )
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
        return {"ok": False, "error": "AddRenderJob failed for all codecs"}

    samples = []
    stop_evt = threading.Event()
    th = threading.Thread(target=poll_nvidia_smi, args=(stop_evt, samples), daemon=True)
    th.start()

    t0 = time.perf_counter()
    started = proj.StartRendering(job_id)
    while proj.IsRenderingInProgress():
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
        "ok": bool(started and status.get("JobStatus") == "Complete"),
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


def main():
    report = {}
    r = dvr.scriptapp("Resolve")
    if not r:
        raise SystemExit("Resolve scripting API unreachable")
    pm = r.GetProjectManager()
    proj = pm.GetCurrentProject()
    if not proj or proj.GetName() != "GradeSplitFilm_OFX_Validation":
        proj = pm.LoadProject("GradeSplitFilm_OFX_Validation")
    report["resolve_version"] = r.GetVersionString()
    report["project"] = proj.GetName()

    tl1080 = tl4k = tl6k = None
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t.GetName() == "TL_1080p_Validation":
            tl1080 = t
        elif t.GetName() == "TL_4K_Validation":
            tl4k = t
        elif t.GetName() == "TL_6K_Validation":
            tl6k = t

    proj.SetCurrentTimeline(tl1080)
    r.OpenPage("color")
    time.sleep(0.5)

    active_item = tl1080.GetCurrentVideoItem()
    if not active_item:
        for tr in range(tl1080.GetTrackCount("video"), 0, -1):
            lst = tl1080.GetItemListInTrack("video", tr) or []
            if lst:
                active_item = lst[0]
                break
    report["active_clip"] = active_item.GetName()
    tc_orig = tl1080.GetCurrentTimecode()
    report["timecode_frame_n"] = tc_orig

    # 1. Export Frame N (Full 8 modules)
    p_n = os.path.join(OUT_DIR, "10_full8_graded.png")
    proj.ExportCurrentFrameAsStill(p_n)

    # 2. Step +1 frame to verify temporal PCG32 grain variation
    parts = tc_orig.split(":")
    f_next = int(parts[3]) + 1
    s_next = int(parts[2])
    if f_next >= 24:
        f_next = 0
        s_next += 1
    tc_next = f"{parts[0]}:{parts[1]}:{s_next:02d}:{f_next:02d}"
    tl1080.SetCurrentTimecode(tc_next)
    time.sleep(0.4)
    p_n1 = os.path.join(OUT_DIR, "11_full8_next_frame.png")
    proj.ExportCurrentFrameAsStill(p_n1)

    # Return to Frame N
    tl1080.SetCurrentTimecode(tc_orig)
    time.sleep(0.4)

    # 3. Bypass Node 1 -> export -> re-enable
    ng = active_item.GetNodeGraph()
    p_byp = os.path.join(OUT_DIR, "12_full8_bypassed.png")
    ng.SetNodeEnabled(1, False)
    time.sleep(0.4)
    proj.ExportCurrentFrameAsStill(p_byp)
    ng.SetNodeEnabled(1, True)
    time.sleep(0.4)

    # 4. Grab still + export DRX + parse zstd payload
    still = tl1080.GrabStill()
    album = proj.GetGallery().GetCurrentStillAlbum()
    drx_dir = os.path.join(OUT_DIR, "drx_full8")
    os.makedirs(drx_dir, exist_ok=True)
    for f in glob.glob(os.path.join(drx_dir, "*")):
        try:
            os.remove(f)
        except Exception:
            pass
    album.ExportStills([still], drx_dir, "gsf_full8", "drx")
    drx_files = glob.glob(os.path.join(drx_dir, "*.drx"))
    drx_path = drx_files[0] if drx_files else None
    report["drx"] = parse_drx_params(drx_path) if drx_path else {"ok": False}

    # 5. Apply Full-8 DRX to 4K timeline AND build/grade 6K timeline (6144x3456) with the real DJI clip!
    if drx_path and tl4k:
        proj.SetCurrentTimeline(tl4k)
        time.sleep(0.3)
        items4k = tl4k.GetItemListInTrack("video", 1) or []
        if items4k:
            report["applied_full8_4k"] = bool(items4k[0].GetNodeGraph().ApplyGradeFromDRX(drx_path, 0))
            time.sleep(0.4)
            proj.ExportCurrentFrameAsStill(os.path.join(OUT_DIR, "14_full8_4k_graded.png"))

    # Create or reuse TL_6K_Validation (6144x3456) using the real DJI MediaPoolItem
    mp = proj.GetMediaPool()
    mpi = active_item.GetMediaPoolItem()
    if drx_path and mpi:
        if not tl6k:
            tl6k = mp.CreateTimelineFromClips("TL_6K_Validation", [mpi])
            if tl6k:
                tl6k.SetSetting("useCustomSettings", "1")
                tl6k.SetSetting("timelineResolutionWidth", "6144")
                tl6k.SetSetting("timelineResolutionHeight", "3456")
                tl6k.SetSetting("timelineFrameRate", "24")
        if tl6k:
            proj.SetCurrentTimeline(tl6k)
            time.sleep(0.4)
            items6k = tl6k.GetItemListInTrack("video", 1) or []
            if items6k:
                report["applied_full8_6k"] = bool(items6k[0].GetNodeGraph().ApplyGradeFromDRX(drx_path, 0))
                time.sleep(0.4)

    # 6. Save, switch away, reload, and export Post-Reload Frame N
    proj.SetCurrentTimeline(tl1080)
    tl1080.SetCurrentTimecode(tc_orig)
    pm.SaveProject()
    pm.LoadProject("Untitled Project")
    time.sleep(0.6)
    proj = pm.LoadProject("GradeSplitFilm_OFX_Validation")
    time.sleep(0.8)
    r.OpenPage("color")
    time.sleep(0.5)

    tl1080 = tl4k = tl6k = None
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t.GetName() == "TL_1080p_Validation":
            tl1080 = t
        elif t.GetName() == "TL_4K_Validation":
            tl4k = t
        elif t.GetName() == "TL_6K_Validation":
            tl6k = t
    proj.SetCurrentTimeline(tl1080)
    tl1080.SetCurrentTimecode(tc_orig)
    time.sleep(0.4)
    p_rel = os.path.join(OUT_DIR, "13_full8_after_reload.png")
    proj.ExportCurrentFrameAsStill(p_rel)

    # Pixel verification
    _, _, sha_n, rgb_n = read_png_rgb(p_n)
    _, _, sha_n1, rgb_n1 = read_png_rgb(p_n1)
    _, _, sha_byp, rgb_byp = read_png_rgb(p_byp)
    _, _, sha_rel, rgb_rel = read_png_rgb(p_rel)
    report["pixel_checks"] = {
        "sha_frame_n": sha_n,
        "sha_frame_n1": sha_n1,
        "sha_bypassed": sha_byp,
        "sha_after_reload": sha_rel,
        "reload_bit_exact": sha_n == sha_rel,
        "graded_vs_bypassed": diff_rgb(rgb_n, rgb_byp),
        "graded_vs_reload": diff_rgb(rgb_n, rgb_rel),
        "frame_n_vs_n1": diff_rgb(rgb_n, rgb_n1),
    }

    # 7. Real Resolve Delivery Renders (All 8 Modules Active): 1080p, 4K UHD, 6K!
    r.OpenPage("deliver")
    time.sleep(0.4)

    mark_in = active_item.GetStart()
    mark_out = min(active_item.GetEnd() - 1, mark_in + 119)
    report["render_full8_1080p"] = run_resolve_render(
        proj, tl1080, "resolve_full8_1080p", mark_in, mark_out, 1920, 1080,
        [("mp4", "H264_NVIDIA"), ("mp4", "H264")]
    )
    if tl4k:
        s4 = tl4k.GetStartFrame()
        report["render_full8_4k"] = run_resolve_render(
            proj, tl4k, "resolve_full8_4k", s4, s4 + 119, 3840, 2160,
            [("mp4", "H264_NVIDIA"), ("mp4", "H265_NVIDIA"), ("mp4", "H264")]
        )
    if tl6k:
        s6 = tl6k.GetStartFrame()
        report["render_full8_6k"] = run_resolve_render(
            proj, tl6k, "resolve_full8_6k", s6, s6 + 59, 6144, 3456,
            [("mp4", "H265_NVIDIA"), ("mov", "DNxHRHQ"), ("mov", "H265_NVIDIA")]
        )

    proj.SetCurrentTimeline(tl1080)
    r.OpenPage("color")
    pm.SaveProject()

    out_json = os.path.join(OUT_DIR, "full8_resolve_report.json")
    with open(out_json, "w", encoding="utf-8") as fp:
        json.dump(report, fp, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
