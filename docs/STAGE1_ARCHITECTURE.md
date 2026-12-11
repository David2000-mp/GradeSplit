# GradeSplitFilm — Decisiones Arquitectónicas (Etapa 1)

- **Licencia:** Apache-2.0
- **Ecosistema:** `GradeSplitFilm`
- **Plugin OpenFX (Etapa 3):** `GradeSplitFilm.ofx.bundle` (categoría DaVinci Resolve: `GradeSplit`, ID: `com.gradesplit.film.engine`)
- **Rama de desarrollo:** `feat/film-engine-v1` (sin modificar `main`)

## 1. Contrato SSOT de Parámetros (`specs/film_params.schema.json`)

Un único esquema JSON define los 69 parámetros canónicos distribuidos en las 8 secciones del estudio (`input`, `film`, `print`, `grain`, `halation`, `bloom`, `optics`, `masks`).
El script `npm run sync:params` (`specs/sync_params.ts`) genera automáticamente y valida unicidad de claves e IDs OpenFX (`<= 32` caracteres ASCII):

- `src/engine/generated/filmParams.generated.ts`: tipos TypeScript estrictos, defaults, clamping y validación runtime.
- `core/include/gradesplit_params.h`: struct `gsfilm::FilmParams` y constantes OpenFX para C++17 / CUDA / OpenCL / Metal (Etapa 3).
- `docs/SSOT_PARAMS.md`: tabla de documentación viva del contrato.

## 2. Modelo Sensitométrico Hurter-Driffield (H&D) (`src/engine/filmResponseEngine.ts`)

Cada perfil cinematográfico define una curva característica $D(\log_{10} E)$ por canal RGB usando un modelo hiperbólico en dos ramas emparejadas $C^1$ alrededor del punto de inflexión $D_{\text{mid}}$:

- **Continuidad $C^1$ exacta:** la derivada izquierda y derecha en $u = 0$ es exactamente $\gamma_{\text{eff}}$.
- **Monotonicidad estricta:** $\frac{dD}{d\log_{10} E} > 0$ en todo el dominio $(-\infty, +\infty)$.
- **Cero recorte duro en altas luces:** $D(H) < D_{\max}$ asintóticamente incluso a `+5 EV` y `+8 EV`.
- **Push / Pull EV:** modula $\gamma_{\text{eff}}$, la suavidad de pie/hombro y el índice de exposición en $\log_{10}(E)$.

## 3. Densidad Óptica CMY y Transmitancia Beer-Lambert

La relación densidad-transmitancia sigue $T = 10^{-D}$ y $D = -\log_{10}(\max(T, 10^{-6}))$.
El cabezal sustractivo CMY opera en espacio de densidad óptica; con `densityComp = true`, sustrae la media ponderada Rec.709 ($0.2126 \Delta D_C + 0.7152 \Delta D_M + 0.0722 \Delta D_Y$) para desplazar el tinte sin alterar la luminancia neutra.

## 4. Acopladores DIR (Intercapa en Espacio de Densidad)

La matriz $3 \times 3$ `dirMatrix` opera sobre la densidad neta diferencial $\Delta \mathbf{D}$ con normalización estricta de suma de filas igual a `1.0`.
Consecuencia matemática verificada en pruebas: cualquier gris neutro ($D_C = D_M = D_Y$) permanece 100% invariante (deriva `< 1e-12`), mientras que los colores saturados ganan pureza cromática y profundidad sustractiva orgánica.

## 5. Film Print por Doble Inversión Física

La etapa `evaluateFilmPrintSceneLinear` modela la física de proyección negativo $\to$ positivo:
1. Densidad relativa del negativo $d_{\text{neg}}$ y transmitancia $T_{\text{neg}} = 10^{-d_{\text{neg}}}$.
2. Exposición óptica de la copia positiva modulada por `exposureEv` y `printerLightR/G/B` (12 puntos = 0.5 EV, convención colorista donde `+R` calienta/aumenta rojo proyectado).
3. Curva H&D positiva anclada a gris medio (`0.18` lineal), acoplamiento DIR de copia y transmitancia del proyector normalizada a $[D_{\min}, D_{\max}]$.
4. Compatibilidad intacta con las LUTs oficiales de DaVinci Resolve (Kodak 2383 / Fuji 3513DI vía Cineon).

## 6. Perfiles Comunitarios `.gsfilm.json` (`profiles/`)

14 perfiles originales (10 negativos/diapositivas/B&N + 4 print stocks) bajo Apache-2.0, validados por `profiles/schema/gsfilm.v2.schema.json` y `src/engine/filmProfileRegistry.ts`.
Cada perfil clásico conserva su `legacyAlias` (`neutral-250d`, `tungsten-500t`, `cine-print-d65`, etc.) para mantener compatibilidad total con presets de PowerGrade Studio v2.7.8.

## 7. Interfaz Modular de 8 Secciones y LUT Worker

- `src/components/studio/` encapsula las 8 secciones (`Input`, `Film`, `Print`, `Grain`, `Halation`, `Bloom`, `Optics`, `Masks`) y el navegador `FilmStudioDeck` (con curva H&D SVG en tiempo real, importador `.gsfilm.json` y exportador `.gsfilm-preset.json`).
- `src/components/PhotochemicalLabPanel.tsx` mantiene sus exports (`FilmLabTab`, `OpticalEffectsTab`) delegando a los módulos nuevos sin regresiones.
- `src/engine/workers/lutWorker.ts` y `lutWorkerClient.ts` permiten compilar LUTs `33³` y `65³` fuera del hilo principal con fallback síncrono automático en Node.
