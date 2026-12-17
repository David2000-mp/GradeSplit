# THIRD-PARTY LICENSES & COMMERCIAL DISTRIBUTION OBLIGATIONS

**Product:** INTENZA Color (`INTENZA — Independent Creative Software`)  
**Version:** 4.1.0  
**Last Audited:** 2026-12-17

This document enumerates every runtime dependency, build dependency, and bundled native binary distributed with INTENZA Color, along with the legal obligations required for commercial distribution.

---

## 1. Bundled JavaScript / TypeScript Runtime Dependencies

| Package | Version | License | Commercial Distribution Obligation |
|---|---|---|---|
| `react` | 18.3.1 | MIT | Preserve copyright notice and MIT license text in distribution (`LICENSE` / notices). |
| `react-dom` | 18.3.1 | MIT | Preserve copyright notice and MIT license text. |
| `lucide-react` | 0.469.0 | ISC | Preserve copyright notice and ISC permission notice. |
| `utif2` | 4.1.0 | MIT | Preserve copyright notice and MIT license text. |
| `electron-updater` | 6.8.11 | MIT | Preserve copyright notice and MIT license text. |
| `electron` (runtime shell + Chromium + Node.js + V8) | 33.4.11 | MIT (Electron) + BSD/Apache/MIT (Chromium/Node) | Include Electron's generated `LICENSES.chromium.html` and `LICENSE` file in the packaged installer directory (automatically bundled by `electron-builder`). |

---

## 2. Native Binaries & SDK Components (`extraResources`)

| Component | Location in Package | Upstream License | Commercial Distribution Obligation (CRITICAL) |
|---|---|---|---|
| **`intenza_raw_decoder.exe`** (LibRaw 0.21.5) | `resources/raw/intenza_raw_decoder.exe` | **LGPL-2.1 OR CDDL-1.0** (dual-licensed; LibRaw also offers a commercial license from LibRaw LLC) | **REQUIRED FOR COMMERCIAL DISTRIBUTION:** Because `intenza_raw_decoder.exe` runs as a separate CLI executable (process boundary, not linked directly into the Electron renderer), under **LGPL-2.1** you must: (a) ship the LGPL-2.1 license text and copyright notice, (b) provide source code or written offer for the `raw/` wrapper + exact LibRaw 0.21.5 source used to compile `intenza_raw_decoder.exe`, and (c) allow users to replace `intenza_raw_decoder.exe` with a modified build; **OR** acquire a commercial LibRaw license before 2027 commercial launch if proprietary RAW extensions are added. |
| **`GradeSplitFilm-OFX` plugin** (OpenFX 1.4 headers + CUDA/CPU host plugin) | `resources/ofx_installer/` | **BSD-3-Clause** (OpenFX Association headers) | Preserve the OpenFX BSD-3-Clause copyright notice in documentation/notices. Note: CUDA runtime linking (if dynamically linked via NVIDIA driver / cudart) must comply with the NVIDIA CUDA Toolkit EULA redistributable list. |
| **`resolve_bridge.py`** (DaVinci Resolve Scripting API client) | `app.asar.unpacked/dist-electron/resolve_bridge.py` | Proprietary / INTENZA (uses runtime-installed `DaVinciResolveScript` from user's local Resolve installation) | Does **not** bundle Blackmagic Design SDK binaries; imports Resolve's local scripting module at runtime from the user's machine. |
| **`com.intenza.color.bridge`** (Adobe Premiere Pro CEP panel) | `resources/premiere-cep/` | Proprietary / INTENZA (uses standard CEP manifest + ExtendScript host APIs) | Requires Adobe ZXP signing certificate (ZXPSignCmd) before commercial distribution on Adobe Exchange / Creative Cloud Marketplace so users do not need `PlayerDebugMode=1`. |

---

## 3. External User-Installed Tools (NOT Bundled)

| Tool | Relationship | License Impact |
|---|---|---|
| **FFmpeg / FFprobe** | **NOT bundled** in the installer. Discovered at runtime from the user's system `PATH` or local installation. | Because INTENZA Color does **not** redistribute FFmpeg binaries, GPL/LGPL redistribution obligations for FFmpeg do not apply unless FFmpeg is later bundled. If a future release bundles FFmpeg, an **LGPL-only** build (`--disable-gpl --disable-nonfree`) with dynamic linking and source offer must be used. |
| **DaVinci Resolve Studio** | External host software installed and licensed by the user. | No Blackmagic binaries are redistributed. |
| **Adobe Premiere Pro** | External host software installed and licensed by the user. | No Adobe binaries are redistributed. |

---

## 4. Development & Build-Only Dependencies (Not Shipped in Installer)

| Package | Version | License |
|---|---|---|
| `typescript` | 5.9.3 | Apache-2.0 |
| `vite` | 6.4.6 | MIT |
| `@vitejs/plugin-react` | 4.7.0 | MIT |
| `electron-builder` | 25.1.8 | MIT |
| `concurrently` | 9.2.5 | MIT |
| `wait-on` | 8.0.5 | MIT |
| `@types/react` / `@types/react-dom` | 18.3.x | MIT |

---

## 5. Pre-Launch Legal Checklist (Commercial 2027)

1. Decide final proprietary vs dual license for INTENZA Color (currently `package.json` lists `"license": "Apache-2.0"` from open-source development; update to a commercial EULA before paid distribution).
2. Bundle `THIRD_PARTY_LICENSES.md` and LibRaw 0.21.5 LGPL-2.1/CDDL-1.0 notice + source link inside the NSIS installer (`extraResources`).
3. Ensure `electron-builder` retains `LICENSES.chromium.html` in the installed application directory.
4. Obtain an **EV Code Signing Certificate** (Windows Authenticode) and **Adobe CEP ZXP Certificate** prior to commercial GA.
