# GradeSplitFilm OpenFX Plugin (`GradeSplitFilm.ofx.bundle`) — Guía de Compilación e Instalación

- **Licencia:** Apache-2.0
- **Identificador OpenFX:** `com.gradesplit.film.engine`
- **Categoría en DaVinci Resolve:** `GradeSplit`
- **Host validado:** DaVinci Resolve Studio 21.2 (OpenFX 1.4 SDK, CUDA GPU + CPU Float32)

---

## 1. Requisitos de Compilación (Windows x64 + NVIDIA Blackwell RTX 5060 `sm_120`)

1. **DaVinci Resolve Studio** con SDK OpenFX 1.4 en:
   `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\OpenFX`
2. **Visual Studio 2022 Build Tools** (`v143`, workload *Desktop development with C++* + Windows SDK) — **instalar antes que CUDA**.
3. **CMake 3.24+** y **Ninja**.
4. **NVIDIA CUDA Toolkit 12.9** (o `12.8`–`13.3` según `CUDA UMD Version` de `nvidia-smi`).
   - En esta máquina con **Driver `610.88` (CUDA UMD `13.3`)** y **DaVinci Resolve Studio 21.2 (`cudart64_12.dll`)**, la versión recomendada es **`Nvidia.CUDA` `12.9`** (evitar `13.5` mientras el driver tenga UMD `13.3`).
   - El plugin enlaza `CUDA::cudart_static` y compila arquitecturas `sm_86`, `sm_89`, `sm_120` (RTX 5060 Blackwell) + PTX `compute_120`.

### Instalación automática del toolchain (requiere UAC Administrador)
```powershell
.\installer\setup_toolchain_admin.ps1
```

---

## 2. Compilación y Pruebas Nativas (C++17 + CUDA + OpenFX)

```powershell
# Compilar GradeSplitFilm.ofx.bundle (CUDA + CPU) y ejecutar gradesplit_core_tests.exe
.\installer\build_ofx_windows.ps1

# Opcional: compilar sin CUDA (solo CPU Float32)
.\installer\build_ofx_windows.ps1 -CpuOnly
```

Salida generada:
- `ofx/build/GradeSplitFilm.ofx.bundle/Contents/Win64/GradeSplitFilm.ofx`
- `ofx/build/gradesplit_core_tests.exe`

---

## 3. Instalación en DaVinci Resolve (Windows)

```powershell
# Instalar en C:\Program Files\Common Files\OFX\Plugins\GradeSplitFilm.ofx.bundle (solicita UAC)
.\installer\install_ofx_windows.ps1

# Desinstalar limpiamente
.\installer\install_ofx_windows.ps1 -Uninstall
```

Tras reiniciar DaVinci Resolve Studio:
1. Abre la página **Color**.
2. Abre **Effects → OpenFX → GradeSplit**.
3. Arrastra **GradeSplitFilm** a un nodo de color.
4. En el **Inspector** encontrarás los 8 bloques (`Input`, `Film Negative H&D + DIR`, `Developer / Compression / Expand / CMY`, `Film Print`, `Film Grain PCG32`, `Halation`, `Bloom`, `Lens Optics`) con los 14 perfiles `.gsfilm.json` originales.
