# INTENZA Color & GradeSplitFilm

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/David2000-mp/GradeSplit?label=Descarga%20Windows)](https://github.com/David2000-mp/GradeSplit/releases/latest)
[![OpenFX 1.4](https://img.shields.io/badge/DaVinci%20Resolve-OpenFX%201.4%20CUDA%20%2B%20CPU-orange.svg)](docs/OFX_INSTALLATION.md)

**Ecosistema abierto (`Apache-2.0`) de ciencia del color perceptual OKLab/OKLCh, emulación cinematográfica fotoquímica, motor óptico GPU `RGBA16F` y plugin nativo OpenFX (`GradeSplitFilm.ofx.bundle`) para DaVinci Resolve.**

---

## Descarga e instalación (Windows x64)

Descarga la última versión directamente desde **[GitHub Releases](https://github.com/David2000-mp/GradeSplit/releases/latest)**:

1. **`GradeSplit-Setup-3.2.0.exe` (Recomendado — INTENZA Color + Actualizaciones automáticas + Instalador OFX integrado)**
   - Instala **INTENZA Color** en Windows con **actualizaciones automáticas desde GitHub Releases** (`electron-updater`): descarga nuevas versiones en segundo plano y permite instalarlas en 1 clic (con botón discreto `v3.2.0` para comprobar manualmente).
   - Incluye el botón integrado **`Instalar Plugin OFX`** / **`Actualizar OFX v1.1.0`** con detección por versión y huella `SHA-256` del binario instalado en DaVinci Resolve.
2. **`GradeSplitFilm-OFX-1.1.0-Setup.exe` (Solo Plugin OpenFX para DaVinci Resolve)**
   - Instala directamente el plugin nativo en `C:\Program Files\Common Files\OFX\Plugins\GradeSplitFilm.ofx.bundle`.
   - Aparece en DaVinci Resolve bajo **Color → Effects → OpenFX → GradeSplit → GradeSplitFilm**.
3. **`GradeSplit-Portable-3.2.0.exe` (Versión portable sin instalación)**
   - Comprueba automáticamente nuevas versiones en GitHub Releases y abre la página de descarga.

> **Nota sobre Windows SmartScreen:** Al ser software Open Source gratuito sin certificado de firma de pago, Windows puede mostrar *"Windows protegió su PC"* la primera vez. Haz clic en **Más información → Ejecutar de todas formas**. Todos los binarios incluyen sus hashes verificables en `SHA256SUMS.txt` dentro de cada Release.

---

## Qué incluye INTENZA Color 3.2.0 + GradeSplitFilm OFX 1.1.0

### 1. Plugin nativo OpenFX 1.4 (`GradeSplitFilm.ofx.bundle`) — C++17 + CUDA + CPU
- **Aceleración nativa NVIDIA CUDA** compilada para **Turing (`sm_75`), Ampere (`sm_86`), Ada (`sm_89`), Blackwell (`sm_120`) + PTX** y **fallback CPU multihilo** automático:
  - Ruta rápida **Zero-VRAM** fusionada cuando no hay módulos espaciales activos.
  - Asignación diferida por módulo, aliasing de buffers Halation/Pro-Mist, fusión Optics + Grain + Display Encode, blurs separables con pesos en `__shared__` + muestreo 1D y liberación automática de VRAM de streams inactivos (`> 30 s`).
- **Compresión de altas luces preservadora de matiz (OKLCh/RGB hue-preserving)** para evitar virajes artificiales en LEDs, neones y faros sobreexpuestos.
- **9 grupos completos en el Inspector de DaVinci Resolve:**
  - `0. Quick Look & Reference Match`: 7 looks cinematográficos calibrados para **S-Log3** (0 % clipping indeseado), selector multi-referencia con explorador nativo de Windows, soporte WIC de **orientación EXIF + perfiles ICC (`Display-P3` → `sRGB`)**, caché instantánea para `Re-Match on Current Frame` y optimizador Closed-Loop OKLab + 6-Hue de 34 ejes.
  - `1. Input & Exposure`: 13 espacios de cámara calibrados (Rec.709, DWG/Intermediate, S-Log3, V-Log, LogC3/C4, BMD Gen 5, DJI D-Log M, Canon Log 3, RED Log3G10, Apple Log, Generic Log) + exposición EV y temperatura/tinte.
  - `2–4. Film Negative (H&D + DIR), Developer/CMY/Compression C² y Film Print (+ 4 Split-Tone trims)` con 14 perfiles originales `.gsfilm.json`.
  - `5–8. Film Grain (PCG32), Halation, Bloom y Lens Optics (Pro-Mist desacoplado, CA, viñeteo cos⁴)` con radios independientes de la resolución (`1080p` / `4K` / `6K`).
  - `9. Skin, Foliage & 6-Hue Dye (OKLCh)`: máscara de piel recalibrada y 6 sectores sustractivos con partición de la unidad e invarianza de neutros.
- **Paridad matemática 3 vías verificada (`TS ↔ C++ ↔ CUDA`)**: `Input CST (13 espacios) max ΔE2000 = 0.0002`, `Full Chain + 6-Hue + Guards max ΔE2000 = 0.0001`, `PCG32 diff = 0.00e+0`.

### 2. INTENZA Color (Aplicación de escritorio Electron + WebGL2)
- **Interfaz minimalista de estudio** (`#0F0F10`, líneas de `1px`, tokens INTENZA, medidor de parecido animado y carga diferida de vistas pesadas).
- **Motor Film Engine & Optical Engine WebGL2 `RGBA16F`** con recuperación automática ante pérdida de contexto GPU y Web Worker `latest-wins` para LUTs `.cube`.
- **Puente bidireccional en vivo con DaVinci Resolve Studio 21.x** (`DaVinciResolveScript`) con rollback automático seguro de versión de color si ocurre un error a mitad del envío.

---

## Desarrollo y compilación desde código fuente

```bash
# 1. Instalar dependencias
npm install

# 2. Modo desarrollo (Vite + Electron)
npm run dev

# 3. Suite completa de verificación
npm run sync:check
npx tsc --noEmit
npx tsc -p tsconfig.electron.json --noEmit
npm run test:film
npm run test:optics
npm run test:color
npm run test:resolve
npm run test:ofx

# 4. Build reproducible completo (OFX + tests nativos + NSIS + Electron + auditoría de empaquetado + SHA256SUMS + latest.yml)
npm run release:local
```

> **Puente en vivo con DaVinci Resolve Studio:** activa en Resolve `Preferences → System → General → External scripting using = Local` y reinicia Resolve.

---

## Licencia

Distribuido bajo licencia **[Apache-2.0](LICENSE)**. Sin dependencias propietarias ni perfiles comerciales de terceros.
