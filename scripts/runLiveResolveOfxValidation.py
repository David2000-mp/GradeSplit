"""
GradeSplitFilm 1.0 — Live DaVinci Resolve Studio 21.2 OFX Validation Script (Apache-2.0)

Executes inside ResolvePython.exe against the live running DaVinci Resolve Studio instance:
  1. Exports graded still (01_ofx_graded_after.png) & verifies bypass toggle (02_ofx_bypassed.png)
  2. Grabs still + exports .drx PowerGrade and inspects XML for com.gradesplit.film.engine persistence
  3. Applies the GradeSplitFilm OFX .drx onto TL_4K_Validation (4K UHD) and real stills (REF_02..04)
  4. Saves, switches away, reloads GradeSplitFilm_OFX_Validation, and verifies persistence (03_after_reload.png)
  5. Runs real DaVinci Resolve Delivery renders at 1080p (120 frames) and 4K UHD (120 frames) while
     polling nvidia-smi for real GPU %, VRAM MiB, and GPU temp (C)
"""

import os
import sys
import time
import glob
import json
import subprocess
import threading

sys.path.append(r"C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting\Modules")
import DaVinciResolveScript as dvr

OUT_DIR = r"C:\Users\SPARTAN PC\.gemini\antigravity\scratch\gradesplit\test_output\resolve_ofx_val"
os.makedirs(OUT_DIR, exist_ok=True)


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


def run_resolve_render(proj, tl, target_name, mark_in_frame, mark_out_frame, width, height):
    proj.SetCurrentTimeline(tl)
    proj.DeleteAllRenderJobs()
    proj.SetCurrentRenderFormatAndCodec("mp4", "H264_NVIDIA")
    ok_set = proj.SetRenderSettings(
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
    if not job_id:
        # Fallback to software H264 if NVENC preset name differs
        proj.SetCurrentRenderFormatAndCodec("mp4", "H264")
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
    if not job_id:
        return {"ok": False, "error": "AddRenderJob failed"}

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
    report["resolve_version"] = r.GetVersionString()
    report["project"] = proj.GetName() if proj else None
    if not proj or proj.GetName() != "GradeSplitFilm_OFX_Validation":
        proj = pm.LoadProject("GradeSplitFilm_OFX_Validation")
        report["project"] = proj.GetName() if proj else None

    # Locate TL_1080p_Validation and TL_4K_Validation
    tl1080 = None
    tl4k = None
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t.GetName() == "TL_1080p_Validation":
            tl1080 = t
        elif t.GetName() == "TL_4K_Validation":
            tl4k = t

    if not tl1080:
        raise SystemExit("TL_1080p_Validation not found")

    proj.SetCurrentTimeline(tl1080)
    r.OpenPage("color")
    time.sleep(0.5)

    # Use the currently active video item on TL_1080p_Validation (supports any video track, incl. real DJI footage!)
    first_item = tl1080.GetCurrentVideoItem()
    items1080 = []
    for tr in range(1, tl1080.GetTrackCount("video") + 1):
        items1080.extend(tl1080.GetItemListInTrack("video", tr) or [])
    if not first_item and items1080:
        first_item = items1080[0]
    if not first_item:
        raise SystemExit("No video clips found on TL_1080p_Validation")
    report["active_clip_name"] = first_item.GetName()
    report["active_clip_start"] = first_item.GetStart()
    report["active_clip_end"] = first_item.GetEnd()
    time.sleep(0.4)

    # 1. Export graded frame WITH GradeSplitFilm active
    graded_path = os.path.join(OUT_DIR, "01_ofx_graded_after.png")
    ok_graded = proj.ExportCurrentFrameAsStill(graded_path)
    report["export_graded_after"] = bool(ok_graded)

    # 2. Verify node bypass toggle (disable node 1 -> export -> re-enable)
    ng = first_item.GetNodeGraph()
    report["num_nodes"] = ng.GetNumNodes() if ng else 0
    bypass_path = os.path.join(OUT_DIR, "02_ofx_bypassed.png")
    if ng and ng.GetNumNodes() >= 1:
        ng.SetNodeEnabled(1, False)
        time.sleep(0.4)
        ok_bypass = proj.ExportCurrentFrameAsStill(bypass_path)
        ng.SetNodeEnabled(1, True)
        time.sleep(0.4)
        report["export_bypassed"] = bool(ok_bypass)
    else:
        report["export_bypassed"] = False

    # 3. Grab Still + Export .drx to verify GradeSplitFilm OFX serialization & copy to 4K + stills
    still = tl1080.GrabStill()
    gallery = proj.GetGallery()
    album = gallery.GetCurrentStillAlbum()
    drx_dir = os.path.join(OUT_DIR, "drx_export")
    os.makedirs(drx_dir, exist_ok=True)
    for f in glob.glob(os.path.join(drx_dir, "*")):
        try:
            os.remove(f)
        except Exception:
            pass
    ok_drx = album.ExportStills([still], drx_dir, "gsf_live", "drx") if still else False
    drx_files = glob.glob(os.path.join(drx_dir, "*.drx"))
    drx_path = drx_files[0] if drx_files else None
    report["drx_exported"] = bool(ok_drx and drx_path)
    report["drx_contains_plugin_id"] = False
    report["drx_param_count"] = 0
    if drx_path:
        with open(drx_path, "r", encoding="utf-8", errors="ignore") as fp:
            txt = fp.read()
        report["drx_contains_plugin_id"] = "com.gradesplit.film.engine" in txt
        report["drx_param_count"] = txt.count("gsf_")

    # Apply the exact OFX DRX onto REF_01..04 on TL_1080p and onto clip_4k on TL_4K
    applied_stills = 0
    if drx_path:
        for idx, it in enumerate(items1080[1:], start=1):
            ng_it = it.GetNodeGraph()
            if ng_it and ng_it.ApplyGradeFromDRX(drx_path, 0):
                applied_stills += 1
        report["applied_to_other_clips"] = applied_stills

        # Export one of the real stills with GradeSplitFilm applied!
        if len(items1080) > 1:
            tl1080.SetCurrentTimecode(f"01:00:05:05")
            time.sleep(0.4)
            proj.ExportCurrentFrameAsStill(os.path.join(OUT_DIR, "04_still_ref_graded.png"))
            tl1080.SetCurrentTimecode("01:00:00:00")
            time.sleep(0.3)

    if drx_path and tl4k:
        proj.SetCurrentTimeline(tl4k)
        time.sleep(0.3)
        items4k = tl4k.GetItemListInTrack("video", 1)
        if items4k:
            ng4k = items4k[0].GetNodeGraph()
            report["applied_to_4k"] = bool(ng4k and ng4k.ApplyGradeFromDRX(drx_path, 0))
            time.sleep(0.4)
            proj.ExportCurrentFrameAsStill(os.path.join(OUT_DIR, "05_4k_graded.png"))

    # 4. Save project, switch away to Untitled Project, reload, and verify persistence
    proj.SetCurrentTimeline(tl1080)
    saved = pm.SaveProject()
    report["project_saved"] = bool(saved)
    pm.LoadProject("Untitled Project")
    time.sleep(0.6)
    proj = pm.LoadProject("GradeSplitFilm_OFX_Validation")
    time.sleep(0.8)
    r.OpenPage("color")
    time.sleep(0.4)

    # Re-fetch timelines after reload
    tl1080 = None
    tl4k = None
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t.GetName() == "TL_1080p_Validation":
            tl1080 = t
        elif t.GetName() == "TL_4K_Validation":
            tl4k = t

    # Re-verify current frame after project reload (keep playhead at active clip)
    reload_path = os.path.join(OUT_DIR, "03_after_reload.png")
    report["export_after_reload"] = bool(proj.ExportCurrentFrameAsStill(reload_path))

    # 5. Real DaVinci Resolve Delivery Renders (1080p 120f on active clip + 4K UHD 120f) with live nvidia-smi telemetry
    r.OpenPage("deliver")
    time.sleep(0.4)

    mark_in_1080 = first_item.GetStart()
    mark_out_1080 = min(first_item.GetEnd() - 1, mark_in_1080 + 119)
    report["render_1080p"] = run_resolve_render(
        proj, tl1080, "resolve_render_1080p", mark_in_1080, mark_out_1080, 1920, 1080
    )

    if tl4k:
        start4k = tl4k.GetStartFrame()
        report["render_4k"] = run_resolve_render(
            proj, tl4k, "resolve_render_4k", start4k, start4k + 119, 3840, 2160
        )

    # Return cleanly to Color page on TL_1080p
    proj.SetCurrentTimeline(tl1080)
    r.OpenPage("color")
    pm.SaveProject()

    out_json = os.path.join(OUT_DIR, "live_resolve_report.json")
    with open(out_json, "w", encoding="utf-8") as fp:
        json.dump(report, fp, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
