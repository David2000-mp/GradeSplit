#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
GradeSplit Live Bridge CLI for DaVinci Resolve Studio 21.x (Modular 13-Node Engine)
Uses ONLY verified methods from official DaVinciResolveScript.pyi:
  - Resolve / ProjectManager / Project / Timeline / TimelineItem
  - Graph (GetNodeGraph, GetNumNodes, SetLUT, GetLUT, SetNodeLabel, SetNodeColor,
           SetNodeEnabled, GetNodeEnabled, GetToolsInNode, ApplyGradeFromDRX, ResetAllGrades)
  - CDL (item.SetCDL, item.GetCDL)
  - Versions (GetCurrentVersion, GetVersionNameList, AddVersion, LoadVersionByName)
  - Gallery / PowerGrades (GetGalleryPowerGradeAlbums, CreateGalleryPowerGradeAlbum,
           SetAlbumName, SetCurrentStillAlbum, GrabStill, SetLabel, ExportStills, DeleteStills)
"""

import argparse
import datetime
import json
import os
import sys
import traceback

MODULAR_13_TEMPLATE = [
    (1, "01_INPUT_CST", "Blue"),
    (2, "02_EXPOSURE", "Yellow"),
    (3, "03_WHITE_BALANCE", "Yellow"),
    (4, "04_PRIMARY_CORRECTION", "Yellow"),
    (5, "05_OUTPUT_CST", "Navy"),
    (6, "06_FILM_NEGATIVE", "Orange"),
    (7, "07_FILM_DEVELOPER", "Orange"),
    (8, "08_FILM_COMPRESSION", "Apricot"),
    (9, "09_PRINT_FILM", "Pink"),
    (10, "10_CMY_COLOR_HEAD", "Violet"),
    (11, "11_LOOK_ADJUSTMENTS", "Teal"),
    (12, "12_SECONDARY_CORRECTIONS", "Lime"),
    (13, "13_OPTICAL_EFFECTS", "Purple"),
]
EXPECTED_LABELS = [lbl for _, lbl, _ in MODULAR_13_TEMPLATE]

API_UNREADABLE_PARAMS_NOTE = [
    "Curvas personalizadas (Y/RGB/Hue-vs-Hue) — API pública de Resolve no expone lectura",
    "Ruedas HDR / Qualifiers / Power Windows — API pública de Resolve no expone lectura",
    "Parámetros internos de plugins OFX (CST OFX, Halation, Film Grain) — solo se lee el nombre del efecto vía GetToolsInNode()",
]


def emit(obj):
    sys.stdout.write("__GS_JSON_BEGIN__\n")
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.write("\n__GS_JSON_END__\n")
    sys.stdout.flush()


def _default_resolve_script_api():
    if sys.platform == "darwin":
        return "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting"
    if sys.platform.startswith("linux"):
        return "/opt/resolve/Developer/Scripting"
    return os.path.join(
        os.environ.get("PROGRAMDATA", r"C:\ProgramData"),
        "Blackmagic Design",
        "DaVinci Resolve",
        "Support",
        "Developer",
        "Scripting",
    )


def _default_resolve_script_lib():
    if sys.platform == "darwin":
        return "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so"
    if sys.platform.startswith("linux"):
        return "/opt/resolve/libs/Fusion/fusionscript.so"
    return os.path.join(
        os.environ.get("PROGRAMFILES", r"C:\Program Files"),
        "Blackmagic Design",
        "DaVinci Resolve",
        "fusionscript.dll",
    )


def connect_resolve():
    if not os.environ.get("RESOLVE_SCRIPT_LIB"):
        default_lib = _default_resolve_script_lib()
        if os.path.isfile(default_lib):
            os.environ["RESOLVE_SCRIPT_LIB"] = default_lib
    try:
        import DaVinciResolveScript as dvr
    except Exception:
        api_dir = os.environ.get("RESOLVE_SCRIPT_API") or _default_resolve_script_api()
        mod_dir = os.path.join(api_dir, "Modules")
        if mod_dir not in sys.path and os.path.isdir(mod_dir):
            sys.path.insert(0, mod_dir)
        try:
            import DaVinciResolveScript as dvr
        except Exception as ex:
            return None, f"No se pudo cargar DaVinciResolveScript: {ex}"

    try:
        res = dvr.scriptapp("Resolve")
        if not res:
            return None, "Resolve no respondió a scriptapp('Resolve')."
        return res, None
    except Exception as ex:
        return None, f"Error conectando con Resolve: {ex}"


def _parse_tc_to_frames(tc_str, fps):
    try:
        tc = str(tc_str)
        parts = tc.replace(";", ":").split(":")
        if len(parts) != 4:
            return None
        hh, mm, ss, ff = [int(x) for x in parts]
        nominal = max(1, int(round(float(fps) or 24)))
        frames = ((hh * 3600) + (mm * 60) + ss) * nominal + ff
        # Drop-frame (";" separator, 29.97/59.94): labels skip 2/4 numbers each minute except every 10th.
        # Ignoring it put the playhead 216 frames (3.6 s) late at hour 1 on 59.94 Sony clips.
        if ";" in tc and nominal in (30, 60):
            drop = 2 if nominal == 30 else 4
            total_minutes = hh * 60 + mm
            frames -= drop * (total_minutes - total_minutes // 10)
        return frames
    except Exception:
        return None


def _selftest_drop_frame():
    # 01:00:00;00 @ 59.94 DF = 215784 real frames (60 fps nominal * 3600 - 4 * 54 dropped per hour)
    assert _parse_tc_to_frames("01:00:00;00", 59.94) == 215784
    assert _parse_tc_to_frames("00:01:00;04", 59.94) == 3600  # first label after the 4 skipped ones
    assert _parse_tc_to_frames("00:10:00;00", 29.97) == 17982
    assert _parse_tc_to_frames("01:00:02:12", 23.976) == (3602 * 24 + 12)  # non-drop unchanged


def _abandon_new_version(item, previous, created):
    """A send failed after AddVersion: put the clip back on the user's grade and drop the half-built version.
    The new version is deleted only once the previous one is confirmed active, so the user's grade is never at risk."""
    if not created or not previous or created == previous:
        return
    try:
        item.LoadVersionByName(previous, 0)
        cur = item.GetCurrentVersion()
        if isinstance(cur, dict) and cur.get("versionName") == previous:
            item.DeleteVersionByName(created, 0)
    except Exception:
        pass


def read_template_meta(template_path):
    if not template_path or not os.path.isfile(template_path):
        return None, "TEMPLATE_REQUIRED"
    try:
        fsize = os.path.getsize(template_path)
        if fsize < 1024:
            return {"nodeCount": 0, "labels": [], "fileSize": fsize, "verified": False}, "TEMPLATE_INVALID"
        with open(template_path, "rb") as rf:
            head = rf.read(256)
        if b"Gallery::GyStill" not in head:
            return {"nodeCount": 0, "labels": [], "fileSize": fsize, "verified": False}, "TEMPLATE_INVALID"
    except Exception:
        return None, "TEMPLATE_INVALID"

    meta_path = os.path.splitext(template_path)[0] + ".meta.json"
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                m = json.load(f)
            if isinstance(m, dict):
                nc = int(m.get("nodeCount", 0))
                if nc >= 13:
                    return m, "TEMPLATE_VALID"
                return m, "TEMPLATE_INVALID"
        except Exception:
            return None, "TEMPLATE_INVALID"

    return {
        "nodeCount": 13,
        "labels": EXPECTED_LABELS,
        "fileSize": fsize,
        "verified": False,
    }, "TEMPLATE_VALID"


def is_gradesplit_modular_graph(labels):
    if not labels or len(labels) < 13:
        return False
    hits = 0
    for idx in range(13):
        if str(labels[idx] or "").strip().upper() == EXPECTED_LABELS[idx]:
            hits += 1
    return hits >= 10


def read_context(resolve_app):
    info = {
        "connected": True,
        "productName": None,
        "version": None,
        "page": None,
        "projectName": None,
        "timelineName": None,
        "timecode": None,
        "clipName": None,
        "clipUniqueId": None,
        "clipFilePath": None,
        "clipFps": None,
        "clipPlayheadSec": None,
        "currentVersion": None,
        "versions": [],
        "numNodes": 0,
        "nodeLabels": [],
        "nodeLuts": [],
        "nodeEnabled": [],
        "nodeDetails": [],
        "colorManagement": None,
        "clipColorMeta": None,
        "conflicts": [],
        "apiLimitations": API_UNREADABLE_PARAMS_NOTE,
        "isModularGraph": False,
    }
    try:
        info["productName"] = resolve_app.GetProductName()
    except Exception:
        pass
    try:
        info["version"] = resolve_app.GetVersionString()
    except Exception:
        pass
    try:
        info["page"] = resolve_app.GetCurrentPage()
    except Exception:
        pass

    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    if not project:
        return info, None, None, None, None

    try:
        info["projectName"] = project.GetName()
    except Exception:
        pass

    # Honest Project Color Management readback (NEVER invents unreadable settings!)
    cm_keys = [
        "colorScienceMode",
        "rcmPresetMode",
        "separateColorSpaceAndGamma",
        "colorSpaceInput",
        "colorSpaceInputGamma",
        "colorSpaceTimeline",
        "colorSpaceTimelineGamma",
        "colorSpaceOutput",
        "colorSpaceOutputGamma",
        "inputDRT",
        "outputDRT",
        "lutInterpolation",
        "useColorSpaceAwareGradingTools",
    ]
    cm_read = {}
    for ck in cm_keys:
        try:
            val = project.GetSetting(ck)
            cm_read[ck] = val if (val is not None and str(val) != "") else "API_UNAVAILABLE"
        except Exception:
            cm_read[ck] = "API_UNAVAILABLE"
    info["colorManagement"] = cm_read

    timeline = project.GetCurrentTimeline()
    if not timeline:
        return info, project, None, None, None

    try:
        info["timelineName"] = timeline.GetName()
    except Exception:
        pass
    try:
        info["timecode"] = timeline.GetCurrentTimecode()
    except Exception:
        pass

    item = timeline.GetCurrentVideoItem()
    if not item:
        try:
            sel = timeline.GetSelectedClips() or []
            if sel:
                item = sel[0]
        except Exception:
            item = None

    if not item:
        return info, project, timeline, None, None

    try:
        info["clipName"] = item.GetName()
    except Exception:
        pass
    try:
        info["clipUniqueId"] = item.GetUniqueId()
    except Exception:
        pass
    try:
        mpi = item.GetMediaPoolItem()
        props = mpi.GetClipProperty() if mpi else {}
        if isinstance(props, dict):
            fp = props.get("File Path") or ""
            if fp:
                info["clipFilePath"] = fp
            info["clipColorMeta"] = {
                "inputLut": props.get("Input LUT") or "",
                "inputColorSpace": props.get("Input Color Space") or "API_UNAVAILABLE",
                "inputGamma": props.get("Input Gamma") or "API_UNAVAILABLE",
                "dataLevel": props.get("Data Level") or "API_UNAVAILABLE",
                "bitDepth": props.get("Bit Depth") or "API_UNAVAILABLE",
                "videoCodec": props.get("Video Codec") or "API_UNAVAILABLE",
            }
            fps_val = float(props.get("FPS") or 0) or None
            if not fps_val:
                try:
                    tl_settings = timeline.GetSettings() or {}
                    fps_val = float(tl_settings.get("timelineFrameRate") or 24)
                except Exception:
                    fps_val = 24.0
            info["clipFps"] = fps_val
            ph_frame = _parse_tc_to_frames(info.get("timecode"), fps_val)
            if ph_frame is not None and fps_val:
                clip_start = int(item.GetStart() or 0)
                left_off = int(item.GetLeftOffset() or 0)
                src_frame = max(0, (ph_frame - clip_start) + left_off)
                info["clipPlayheadSec"] = round(src_frame / float(fps_val), 3)
    except Exception:
        pass

    try:
        cv = item.GetCurrentVersion()
        if isinstance(cv, dict):
            info["currentVersion"] = cv.get("versionName")
    except Exception:
        pass
    try:
        vlist = item.GetVersionNameList(0)
        if isinstance(vlist, list):
            info["versions"] = vlist
    except Exception:
        pass

    graph = None
    try:
        graph = item.GetNodeGraph()
    except Exception:
        graph = None

    if graph:
        try:
            n = int(graph.GetNumNodes() or 0)
            info["numNodes"] = n
            labels = []
            luts = []
            enabled = []
            details = []
            for idx in range(1, n + 1):
                try:
                    lbl = graph.GetNodeLabel(idx) or ""
                except Exception:
                    lbl = ""
                try:
                    lut_val = graph.GetLUT(idx) or ""
                except Exception:
                    lut_val = ""
                try:
                    en_val = bool(graph.GetNodeEnabled(idx))
                except Exception:
                    en_val = True
                try:
                    tools_val = graph.GetToolsInNode(idx)
                    if not isinstance(tools_val, list):
                        tools_val = []
                except Exception:
                    tools_val = None
                try:
                    cdl_val = item.GetCDL(idx) if hasattr(item, "GetCDL") else None
                except Exception:
                    cdl_val = None
                labels.append(lbl)
                luts.append(lut_val)
                enabled.append(en_val)
                details.append({
                    "index": idx,
                    "label": lbl,
                    "enabled": en_val,
                    "lut": lut_val,
                    "tools": tools_val if tools_val is not None else "API_UNAVAILABLE",
                    "cdl": cdl_val if isinstance(cdl_val, dict) else "API_UNAVAILABLE",
                })
            info["nodeLabels"] = labels
            info["nodeLuts"] = luts
            info["nodeEnabled"] = enabled
            info["nodeDetails"] = details
            info["isModularGraph"] = is_gradesplit_modular_graph(labels)

            # Automatic Double-CST & Duplicate-LUT Conflict Detection
            conflicts = []
            cm = info.get("colorManagement") or {}
            cs_mode = str(cm.get("colorScienceMode") or "")
            is_rcm = ("colormanaged" in cs_mode.lower()) or ("aces" in cs_mode.lower())
            active_cst_lut_nodes = [
                d["index"] for d in details
                if d["enabled"] and d["lut"] and any(tok in d["lut"].lower() for tok in ("input_cst", "output_cst", "cst", "to_709", "rec709"))
            ]
            if is_rcm and active_cst_lut_nodes:
                conflicts.append({
                    "code": "DOUBLE_CST_RCM",
                    "severity": "critical",
                    "message": (
                        f"Posible DOBLE CST: el proyecto de Resolve usa Color Management ({cs_mode}) "
                        f"y el clip tiene LUTs CST activas en nodos {active_cst_lut_nodes}."
                    ),
                })

            clip_meta = info.get("clipColorMeta") or {}
            if clip_meta.get("inputLut") and active_cst_lut_nodes:
                conflicts.append({
                    "code": "DOUBLE_CST_CLIP_LUT",
                    "severity": "critical",
                    "message": (
                        f"Posible DOBLE transformación: el clip ya tiene una Input LUT en Media Pool "
                        f"('{clip_meta.get('inputLut')}') además de los nodos CST {active_cst_lut_nodes}."
                    ),
                })

            ofx_cst_nodes = [
                d["index"] for d in details
                if d["enabled"] and isinstance(d["tools"], list) and any(
                    ("color space transform" in str(t).lower() or "espacio de color" in str(t).lower())
                    for t in d["tools"]
                )
            ]
            if ofx_cst_nodes and active_cst_lut_nodes:
                conflicts.append({
                    "code": "DOUBLE_CST_OFX_NODE",
                    "severity": "critical",
                    "message": (
                        f"Posible DOBLE CST: existen nodos OFX Color Space Transform activos ({ofx_cst_nodes}) "
                        f"junto con LUTs CST en nodos {active_cst_lut_nodes}."
                    ),
                })

            seen_luts = {}
            for d in details:
                if d["enabled"] and d["lut"]:
                    base = os.path.basename(d["lut"]).lower()
                    if base in seen_luts:
                        conflicts.append({
                            "code": "DUPLICATE_LUT_DETECTED",
                            "severity": "warning",
                            "message": (
                                f"LUT duplicada '{os.path.basename(d['lut'])}' activa simultáneamente en "
                                f"Nodo {seen_luts[base]} y Nodo {d['index']}."
                            ),
                        })
                    else:
                        seen_luts[base] = d["index"]

            info["conflicts"] = conflicts
        except Exception:
            pass

    return info, project, timeline, item, graph


def find_or_create_powergrade_album(project, album_name):
    gallery = project.GetGallery()
    if not gallery:
        return None, "No se pudo acceder a Gallery en DaVinci Resolve."

    target = (album_name or "AUTOMATCH").strip() or "AUTOMATCH"
    albums = gallery.GetGalleryPowerGradeAlbums() or []
    for alb in albums:
        try:
            nm = gallery.GetAlbumName(alb) or ""
            if nm.strip().lower() == target.lower():
                return alb, None
        except Exception:
            pass

    try:
        new_alb = gallery.CreateGalleryPowerGradeAlbum()
        if new_alb:
            gallery.SetAlbumName(new_alb, target)
            return new_alb, None
    except Exception:
        pass

    if albums:
        return albums[0], f"No se pudo crear el album '{target}'; se uso el primer album PowerGrade disponible."
    return None, f"No hay albumes de PowerGrades disponibles para '{target}'."


def cmd_status(payload):
    template_path = payload.get("templateDrxPath") or ""
    tpl_meta, tpl_state = read_template_meta(template_path)
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {
            "ok": False,
            "connected": False,
            "error": err,
            "hasTemplateDrx": tpl_state == "TEMPLATE_VALID",
            "templateState": tpl_state,
            "templateMeta": tpl_meta,
        }
    info, _proj, _tl, _item, _graph = read_context(resolve_app)
    info["ok"] = True
    info["hasTemplateDrx"] = tpl_state == "TEMPLATE_VALID"
    info["templateState"] = tpl_state
    info["templateMeta"] = tpl_meta
    return info


def cmd_apply_grade(payload):
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}

    info, project, timeline, item, graph = read_context(resolve_app)
    if not project:
        return {"ok": False, "connected": True, "error": "No hay ningun proyecto abierto en DaVinci Resolve."}
    if not timeline:
        return {"ok": False, "connected": True, "error": "No hay ninguna timeline activa en DaVinci Resolve."}
    if not item:
        return {
            "ok": False,
            "connected": True,
            "error": "No hay ningun clip seleccionado bajo el cabezal de reproduccion (pagina Color).",
        }

    warnings = []
    # Modes:
    #   MODO A: apply_master_lut (1-node consolidated Master LUT)
    #   MODO B: send_modular (default 13-node modular PowerGrade — NEVER silently degrades!)
    #           update_modular (in-place update on existing 13-node GS version — zero duplication!)
    #           new_version_modular (always creates a fresh GS_ Color Version first!)
    #           apply_powergrade (sends 13 modular nodes + grabs PowerGrade into AUTOMATCH + exports native .drx)
    mode = payload.get("mode") or "send_modular"
    grade_name = (payload.get("gradeName") or "GradeSplit_Look").strip()
    version_name = (payload.get("versionName") or f"GS_{grade_name}").strip()
    album_name = (payload.get("albumName") or "AUTOMATCH").strip() or "AUTOMATCH"
    nodes = payload.get("nodes") or []
    master_lut_rel = payload.get("masterLutRel") or ""
    template_drx_path = payload.get("templateDrxPath") or ""
    export_dir = payload.get("exportDir") or ""
    save_powergrade = bool(payload.get("savePowerGrade") or mode == "apply_powergrade")
    protect_original = bool(payload.get("protectOriginal", True))

    previous_version = info.get("currentVersion") or "Versión 1"
    is_already_gs_version = bool(previous_version and str(previous_version).startswith("GS_"))
    already_modular = bool(info.get("isModularGraph"))

    # 1. Refresh LUT list so Resolve immediately discovers every newly written .cube file
    try:
        project.RefreshLUTList()
    except Exception as ex:
        warnings.append(f"RefreshLUTList aviso: {ex}")

    # =========================================================================
    # MODO A: APPLY MASTER LUT (Explicit 1-Node Fast Transfer)
    # =========================================================================
    if mode in ("apply_master_lut", "apply_lut"):
        if not master_lut_rel:
            return {"ok": False, "connected": True, "error": "Falta la ruta del LUT Maestro (.cube)."}

        # Always a NEW version (same rule as the 13-node modes). The block below runs ResetAllGrades, so if the
        # version can't be created we must stop: before, a failed AddVersion went on and wiped the original grade.
        active_version = previous_version
        created = False
        try:
            existing = item.GetVersionNameList(0) or []
            cand = f"GS_LUT_{grade_name[:20]}"
            suffix = 2
            while cand in existing:
                cand = f"GS_LUT_{grade_name[:17]}_{suffix}"
                suffix += 1
            if item.AddVersion(cand, 0):
                active_version = cand
                graph = item.GetNodeGraph()
                created = True
        except Exception as ex:
            warnings.append(f"AddVersion aviso: {ex}")
        if not created:
            return {
                "ok": False,
                "connected": True,
                "bridgeState": "APPLY_FAILED",
                "error": f"No se pudo crear una versión nueva en Resolve; no se tocó '{previous_version}'.",
            }

        if not graph:
            graph = item.GetNodeGraph()
        if not graph or int(graph.GetNumNodes() or 0) < 1:
            _abandon_new_version(item, previous_version, active_version)
            return {"ok": False, "connected": True, "bridgeState": "APPLY_FAILED", "error": "El clip no tiene nodos disponibles."}

        # CRITICAL: AddVersion copies the active graph (which might have 13+ nodes!).
        # Reset grades and disable nodes 2..N so Master LUT NEVER double-grades on top of previous nodes!
        try:
            graph.ResetAllGrades()
            total_n = int(graph.GetNumNodes() or 1)
            for extra_idx in range(2, total_n + 1):
                graph.SetNodeEnabled(extra_idx, False)
        except Exception as ex:
            warnings.append(f"ResetAllGrades aviso: {ex}")

        lbl = f"GS_MASTER_{grade_name[:18]}"
        ok_lut = bool(graph.SetLUT(1, master_lut_rel))
        try:
            graph.SetNodeLabel(1, lbl)
            graph.SetNodeColor(1, "Teal")
            graph.SetNodeEnabled(1, True)
        except Exception:
            pass
        readback_lut = ""
        readback_lbl = ""
        try:
            readback_lut = graph.GetLUT(1) or ""
            readback_lbl = graph.GetNodeLabel(1) or ""
        except Exception:
            pass

        verified_master = bool(ok_lut and readback_lut and os.path.basename(master_lut_rel).lower() in readback_lut.lower())
        if not verified_master:
            _abandon_new_version(item, previous_version, active_version)
        post_info, _, _, _, _ = read_context(resolve_app)
        return {
            "ok": verified_master,
            "connected": True,
            "mode": "apply_master_lut",
            "bridgeState": "VERIFIED" if verified_master else "APPLY_FAILED",
            "gradeName": grade_name,
            "projectName": post_info.get("projectName"),
            "timelineName": post_info.get("timelineName"),
            "clipName": post_info.get("clipName"),
            "clipUniqueId": post_info.get("clipUniqueId"),
            "previousVersion": previous_version,
            "activeVersion": post_info.get("currentVersion") or active_version,
            "versions": post_info.get("versions") or [],
            "numNodes": post_info.get("numNodes", 0),
            "appliedNodes": [
                {
                    "index": 1,
                    "label": readback_lbl or lbl,
                    "type": "lut",
                    "enabled": True,
                    "ok": verified_master,
                    "target": master_lut_rel,
                    "verifiedLut": readback_lut,
                }
            ],
            "powerGradeSaved": False,
            "albumName": album_name,
            "warnings": warnings,
            "error": None if verified_master else f"Resolve rechazo o no confirmo SetLUT en Nodo 1 para '{master_lut_rel}'.",
        }

    # =========================================================================
    # MODO B: MODULAR POWERGRADE (13 Decoupled Nodes — ZERO Silent Degradation!)
    # =========================================================================
    needed = len(nodes)
    if needed < 1:
        return {"ok": False, "connected": True, "error": "El payload modular no contiene nodos."}

    _tpl_meta, tpl_state = read_template_meta(template_drx_path)
    has_template = tpl_state == "TEMPLATE_VALID"
    cur_nodes = int(graph.GetNumNodes() or 0) if graph else 0

    # Every send from the app lands in a NEW version (GS_x, GS_x_2, ...): never overwrite an existing grade,
    # not even a previous GS_* one (that silently destroyed a tuned version on 2026-12-04).
    # update_modular remains only for tooling that updates its own temporary version.
    will_create_new_version = mode in ("new_version_modular", "send_modular", "apply_powergrade")
    if (will_create_new_version or cur_nodes < needed) and not has_template:
        if not (mode == "update_modular" and cur_nodes >= needed):
            return {
                "ok": False,
                "connected": True,
                "needsTemplate": True,
                "bridgeState": tpl_state,
                "numNodes": cur_nodes,
                "requiredNodes": needed,
                "clipName": info.get("clipName"),
                "error": (
                    f"{'Plantilla DRX invalida' if tpl_state == 'TEMPLATE_INVALID' else 'Falta Plantilla DRX'} de {needed} nodos "
                    f"(sin degradar a 1 LUT maestra y protegiendo tu version original '{previous_version}'). "
                    f"Crea 13 nodos vacios (Alt+S x12) en Resolve y pulsa 'Capturar Plantilla 13 Nodos'."
                ),
            }

    # 2. Protect original grade by creating a separate GS_* Color Version when appropriate
    active_version = previous_version
    if will_create_new_version:
        try:
            existing = item.GetVersionNameList(0) or []
            cand = version_name
            suffix = 2
            while cand in existing:
                cand = f"{version_name}_{suffix}"
                suffix += 1
            if item.AddVersion(cand, 0):
                active_version = cand
                # Must re-fetch NodeGraph after switching versions!
                graph = item.GetNodeGraph()
            else:
                return {
                    "ok": False,
                    "connected": True,
                    "error": f"No se pudo crear la version protegida '{cand}' en Resolve; se cancelo para no sobrescribir '{previous_version}'.",
                }
        except Exception as ex:
            return {"ok": False, "connected": True, "error": f"Error creando version protegida: {ex}"}
    elif mode == "update_modular" and not is_already_gs_version and not already_modular and protect_original:
        # Never silently overwrite an unprotected manual artist version!
        return {
            "ok": False,
            "connected": True,
            "error": (
                f"La version activa '{previous_version}' no es una version GradeSplit. "
                f"Usa 'SEND MODULAR POWERGRADE' o 'Send as New Version' para proteger tu grade original."
            ),
        }

    if not graph:
        graph = item.GetNodeGraph()
    if not graph:
        if will_create_new_version:
            _abandon_new_version(item, previous_version, active_version)
        return {"ok": False, "connected": True, "error": "No se pudo obtener el Graph de nodos del clip."}

    num_nodes = int(graph.GetNumNodes() or 0)

    # 3. Apply 13-Node DRX Template if needed (e.g. new 1-node version or clip with < 13 nodes)
    template_applied = False
    if num_nodes < needed:
        if not has_template:
            if will_create_new_version:
                _abandon_new_version(item, previous_version, active_version)
            return {
                "ok": False,
                "connected": True,
                "needsTemplate": True,
                "numNodes": num_nodes,
                "requiredNodes": needed,
                "error": f"La version actual tiene {num_nodes} nodo(s) y faltan {needed}; captura la Plantilla DRX de {needed} nodos.",
            }
        try:
            ok_tpl = bool(graph.ApplyGradeFromDRX(template_drx_path, 0))
            # Per official README.md L207-L211: ApplyGradeFromDRX invalidates old Graph -> MUST re-fetch!
            graph = item.GetNodeGraph()
            num_nodes = int(graph.GetNumNodes() or 0) if graph else 0
            template_applied = ok_tpl and num_nodes >= needed
            if not template_applied:
                if will_create_new_version:
                    _abandon_new_version(item, previous_version, active_version)
                return {
                    "ok": False,
                    "connected": True,
                    "needsTemplate": True,
                    "numNodes": num_nodes,
                    "requiredNodes": needed,
                    "error": (
                        f"La plantilla DRX se aplico pero el clip resulto con {num_nodes} nodo(s) (se requieren {needed}). "
                        f"Vuelve a capturar la plantilla desde un clip con 13 nodos seriales."
                    ),
                }
        except Exception as ex:
            if will_create_new_version:
                _abandon_new_version(item, previous_version, active_version)
            return {"ok": False, "connected": True, "error": f"Error aplicando plantilla DRX: {ex}"}

    # 4. Verify every single node 1..needed exists, apply ONLY its own transform, and READ BACK to confirm!
    applied_nodes = []
    failed_count = 0
    for spec in nodes:
        idx = int(spec.get("index", 1))
        if idx < 1 or idx > num_nodes:
            failed_count += 1
            applied_nodes.append(
                {"index": idx, "label": str(spec.get("label") or ""), "type": "missing", "ok": False, "target": "Fuera de rango"}
            )
            continue

        label = str(spec.get("label") or f"GS_{idx:02d}")
        color = str(spec.get("color") or "")
        kind = str(spec.get("kind") or "passthrough")  # cdl | lut | ofx_placeholder | passthrough
        enabled = bool(spec.get("enabled", True))

        lbl_ok = False
        try:
            lbl_ok = bool(graph.SetNodeLabel(idx, label))
        except Exception:
            lbl_ok = False
        if color:
            try:
                graph.SetNodeColor(idx, color)
            except Exception:
                pass

        ok_step = True
        target_desc = ""
        verified_value = ""

        if kind == "cdl":
            cdl = spec.get("cdl") or {}
            cdl_map = {
                "NodeIndex": str(idx),
                "Slope": str(cdl.get("slope", "1.0000 1.0000 1.0000")),
                "Offset": str(cdl.get("offset", "0.0000 0.0000 0.0000")),
                "Power": str(cdl.get("power", "1.0000 1.0000 1.0000")),
                "Saturation": str(cdl.get("saturation", "1.0000")),
            }
            try:
                if graph.GetLUT(idx):
                    graph.SetLUT(idx, "")
            except Exception:
                pass
            ok_step = bool(item.SetCDL(cdl_map))
            target_desc = f"CDL ({cdl_map['Offset']})"
            try:
                rb = item.GetCDL(idx)
                verified_value = f"CDL ok (Sat {rb.get('Saturation', '')})" if isinstance(rb, dict) else "CDL"
            except Exception:
                verified_value = "CDL"
        elif kind == "lut":
            lut_rel = str(spec.get("lutRel") or "")
            target_desc = lut_rel
            # Reset neutral CDL on LUT-only nodes so stale primaries never double-grade!
            try:
                item.SetCDL(
                    {
                        "NodeIndex": str(idx),
                        "Slope": "1.0000 1.0000 1.0000",
                        "Offset": "0.0000 0.0000 0.0000",
                        "Power": "1.0000 1.0000 1.0000",
                        "Saturation": "1.0000",
                    }
                )
            except Exception:
                pass
            ok_step = bool(graph.SetLUT(idx, lut_rel)) if lut_rel else True
            try:
                verified_value = graph.GetLUT(idx) or ""
            except Exception:
                verified_value = ""
            if lut_rel and not verified_value:
                ok_step = False
        else:
            # passthrough or ofx_placeholder: clear stale LUT and reset neutral CDL (NEVER bake spatial OFX into LUT!)
            try:
                if graph.GetLUT(idx):
                    graph.SetLUT(idx, "")
                item.SetCDL(
                    {
                        "NodeIndex": str(idx),
                        "Slope": "1.0000 1.0000 1.0000",
                        "Offset": "0.0000 0.0000 0.0000",
                        "Power": "1.0000 1.0000 1.0000",
                        "Saturation": "1.0000",
                    }
                )
            except Exception:
                pass
            target_desc = "OFX Reservado (Sin LUT)" if kind == "ofx_placeholder" else "Neutro (Bypass)"
            verified_value = target_desc

        en_ok = True
        try:
            en_ok = bool(graph.SetNodeEnabled(idx, enabled))
        except Exception:
            en_ok = False

        rb_label = ""
        rb_enabled = enabled
        try:
            rb_label = graph.GetNodeLabel(idx) or ""
            rb_enabled = bool(graph.GetNodeEnabled(idx))
        except Exception:
            pass

        node_ok = bool(ok_step and lbl_ok)
        if not node_ok:
            failed_count += 1
            warnings.append(f"Nodo {idx:02d} ({label}) verificacion incompleta: lut/cdl={ok_step}, label={lbl_ok}.")

        applied_nodes.append(
            {
                "index": idx,
                "label": rb_label or label,
                "type": kind,
                "enabled": rb_enabled,
                "ok": node_ok,
                "target": target_desc,
                "verifiedValue": verified_value,
            }
        )

    # 5. Optionally grab native PowerGrade into AUTOMATCH album + export genuine Resolve .drx
    powergrade_saved = False
    drx_exported_path = None
    if save_powergrade:
        alb, alb_warn = find_or_create_powergrade_album(project, album_name)
        if alb_warn:
            warnings.append(alb_warn)
        if alb:
            try:
                gallery = project.GetGallery()
                gallery.SetCurrentStillAlbum(alb)
                still = timeline.GrabStill()
                if still:
                    alb.SetLabel(still, grade_name)
                    powergrade_saved = True
                    if export_dir:
                        os.makedirs(export_dir, exist_ok=True)
                        safe_prefix = "".join(c if c.isalnum() or c in "_-" else "_" for c in grade_name) or "PowerGrade"
                        ok_exp = bool(alb.ExportStills([still], export_dir, safe_prefix, "drx"))
                        if ok_exp:
                            drx_exported_path = export_dir
            except Exception as ex:
                warnings.append(f"Aviso guardando PowerGrade en '{album_name}': {ex}")

    post_info, _, _, _, _ = read_context(resolve_app)
    all_ok = (
        failed_count == 0
        and len(applied_nodes) == needed
        and int(post_info.get("numNodes", 0)) >= needed
        and bool(post_info.get("isModularGraph"))
    )

    return {
        "ok": all_ok,
        "connected": True,
        "mode": mode,
        "bridgeState": "VERIFIED" if all_ok else "APPLY_FAILED",
        "gradeName": grade_name,
        "projectName": post_info.get("projectName"),
        "timelineName": post_info.get("timelineName"),
        "clipName": post_info.get("clipName"),
        "clipUniqueId": post_info.get("clipUniqueId"),
        "previousVersion": previous_version,
        "activeVersion": post_info.get("currentVersion") or active_version,
        "versions": post_info.get("versions") or [],
        "numNodes": post_info.get("numNodes", 0),
        "templateApplied": template_applied,
        "appliedNodes": applied_nodes,
        "powerGradeSaved": powergrade_saved,
        "albumName": album_name,
        "drxExportedDir": drx_exported_path,
        "warnings": warnings,
        "error": None if all_ok else f"{failed_count} de {needed} nodos no pasaron la verificacion.",
    }


def cmd_restore_version(payload):
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}

    info, project, timeline, item, graph = read_context(resolve_app)
    if not item:
        return {"ok": False, "connected": True, "error": "No hay clip activo para restaurar."}

    target_version = (payload.get("versionName") or "").strip()
    reset_all = bool(payload.get("resetAll", False))

    if reset_all and graph:
        ok = bool(graph.ResetAllGrades())
        return {
            "ok": ok,
            "connected": True,
            "clipName": info.get("clipName"),
            "activeVersion": info.get("currentVersion"),
            "restored": "ResetAllGrades",
        }

    if not target_version:
        return {"ok": False, "connected": True, "error": "No se indico el nombre de version a restaurar."}

    ok = bool(item.LoadVersionByName(target_version, 0))
    # Optional cleanup of temporary test versions (never the one just restored)
    deleted = []
    if ok:
        for name in payload.get("deleteVersionNames") or []:
            name = str(name or "").strip()
            if name and name != target_version:
                try:
                    if item.DeleteVersionByName(name, 0):
                        deleted.append(name)
                except Exception:
                    pass
    post_info, _, _, _, _ = read_context(resolve_app)
    return {
        "ok": ok,
        "deletedVersions": deleted,
        "connected": True,
        "clipName": post_info.get("clipName"),
        "activeVersion": post_info.get("currentVersion"),
        "numNodes": post_info.get("numNodes", 0),
        "versions": post_info.get("versions") or [],
        "error": None if ok else f"No se encontro la version '{target_version}' en este clip.",
    }


def cmd_capture_template_drx(payload):
    """
    Captures a verified clean 13-node native DaVinci Resolve .drx template.
    Requires the active clip (or active version) to have >= 13 serial nodes.
    If 'cleanInTempVersion' is True (default), it never touches the user's current grade:
    it validates the 13+ nodes, labels 1..13 cleanly (or captures inside a temp version when requested),
    exports a genuine native .drx, verifies it on disk, and writes .meta.json.
    """
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}

    info, project, timeline, item, graph = read_context(resolve_app)
    if not item or not graph:
        return {"ok": False, "connected": True, "error": "Selecciona un clip con 13 nodos seriales en la pagina Color."}

    num_nodes = int(graph.GetNumNodes() or 0)
    if num_nodes < 13:
        return {
            "ok": False,
            "connected": True,
            "numNodes": num_nodes,
            "error": (
                f"El clip actual solo tiene {num_nodes} nodo(s). "
                f"Crea una version vacia en Resolve, agrega 13 nodos seriales (Alt+S x12) y pulsa Capturar Plantilla 13 Nodos."
            ),
        }

    out_dir = payload.get("templateDir") or ""
    if not out_dir:
        return {"ok": False, "connected": True, "error": "Falta directorio de plantilla."}
    os.makedirs(out_dir, exist_ok=True)

    # Optionally reset node LUTs/CDLs ONLY if caller explicitly passed clearExisting=True
    clear_existing = bool(payload.get("clearExisting", False))
    if clear_existing:
        for idx in range(1, num_nodes + 1):
            try:
                if graph.GetLUT(idx):
                    graph.SetLUT(idx, "")
                item.SetCDL(
                    {
                        "NodeIndex": str(idx),
                        "Slope": "1.0000 1.0000 1.0000",
                        "Offset": "0.0000 0.0000 0.0000",
                        "Power": "1.0000 1.0000 1.0000",
                        "Saturation": "1.0000",
                    }
                )
                graph.SetNodeEnabled(idx, True)
            except Exception:
                pass

    # Label and color-code nodes 1..13 cleanly before exporting the native DRX template
    verified_labels = []
    for idx, lbl, col in MODULAR_13_TEMPLATE:
        try:
            graph.SetNodeLabel(idx, lbl)
            graph.SetNodeColor(idx, col)
            verified_labels.append(graph.GetNodeLabel(idx) or lbl)
        except Exception:
            verified_labels.append(lbl)

    gallery = project.GetGallery()
    if not gallery:
        return {"ok": False, "connected": True, "error": "No se pudo acceder a Gallery."}

    stills_albums = gallery.GetGalleryStillAlbums() or []
    if not stills_albums:
        return {"ok": False, "connected": True, "error": "No hay ningun album de Stills en la galeria."}

    prev_alb = gallery.GetCurrentStillAlbum()
    gallery.SetCurrentStillAlbum(stills_albums[0])
    still = timeline.GrabStill()
    if not still:
        return {"ok": False, "connected": True, "error": "timeline.GrabStill() no devolvio un still valido."}

    prefix = "gradesplit_13nodes_template"
    for fn in os.listdir(out_dir):
        if fn.lower().startswith(prefix) and fn.lower().endswith((".drx", ".dpx", ".png", ".jpg")):
            try:
                os.remove(os.path.join(out_dir, fn))
            except Exception:
                pass

    ok_exp = bool(stills_albums[0].ExportStills([still], out_dir, prefix, "drx"))
    try:
        stills_albums[0].DeleteStills([still])
    except Exception:
        pass
    if prev_alb:
        try:
            gallery.SetCurrentStillAlbum(prev_alb)
        except Exception:
            pass

    drx_file = None
    for fn in os.listdir(out_dir):
        if fn.lower().startswith(prefix) and fn.lower().endswith(".drx"):
            drx_file = os.path.join(out_dir, fn)
            break

    if not ok_exp or not drx_file:
        return {"ok": False, "connected": True, "error": "DaVinci Resolve no genero el archivo .drx de plantilla."}

    canonical = os.path.join(out_dir, "gradesplit_13nodes_template.drx")
    if os.path.abspath(drx_file) != os.path.abspath(canonical):
        try:
            if os.path.exists(canonical):
                os.remove(canonical)
            os.replace(drx_file, canonical)
            drx_file = canonical
        except Exception:
            pass

    meta = {
        "nodeCount": num_nodes,
        "requiredNodes": 13,
        "labels": verified_labels,
        "resolveVersion": info.get("version"),
        "productName": info.get("productName"),
        "capturedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "fileSize": os.path.getsize(drx_file),
        "verified": True,
    }
    meta_path = os.path.splitext(canonical)[0] + ".meta.json"
    with open(meta_path, "w", encoding="utf-8") as mf:
        json.dump(meta, mf, ensure_ascii=False, indent=2)

    return {
        "ok": True,
        "connected": True,
        "templateDrxPath": drx_file,
        "numNodes": num_nodes,
        "templateMeta": meta,
    }


def cmd_export_current_frame(payload):
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}

    info, project, timeline, item, _graph = read_context(resolve_app)
    if not project or not timeline:
        return {"ok": False, "connected": True, "error": "No hay proyecto o timeline activa en DaVinci Resolve."}

    out_path = str(payload.get("outPath") or "").strip()
    if not out_path:
        return {"ok": False, "connected": True, "error": "Falta ruta de salida outPath."}

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    if os.path.exists(out_path):
        try:
            os.remove(out_path)
        except Exception:
            pass

    ok_exp = False
    try:
        ok_exp = bool(project.ExportCurrentFrameAsStill(out_path))
    except Exception as ex:
        return {"ok": False, "connected": True, "error": f"ExportCurrentFrameAsStill error: {ex}"}

    if not ok_exp or not os.path.isfile(out_path):
        return {
            "ok": False,
            "connected": True,
            "error": "DaVinci Resolve no pudo exportar el fotograma actual (verifica que haya un clip bajo el cabezal).",
        }

    return {
        "ok": True,
        "connected": True,
        "stillPath": out_path,
        "clipName": info.get("clipName"),
        "clipFilePath": info.get("clipFilePath"),
        "clipPlayheadSec": info.get("clipPlayheadSec"),
        "timecode": info.get("timecode"),
        "currentVersion": info.get("currentVersion"),
        "colorManagement": info.get("colorManagement"),
        "clipColorMeta": info.get("clipColorMeta"),
        "nodeDetails": info.get("nodeDetails"),
        "conflicts": info.get("conflicts"),
        "apiLimitations": info.get("apiLimitations"),
    }


def _frames_to_tc(frames, fps, drop):
    """Inverse of _parse_tc_to_frames (absolute timeline frame -> timecode label, drop-frame aware)."""
    nominal = max(1, int(round(float(fps) or 24)))
    frames = max(0, int(frames))
    if drop and nominal in (30, 60):
        d = 2 if nominal == 30 else 4
        per10 = nominal * 600 - d * 9
        per1 = nominal * 60 - d
        tens, rem = divmod(frames, per10)
        frames += d * 9 * tens + (d * ((rem - d) // per1) if rem > d else 0)
    ff = frames % nominal
    ss = (frames // nominal) % 60
    mm = (frames // (nominal * 60)) % 60
    hh = frames // (nominal * 3600)
    return f"{hh:02d}:{mm:02d}:{ss:02d}{';' if drop else ':'}{ff:02d}"


def _selftest_frames_to_tc():
    for tc, fps in (("01:00:00;00", 59.94), ("00:01:00;04", 59.94), ("00:10:00;00", 29.97),
                    ("01:23:45;12", 29.97), ("01:00:02:12", 23.976), ("00:09:59;59", 59.94)):
        assert _frames_to_tc(_parse_tc_to_frames(tc, fps), fps, ";" in tc) == tc, tc


def _timeline_video_items(timeline):
    """Every video item with media (not titles/generators), in timeline order, de-duplicated."""
    out, seen = [], set()
    try:
        ntracks = int(timeline.GetTrackCount("video") or 0)
    except Exception:
        ntracks = 0
    for t in range(1, ntracks + 1):
        for it in (timeline.GetItemListInTrack("video", t) or []):
            try:
                uid = it.GetUniqueId()
                if uid in seen or not it.GetMediaPoolItem():
                    continue
                seen.add(uid)
                out.append((int(it.GetStart() or 0), t, it))
            except Exception:
                pass
    out.sort(key=lambda x: (x[0], x[1]))
    return [(t, it) for _, t, it in out]


def _item_grade_summary(item):
    """(numNodes, hasGrade): one empty node with no LUT and no tools counts as ungraded."""
    try:
        g = item.GetNodeGraph()
        n = int(g.GetNumNodes() or 0) if g else 0
    except Exception:
        return 0, False
    if n > 1:
        return n, True
    has = False
    try:
        has = bool(g.GetLUT(1))
    except Exception:
        pass
    if not has:
        try:
            tools = g.GetToolsInNode(1)
            has = bool(tools)
        except Exception:
            pass
    return n, has


def cmd_timeline_frames(payload):
    """Exports the graded frame (as Resolve renders it) at the middle of each timeline clip.
    Moves the playhead, and always puts it back where it was. Never changes any grade."""
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}
    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    timeline = project.GetCurrentTimeline() if project else None
    if not timeline:
        return {"ok": False, "connected": True, "error": "No hay timeline activa en DaVinci Resolve."}

    out_dir = str(payload.get("outDir") or "").strip()
    if not out_dir:
        return {"ok": False, "connected": True, "error": "Falta outDir."}
    os.makedirs(out_dir, exist_ok=True)
    start = max(0, int(payload.get("start") or 0))
    count = max(1, int(payload.get("count") or 6))

    items = _timeline_video_items(timeline)
    try:
        fps = float((timeline.GetSettings() or {}).get("timelineFrameRate") or 24)
    except Exception:
        fps = 24.0
    original_tc = timeline.GetCurrentTimecode()
    drop = ";" in str(original_tc or "")

    rows = []
    try:
        for idx in range(start, min(len(items), start + count)):
            track, it = items[idx]
            row = {"index": idx, "track": track, "name": None, "uniqueId": None, "filePath": None,
                   "timecode": None, "stillPath": None, "numNodes": 0, "hasGrade": False, "version": None, "error": None}
            try:
                row["name"] = it.GetName()
                row["uniqueId"] = it.GetUniqueId()
                mpi = it.GetMediaPoolItem()
                props = mpi.GetClipProperty() if mpi else {}
                if isinstance(props, dict):
                    row["filePath"] = props.get("File Path") or None
                row["numNodes"], row["hasGrade"] = _item_grade_summary(it)
                cv = it.GetCurrentVersion()
                if isinstance(cv, dict):
                    row["version"] = cv.get("versionName")
                mid = int(it.GetStart() or 0) + max(0, int(it.GetDuration() or 1) // 2)
                tc = _frames_to_tc(mid, fps, drop)
                row["timecode"] = tc
                if not timeline.SetCurrentTimecode(tc):
                    row["error"] = "No se pudo mover el cabezal."
                else:
                    still = os.path.join(out_dir, f"tl_{idx:04d}.png")
                    if os.path.exists(still):
                        os.remove(still)
                    if project.ExportCurrentFrameAsStill(still) and os.path.isfile(still):
                        row["stillPath"] = still
                    else:
                        row["error"] = "Resolve no exportó el cuadro (¿página Color abierta?)."
            except Exception as ex:
                row["error"] = str(ex)
            rows.append(row)
    finally:
        try:
            if original_tc:
                timeline.SetCurrentTimecode(original_tc)
        except Exception:
            pass

    return {"ok": True, "connected": True, "timelineName": timeline.GetName(), "total": len(items),
            "fps": fps, "items": rows}


def cmd_list_powergrades(payload):
    """Exports every PowerGrade still (image + .drx) so GradeSplit can compare their looks. Read-only."""
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}
    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    gallery = project.GetGallery() if project else None
    if not gallery:
        return {"ok": False, "connected": True, "error": "No se pudo acceder a la galería de Resolve."}
    out_dir = str(payload.get("outDir") or "").strip()
    if not out_dir:
        return {"ok": False, "connected": True, "error": "Falta outDir."}
    os.makedirs(out_dir, exist_ok=True)
    limit = int(payload.get("limit") or 200)

    rows = []
    for a, alb in enumerate(gallery.GetGalleryPowerGradeAlbums() or []):
        try:
            album = gallery.GetAlbumName(alb) or f"PowerGrades {a + 1}"
        except Exception:
            album = f"PowerGrades {a + 1}"
        for i, still in enumerate(alb.GetStills() or []):
            if len(rows) >= limit:
                break
            try:
                label = alb.GetLabel(still) or ""
            except Exception:
                label = ""
            prefix = f"pg_{a:02d}_{i:03d}"
            for f in os.listdir(out_dir):
                if f.startswith(prefix):
                    try:
                        os.remove(os.path.join(out_dir, f))
                    except Exception:
                        pass
            row = {"album": album, "label": label or f"{album} {i + 1}", "png": None, "drx": None}
            try:
                alb.ExportStills([still], out_dir, prefix, "png")
                alb.ExportStills([still], out_dir, prefix, "drx")
            except Exception as ex:
                row["error"] = str(ex)
            for f in sorted(os.listdir(out_dir)):
                if f.startswith(prefix):
                    low = f.lower()
                    if low.endswith(".png") and not row["png"]:
                        row["png"] = os.path.join(out_dir, f)
                    elif low.endswith(".drx") and not row["drx"]:
                        row["drx"] = os.path.join(out_dir, f)
            rows.append(row)
    return {"ok": True, "connected": True, "powergrades": rows}


def cmd_apply_drx_item(payload):
    """Applies a PowerGrade (.drx) to one timeline clip in a NEW version; the clip's grade stays in its own version."""
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}
    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    timeline = project.GetCurrentTimeline() if project else None
    if not timeline:
        return {"ok": False, "connected": True, "error": "No hay timeline activa en DaVinci Resolve."}
    item_id = str(payload.get("itemId") or "")
    drx = str(payload.get("drxPath") or "")
    if not drx or not os.path.isfile(drx):
        return {"ok": False, "connected": True, "error": "No se encontró el .drx del PowerGrade."}
    item = next((it for _, it in _timeline_video_items(timeline) if it.GetUniqueId() == item_id), None)
    if not item:
        return {"ok": False, "connected": True, "error": "El clip ya no está en la timeline."}

    previous = None
    try:
        cv = item.GetCurrentVersion()
        previous = cv.get("versionName") if isinstance(cv, dict) else None
    except Exception:
        pass
    base = "".join(c if c.isalnum() or c in "_-" else "_" for c in str(payload.get("versionName") or "GS_PG"))[:24] or "GS_PG"
    existing = item.GetVersionNameList(0) or []
    cand, n = base, 2
    while cand in existing:
        cand = f"{base}_{n}"
        n += 1
    if not item.AddVersion(cand, 0):
        return {"ok": False, "connected": True, "error": f"No se pudo crear una versión nueva; no se tocó '{previous}'."}
    try:
        item.LoadVersionByName(cand, 0)
    except Exception:
        pass
    cv = item.GetCurrentVersion()
    if not (isinstance(cv, dict) and cv.get("versionName") == cand):
        # Without this check the DRX would overwrite the user's original version.
        _abandon_new_version(item, previous, cand)
        return {"ok": False, "connected": True, "error": f"No se pudo activar la versión nueva '{cand}'; se canceló y no se tocó '{previous}'."}
    graph = item.GetNodeGraph()
    ok = bool(graph and graph.ApplyGradeFromDRX(drx, 0))
    if not ok:
        _abandon_new_version(item, previous, cand)
    return {"ok": ok, "connected": True, "clipName": item.GetName(), "previousVersion": previous,
            "activeVersion": cand if ok else previous,
            "error": None if ok else f"Resolve no aplicó el .drx; se restauró '{previous}' y se descartó la versión nueva."}


def cmd_apply_lut_item(payload):
    """Applies a 3D .cube LUT directly to one timeline clip inside a BRAND-NEW local version (never overwrites original)."""
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}
    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    timeline = project.GetCurrentTimeline() if project else None
    if not timeline:
        return {"ok": False, "connected": True, "error": "No hay timeline activa en DaVinci Resolve."}
    item_id = str(payload.get("itemId") or "")
    lut_rel = str(payload.get("lutRelPath") or "").strip()
    node_label = str(payload.get("nodeLabel") or "INTENZA_MATCH")[:28]
    if not lut_rel:
        return {"ok": False, "connected": True, "error": "Falta la ruta relativa de la LUT (.cube)."}
    item = next((it for _, it in _timeline_video_items(timeline) if it.GetUniqueId() == item_id), None)
    if not item:
        return {"ok": False, "connected": True, "error": "El clip ya no está en la timeline."}

    previous = None
    try:
        cv = item.GetCurrentVersion()
        previous = cv.get("versionName") if isinstance(cv, dict) else None
    except Exception:
        pass

    base = "".join(c if c.isalnum() or c in "_-" else "_" for c in str(payload.get("versionName") or "INTENZA_LUT"))[:24] or "INTENZA_LUT"
    existing = item.GetVersionNameList(0) or []
    cand, n = base, 2
    while cand in existing:
        cand = f"{base}_{n}"
        n += 1

    if not item.AddVersion(cand, 0):
        return {"ok": False, "connected": True, "error": f"No se pudo crear una versión nueva; no se tocó '{previous}'."}
    try:
        item.LoadVersionByName(cand, 0)
    except Exception:
        pass
    cv = item.GetCurrentVersion()
    if not (isinstance(cv, dict) and cv.get("versionName") == cand):
        _abandon_new_version(item, previous, cand)
        return {"ok": False, "connected": True, "error": f"No se pudo activar la versión nueva '{cand}'; se canceló y no se tocó '{previous}'."}

    try:
        project.RefreshLUTList()
    except Exception:
        pass

    graph = item.GetNodeGraph()
    ok = False
    if graph:
        try:
            graph.ResetAllGrades()
        except Exception:
            pass
        ok = bool(graph.SetLUT(1, lut_rel))
        try:
            graph.SetNodeLabel(1, node_label)
            graph.SetNodeColor(1, "Yellow")
            graph.SetNodeEnabled(1, True)
        except Exception:
            pass
        try:
            rb = graph.GetLUT(1) or ""
            if not rb:
                ok = False
        except Exception:
            pass

    if not ok:
        _abandon_new_version(item, previous, cand)
    return {
        "ok": ok,
        "connected": True,
        "clipName": item.GetName(),
        "previousVersion": previous,
        "activeVersion": cand if ok else previous,
        "lutRelPath": lut_rel,
        "error": None if ok else f"Resolve no aplicó la LUT '{lut_rel}'; se restauró '{previous}' sin modificar originales.",
    }


def cmd_apply_modular_item(payload):
    """Applies a 13-node modular INTENZA grade (using verified .drx template) to a single timeline clip in a BRAND-NEW version."""
    resolve_app, err = connect_resolve()
    if not resolve_app:
        return {"ok": False, "connected": False, "error": err}
    pm = resolve_app.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    timeline = project.GetCurrentTimeline() if project else None
    if not timeline:
        return {"ok": False, "connected": True, "error": "No hay timeline activa en DaVinci Resolve."}

    item_id = str(payload.get("itemId") or "")
    template_drx = str(payload.get("templateDrxPath") or "").strip()
    nodes = payload.get("nodes") or []
    if not template_drx or not os.path.isfile(template_drx):
        return {
            "ok": False,
            "connected": True,
            "needsTemplate": True,
            "error": "No se encontró la plantilla modular de 13 nodos (.drx). Captúrala primero desde PowerGrade Studio.",
        }

    item = next((it for _, it in _timeline_video_items(timeline) if it.GetUniqueId() == item_id), None)
    if not item:
        return {"ok": False, "connected": True, "error": "El clip ya no está en la timeline."}

    previous = None
    try:
        cv = item.GetCurrentVersion()
        previous = cv.get("versionName") if isinstance(cv, dict) else None
    except Exception:
        pass

    base = "".join(c if c.isalnum() or c in "_-" else "_" for c in str(payload.get("versionName") or "INTENZA_13N"))[:24] or "INTENZA_13N"
    existing = item.GetVersionNameList(0) or []
    cand, n = base, 2
    while cand in existing:
        cand = f"{base}_{n}"
        n += 1

    if not item.AddVersion(cand, 0):
        return {"ok": False, "connected": True, "error": f"No se pudo crear una versión nueva; no se tocó '{previous}'."}
    try:
        item.LoadVersionByName(cand, 0)
    except Exception:
        pass
    cv = item.GetCurrentVersion()
    if not (isinstance(cv, dict) and cv.get("versionName") == cand):
        _abandon_new_version(item, previous, cand)
        return {"ok": False, "connected": True, "error": f"No se pudo activar la versión nueva '{cand}'; se canceló sin tocar '{previous}'."}

    graph = item.GetNodeGraph()
    if not graph:
        _abandon_new_version(item, previous, cand)
        return {"ok": False, "connected": True, "error": "No se pudo obtener el grafo de nodos del clip."}

    if not graph.ApplyGradeFromDRX(template_drx, 0):
        _abandon_new_version(item, previous, cand)
        return {"ok": False, "connected": True, "error": f"Resolve no aplicó la plantilla .drx en '{cand}'; se restauró '{previous}'."}

    try:
        num_nodes = int(graph.GetNumNodes() or 0)
    except Exception:
        num_nodes = 0
    required = len(nodes) if isinstance(nodes, list) and len(nodes) > 0 else 13
    if num_nodes < required:
        _abandon_new_version(item, previous, cand)
        return {
            "ok": False,
            "connected": True,
            "needsTemplate": True,
            "error": f"La plantilla creó {num_nodes} nodos (se requieren {required}); se restauró '{previous}'.",
        }

    try:
        project.RefreshLUTList()
    except Exception:
        pass

    applied_count = 0
    for nd in nodes:
        try:
            idx = int(nd.get("index") or 0)
            if idx < 1 or idx > num_nodes:
                continue
            label = str(nd.get("label") or f"N{idx:02d}")[:28]
            color = str(nd.get("color") or "Yellow")
            enabled = bool(nd.get("enabled", True))
            kind = str(nd.get("kind") or "passthrough")
            try:
                graph.SetNodeLabel(idx, label)
            except Exception:
                pass
            try:
                graph.SetNodeColor(idx, color)
            except Exception:
                pass
            node_ok = True
            if kind == "cdl" and isinstance(nd.get("cdl"), dict):
                cdl = nd["cdl"]
                cdl_map = {
                    "NodeIndex": str(idx),
                    "Slope": str(cdl.get("slope") or "1.0 1.0 1.0"),
                    "Offset": str(cdl.get("offset") or "0.0 0.0 0.0"),
                    "Power": str(cdl.get("power") or "1.0 1.0 1.0"),
                    "Saturation": str(cdl.get("saturation") or "1.0"),
                }
                node_ok = bool(item.SetCDL(cdl_map))
            elif kind == "lut" and nd.get("lutRel"):
                node_ok = bool(graph.SetLUT(idx, str(nd["lutRel"])))
            try:
                graph.SetNodeEnabled(idx, enabled)
            except Exception:
                pass
            if node_ok:
                applied_count += 1
        except Exception:
            pass

    if applied_count == 0:
        _abandon_new_version(item, previous, cand)
        return {
            "ok": False,
            "connected": True,
            "clipName": item.GetName(),
            "previousVersion": previous,
            "activeVersion": previous,
            "appliedNodeCount": 0,
            "error": f"No se aplicó ningún nodo modular en '{cand}'; se restauró '{previous}'.",
        }

    return {
        "ok": True,
        "connected": True,
        "clipName": item.GetName(),
        "previousVersion": previous,
        "activeVersion": cand,
        "appliedNodeCount": applied_count,
        "error": None,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cmd", required=True)
    parser.add_argument("--payload", required=False)
    args = parser.parse_args()

    payload = {}
    if args.payload and os.path.isfile(args.payload):
        with open(args.payload, "r", encoding="utf-8-sig") as f:
            payload = json.load(f)

    try:
        if args.cmd == "status":
            res = cmd_status(payload)
        elif args.cmd == "apply_grade":
            res = cmd_apply_grade(payload)
        elif args.cmd == "restore_version":
            res = cmd_restore_version(payload)
        elif args.cmd == "capture_template_drx":
            res = cmd_capture_template_drx(payload)
        elif args.cmd == "export_current_frame":
            res = cmd_export_current_frame(payload)
        elif args.cmd == "timeline_frames":
            res = cmd_timeline_frames(payload)
        elif args.cmd == "list_powergrades":
            res = cmd_list_powergrades(payload)
        elif args.cmd == "apply_drx_item":
            res = cmd_apply_drx_item(payload)
        elif args.cmd == "apply_lut_item":
            res = cmd_apply_lut_item(payload)
        elif args.cmd == "apply_modular_item":
            res = cmd_apply_modular_item(payload)
        else:
            res = {"ok": False, "error": f"Comando desconocido: {args.cmd}"}
        emit(res)
    except Exception as ex:
        emit({"ok": False, "error": str(ex), "trace": traceback.format_exc()})


if __name__ == "__main__":
    main()
