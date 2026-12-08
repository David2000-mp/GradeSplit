# GradeSplitFilm — Preparación de Portabilidad hacia OpenFX C++17 / CUDA / OpenCL (Fase D)

> **Estado:** Documento de diseño preparatorio para la **Etapa 3**. No se ha iniciado código nativo OpenFX ni instalado CUDA todavía (a la espera de autorización expresa).

---

## 1. Contrato Compartido SSOT (`core/include/gradesplit_params.h`)

El contrato SSOT generado desde `specs/film_params.schema.json` ya produce un header C++17 sin dependencias externas (`core/include/gradesplit_params.h`) con:

- Identificador de plugin: `com.gradesplit.film.engine`
- Bundle: `GradeSplitFilm.ofx.bundle`
- Categoría DaVinci Resolve: `GradeSplit`
- Struct POD `gsfilm::FilmParams` y 69 constantes de ID OpenFX (`<= 32` caracteres ASCII) mapeadas 1:1 con TypeScript y WebGL2.

**Regla de portabilidad:** ningún kernel CUDA/OpenCL/Metal leerá `OFX::Param` directamente; `GradeSplitProcessor` rellena una única copia POD de `gsfilm::FilmParams` por cuadro y la pasa por valor/memoria constante (`__constant__` en CUDA) a los kernels.

---

## 2. Paridad Exacta entre GLSL ES 3.00, CPU Reference y CUDA/OpenCL

| Módulo Etapa 2 | Origen TS / GLSL | Regla de portabilidad C++17 / CUDA / OpenCL |
|---|---|---|
| **PCG32 PRNG** | `common.glsl.ts` + `cpuOpticalReference.ts` | Aritmética entera estricta de 32 bits sin signo (`uint32_t`). Mismas constantes multiplicativas y turnos de avalancha en `pcg32_seed4()` y `pcg32_next()`. Garantiza grano **bit-a-bit idéntico** entre WebGL2, CPU y CUDA/OpenCL/Metal. |
| **Halation** | `halation.glsl.ts` | Extracción soft-knee en lineal + 2 pasadas separables 1D (H y V) de 25 taps (`i = -12..+12`) en media resolución (`W/2 × H/2`). En CUDA se paraleliza en tiles de memoria compartida (`__shared__ float4`) con halo padding. |
| **Bloom Karis** | `bloom.glsl.ts` | Nivel 0 con promedio Karis ($1/(1+Y)$) para eliminar *firefly flickering* en video + 3 downsamples 9-tap + 3 upsamples tent $3 \times 3$. Reutilizable directamente como kernels separables CUDA/OpenCL. |
| **Film Grain** | `grain.glsl.ts` | Dos rejillas Hermite bilineales PCG32 (fina + gruesa $2.15\times$) aplicadas multiplicativamente en luz lineal (`E * exp(deltaD)`). Sin texturas de ruido precalculadas: **0 bytes extra de VRAM**. |
| **Lens Optics** | `optics.glsl.ts` | Aberración cromática radial $r^2$, viñeta $\cos^4(\theta)$, difusión óptica (reutiliza `bloom_mip_0`) y daño/weave determinista indexado por `OfxTime` (`frameIndex`). |

---

## 3. Reglas Específicas de la API OpenFX 1.4 de DaVinci Resolve

1. **Spatial Awareness obligatorio (`setNoSpatialAwareness(false)`):**
   Halation, Bloom, Chromatic Aberration y Gate Weave leen píxeles vecinos. En el `PluginFactory::describe()`, el plugin **debe** declarar `desc.setNoSpatialAwareness(false)` y reportar el *Region of Interest* (`getRegionsOfInterest`) expandido por `padPx = ceil(max(halationRadiusPx, bloomRadiusPx, caMaxPx))` para evitar costuras (*tile seams*) cuando Resolve divide frames 4K/6K/8K en mosaicos.
2. **Ejecución asíncrona en el CUDA Stream de Resolve (`setSupportsCudaStream(true)`):**
   En DaVinci Resolve Studio (Windows/Linux con NVIDIA), `kOfxImageEffectPropCudaStream` entrega el `cudaStream_t` nativo del grafo de nodos. Todos los kernels CUDA y `cudaMemcpyAsync` deben encolarse sobre ese stream (nunca `cudaDeviceSynchronize()` global) para evitar bloqueos de reproducción en la timeline.
3. **Soporte nativo de profundidad de bits:**
   Resolve entrega buffers `RGBA32F` (float32 lineal/log según RCM/YRGB) en GPU. El motor óptico aceptará `RGBA32F` en entrada/salida del nodo y usará buffers intermedios `RGBA16F` (half4 / `__half4`) en la pirámide de Halation/Bloom para reducir a la mitad el ancho de banda y consumo VRAM.
4. **Presupuesto VRAM y Tiling en RTX 5060 (8 GB):**
   - Pool intermedio `RGBA16F`: **50 MB** en 1080p, **200 MB** en 4K UHD, **512 MB** en 6K (medido en Etapa 2).
   - Tope estricto del pool de buffers persistentes del plugin OFX: **`<= 1.5 GB`** con LRU por instancia/resolución y liberación inmediata en `~GradeSplitInstance()`.
5. **Compilación multi-arquitectura Blackwell (`sm_120`):**
   CMake en Etapa 3 compilará con `-gencode arch=compute_86,code=sm_86 -gencode arch=compute_89,code=sm_89 -gencode arch=compute_120,code=sm_120 -gencode arch=compute_120,code=compute_120` (PTX forward-compatible), requiriendo **CUDA Toolkit 12.8+** + **Visual Studio 2022 Build Tools (`v143`)** (verificados en la sección de preparación `winget`).

---

## 4. Criterios de Validación para la Etapa 3 (Cuando sea Autorizada)

- **Paridad colorimétrica (H&D + CMY + DIR + Print):** WebGL2 / TS vs C++17 / CUDA `ΔE2000 < 0.5`.
- **Paridad espacial óptica (Halation + Bloom + PCG32 Grain + Optics):** WebGL2 vs CUDA `MAE < 0.008` y `pcg32_seed4` idéntico bit-a-bit.
- **Estabilidad en Resolve Studio 21.2:** YRGB, DaVinci YRGB Color Managed (DWG/Intermediate) y timelines 4K float32 sin fugas VRAM ni bloqueos al hacer scrubbing.
