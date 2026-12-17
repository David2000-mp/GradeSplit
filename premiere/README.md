# GradeSplitFilm — Plugin Nativo para Adobe Premiere Pro y After Effects (`.aex`)

Este directorio contiene la implementación nativa **C++17 + NVIDIA CUDA** del motor **GradeSplitFilm Engine** para **Adobe Premiere Pro** y **Adobe After Effects**, compartiendo el 100% del núcleo matemático (`core/include`) y kernels CUDA (`ofx/src/CudaKernels.cu`) de DaVinci Resolve OpenFX.

## Qué incluye
- **14 perfiles originales Apache-2.0** (10 emulsiones Film + 4 papeles Film Print) + **13 perfiles Log Input CST** (S-Log3, D-Log M, LogC3/4, C-Log3, V-Log, BMD Film Gen 5, Apple Log, etc.).
- **Aceleración GPU NVIDIA CUDA** (`PremiereCudaAdapter.cu`) sobre `PrPixelFormat_BGRA_4444_32f` en Mercury Playback Engine.
- **Fallback CPU** 32-bit float BGRA, 16-bit ARGB (`0..32768`) y 8-bit ARGB (`PremierePixelAdapters.hpp`).
- **Suite nativa de verificación (`gradesplit_premiere_tests.exe`)** que compila y valida la paridad BGRA/ARGB/CUDA incluso sin el SDK de Adobe.

## Cómo compilar `GradeSplitFilm.aex` en Windows (1 paso)
1. Descarga gratis el **Adobe After Effects / Premiere Pro SDK** desde [Adobe Developer Console](https://developer.adobe.com/console) y descomprímelo en `premiere/sdk/` (debe existir `premiere/sdk/Examples/Headers/AE_Effect.h`).
2. Ejecuta:
   ```powershell
   powershell -ExecutionPolicy Bypass -File installer\build_premiere_windows.ps1
   ```
3. Copia `premiere\build\GradeSplitFilm.aex` a:
   ```text
   C:\Program Files\Adobe\Common\Plug-ins\7.0\MediaCore\GradeSplitFilm.aex
   ```
4. Reinicia Adobe Premiere Pro: aparecerá en **Efectos de video → GradeSplit → GradeSplitFilm Engine**.
