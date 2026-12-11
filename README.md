# GradeSplit & GradeSplitFilm

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/David2000-mp/GradeSplit?label=Descarga%20Windows)](https://github.com/David2000-mp/GradeSplit/releases/latest)
[![OpenFX 1.4](https://img.shields.io/badge/DaVinci%20Resolve-OpenFX%201.4%20CUDA%20%2B%20CPU-orange.svg)](docs/OFX_INSTALLATION.md)

**Ecosistema abierto (`Apache-2.0`) de emulación cinematográfica fotoquímica, motor óptico GPU `RGBA16F`, igualación inteligente por referencia OKLab/OKLCh y plugin nativo OpenFX (`GradeSplitFilm.ofx.bundle`) para DaVinci Resolve.**

---

## Descarga e instalación (Windows x64)

Descarga la última versión directamente desde **[GitHub Releases](https://github.com/David2000-mp/GradeSplit/releases/latest)**:

1. **`GradeSplit-Setup-3.0.0.exe` (Recomendado — App completa + Actualizaciones automáticas + Instalador OFX integrado)**
   - Instala **GradeSplit Studio** en Windows con **actualizaciones automáticas desde GitHub Releases** (`electron-updater`): cada vez que se publique una nueva versión, la aplicación la descarga en segundo plano y permite instalarla en 1 clic.
   - Incluye el botón integrado **`Instalar Plugin OFX`** en la barra superior para instalar o actualizar `GradeSplitFilm.ofx.bundle` dentro de DaVinci Resolve.
2. **`GradeSplitFilm-OFX-1.0.0-Setup.exe` (Solo Plugin OpenFX para DaVinci Resolve)**
   - Instala directamente el plugin nativo en `C:\Program Files\Common Files\OFX\Plugins\GradeSplitFilm.ofx.bundle`.
   - Aparece en DaVinci Resolve bajo **Color → Effects → OpenFX → GradeSplit → GradeSplitFilm**.
3. **`GradeSplit-Portable-3.0.0.exe` (Versión portable sin instalación)**
   - Comprueba automáticamente si existe una nueva versión en GitHub Releases y abre la página de descarga.

> **Nota sobre Windows SmartScreen:** Al ser software Open Source gratuito sin certificado de firma de pago, Windows puede mostrar *"Windows protegió su PC"* la primera vez. Haz clic en **Más información → Ejecutar de todas formas**. Todos los binarios incluyen sus hashes verificables en `SHA256SUMS.txt` dentro de cada Release.

---

## Qué incluye GradeSplitFilm

### 1. Plugin nativo OpenFX 1.4 (`GradeSplitFilm.ofx.bundle`) — C++17 + CUDA + CPU
- **Aceleración nativa NVIDIA CUDA** compilada para **Turing (`sm_75`), Ampere (`sm_86`), Ada (`sm_89`), Blackwell (`sm_120`) + PTX**, con pool `RGBA16F` aislado por `cudaStream_t` y **fallback CPU multihilo** automático para sistemas sin CUDA.
- **9 grupos completos en el Inspector de DaVinci Resolve:**
  - `0. Quick Look & Reference Match`: 7 looks cinematográficos en 1 clic, **Browse & Match Reference** con explorador nativo de Windows, **Optimizador Closed-Loop OKLab + 6-Hue de 34 ejes** sobre el frame real del clip, `Re-Match on Current Frame` y `Master Look Mix`.
  - `1. Input & Exposure`: 13 espacios de cámara calibrados (Rec.709, DWG/Intermediate, S-Log3, V-Log, LogC3/C4, BMD Gen 5, DJI D-Log M, Canon Log 3, RED Log3G10, Apple Log, ACEScct) + exposición EV y temperatura/tinte.
  - `2. Film Negative (H&D + DIR)`: curva fotoquímica Hurter-Driffield, 14 perfiles cinematográficos originales `.gsfilm.json` y matriz de acopladores DIR.
  - `3. Developer / Compression / CMY`: densidad sustractiva CMY, balance de revelado y compresión de altas luces con headroom HDR extendido.
  - `4. Film Print`: 4 papeles/prints fotoquímicos + 4 controles físicos de Split-Tone en sombras y altas luces.
  - `5. Film Grain (PCG32)`: grano físico determinista sin flickering, escalado automáticamente por resolución (`height / 1080`).
  - `6. Halation`: halo rojo-naranja físico multi-radio alimentado por altas luces extendidas.
  - `7. Bloom`: difusión espectral de altas luces sin artefactos de fireflies.
  - `8. Lens Optics`: difusión óptica tipo Pro-Mist desacoplada, aberración cromática radial, viñeteo cos⁴ y respiración de lente.
  - `9. Skin, Foliage & 6-Hue Dye (OKLCh)`: protección perceptual de piel, follaje y tonos tierra + calibración sustractiva de 6 matices (con invarianza exacta de neutros).
- **Paridad matemática 3 vías verificada (`TS ↔ C++ ↔ CUDA`)**: `Max ΔE2000 = 0.00008 < 0.05` y `PCG32 diff = 0.00e+0`.

### 2. GradeSplit Studio (Aplicación de escritorio Electron + WebGL2)
- **Motor Film Engine & Optical Engine WebGL2 `RGBA16F`** con los mismos 14 stocks `.gsfilm.json` y exportación de LUTs 3D `.cube` en Web Worker.
- **Puente bidireccional en vivo con DaVinci Resolve Studio 21.x** (`DaVinciResolveScript`) para enviar PowerGrades modulares, cambiar versiones de color y validar paridad visual.
- **Comparador profesional GPU (60 FPS):** Wipe vertical/horizontal/diagonal, lado a lado, Scopes en vivo, máscaras semánticas OKLCh, modo Lote (Batch), decodificación Video Pro (`FFmpeg`/`FFprobe`) y exportación PNG/JPG/WebM/hojas de contacto.

---

## Requisitos del sistema

- **Sistema operativo:** Windows 10 / 11 x64.
- **Plugin OpenFX:** DaVinci Resolve / DaVinci Resolve Studio (probado en Studio 21.2).
- **GPU recomendada:** NVIDIA GTX 16xx / RTX 20xx / 30xx / 40xx / 50xx (driver CUDA compatible) para aceleración GPU nativa; cualquier CPU x64 funciona mediante fallback automático.

---

## Desarrollo y compilación desde código fuente

```bash
# 1. Instalar dependencias
npm install

# 2. Modo desarrollo (Vite + Electron)
npm run dev

# 3. Suite de pruebas (TypeScript + Film + Optics + Color + Paridad OFX)
npx tsc --noEmit
npm run test:film
npm run test:optics
npm run test:color
npm run test:ofx

# 4. Compilar plugin nativo OpenFX + instalador Windows (requiere VS 2022 Build Tools, CMake, Ninja, CUDA 12.8+, OpenFX SDK)
powershell -ExecutionPolicy Bypass -File installer\build_ofx_windows.ps1

# 5. Compilar instalador Electron NSIS + Portable (carpeta release/)
npm run dist:win
```

> **Puente en vivo con DaVinci Resolve Studio:** activa en Resolve `Preferences → System → General → External scripting using = Local` y reinicia Resolve.

---

## Licencia

Distribuido bajo licencia **[Apache-2.0](LICENSE)**. Sin dependencias propietarias ni perfiles comerciales de terceros.
