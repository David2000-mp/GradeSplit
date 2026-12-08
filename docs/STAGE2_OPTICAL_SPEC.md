# GradeSplitFilm — Especificación Matemática y Técnica del Motor Óptico (Etapa 2)

- **Arquitectura objetivo:** Pipeline GPU WebGL2 multipaso en **`RGBA16F`** (16-bit half-float lineal, 8 bytes/píxel; fallback automático a `RGBA8` si `EXT_color_buffer_float` no está disponible).
- **Referencia determinista CPU:** `src/engine/cpuOpticalReference.ts` implementa las mismas ecuaciones y exactamente la misma aritmética entera **PCG32** de 32 bits para validar paridad GPU ↔ CPU y preparar la portabilidad directa a C++17 / CUDA / OpenCL en la Etapa 3.
- **Contrato SSOT:** Todos los parámetros se consumen del esquema `specs/film_params.schema.json`.

---

## Orden Físico del Pipeline Multipaso (`RGBA16F`)

```
[Fuente RGB]
   │
   ▼ Pass 0: Base Color + 3D LUT (33³ RGBA32F) + Decode a Luz Lineal (gamma 2.4) ──▶ FBO Full-Res RGBA16F
   │
   ├──▶ Pass 1A–1C: HALATION (Extracción soft-knee + Blur exponencial separable H/V en W/2 × H/2)
   │        └──▶ Suma lineal rojo-naranja ponderada espectralmente
   │
   ├──▶ Pass 2A–2H: BLOOM (Extracción + Downsample Karis 4 niveles W/2..W/16 + Upsample tent separable)
   │        └──▶ Suma lineal cálida/neutra (sin firefly flickering temporal)
   │
   ▼ Pass 3: LENS OPTICS (Aberración cromática lateral R/B + Viñeta cos⁴ + Difusión Pro-Mist + Gate Weave/Damage PCG32)
   │
   ▼ Pass 4: FILM GRAIN PCG32 (Ruido haluro de plata multiescala en densidad óptica dependiente de luminancia e ISO)
   │
   ▼ Pass 5: COMPOSITE (Encode Rec.709 2.4 + Comparador A/B Split + Máscaras Semánticas OKLCh 60 FPS) ──▶ Canvas
```

---

## 1. Halation (`src/engine/shaders/halation.glsl.ts`)

### Modelo Matemático
1. **Extracción de altas luces con rodilla suave (soft-knee) en luz lineal:**
   $$Y = 0.2126 R + 0.7152 G + 0.0722 B, \qquad w(Y) = \text{smoothstep}(T - k, T + k, Y) \cdot \max(0, Y - T)$$
   con $k = 0.08$, preservando el croma real de la fuente luminosa: $\mathbf{H}_0 = \mathbf{E}_{\text{lin}} \cdot \frac{w(Y)}{\max(Y, 10^{-5})}$.
2. **PSF exponencial separable de doble escala** (2 pasadas H + V a media resolución `W/2 × H/2`, `RGBA16F`):
   $$K(d) = 0.55 \cdot e^{-|d|/\sigma_1} + 0.45 \cdot e^{-|d|/\sigma_2}, \qquad \sigma_1 = 0.35\, R_{\text{px}},\; \sigma_2 = 1.0\, R_{\text{px}}$$
   Normalizado a $\sum_d K(d) = 1.0$ para conservación estricta de energía.
3. **Respuesta espectral de la capa anti-halation (base de película):**
   $$\mathbf{S}(\text{hue}) = \bigl(1.0,\; \text{clamp}(0.26 + 0.35\,\text{hue},\, 0.06,\, 0.62),\; \text{clamp}(0.04 + 0.08\,\text{hue},\, 0.0,\, 0.16)\bigr)$$
   Garantiza físicamente $S_R > S_G > S_B$.
4. **Composición en luz lineal:** $\mathbf{E}_{\text{out}} = \mathbf{E}_{\text{in}} + \text{amount} \cdot \text{amp} \cdot (\mathbf{H}_{\text{blur}} \odot \mathbf{S})$.

---

## 2. Bloom (`src/engine/shaders/bloom.glsl.ts`)

### Modelo Matemático
1. **Extracción soft-knee en luz lineal:**
   $$e = \max(0, Y - T_{\text{lin}}), \qquad \text{knee} = \frac{\text{clamp}(Y - T_{\text{lin}} + k,\, 0,\, 2k)^2}{4k + 10^{-5}}, \qquad \mathbf{B}_0 = \mathbf{E}_{\text{lin}} \cdot \frac{\max(e, \text{knee})}{\max(Y, 10^{-5})}$$
2. **Pirámide separable anti-flickering (4 niveles: `W/2`, `W/4`, `W/8`, `W/16`):**
   - El nivel `0 → 1` utiliza **Karis Average** ($w_i = \frac{1}{1 + Y_i}$) sobre cada cuadrante $2 \times 2$, eliminando el parpadeo temporal (*firefly flickering*) de reflejos especulares sub-píxel en paneos de video.
   - Los niveles `1 → 2 → 3` aplican filtro Gaussiano separable 9-tap.
   - El upsample piramidal acumula mediante filtro tent $3 \times 3$ ponderado por `radius`.
3. **Tinte térmico con conservación de luminancia:**
   $$\mathbf{T}(w) = \frac{(1 + 0.18w,\; 1 + 0.04w,\; 1 - 0.18w)}{0.2126(1+0.18w) + 0.7152(1+0.04w) + 0.0722(1-0.18w)}$$

---

## 3. Film Grain Determinista PCG32 (`src/engine/shaders/grain.glsl.ts`)

### Modelo Matemático
1. **Generador PCG32 exacto (enteros de 32 bits sin signo):**
   ```glsl
   uint pcg32_next(inout uint state) {
     state = state * 747796405u + 2891336453u;
     uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
     return (word >> 22u) ^ word;
   }
   ```
   Semilla por celda: `seedHash(cellX, cellY, frameIndex, userSeed, channelId)`.
   Idéntico bit-a-bit entre GLSL ES 3.00, TypeScript (`Math.imul` + `>>> 0`) y C++17 / CUDA (`uint32_t`). Sin `sin()` ni dependencia del hardware GPU.
2. **Distribución aproximadamente Gaussiana sin singularidades (CLT 3-draw):**
   $$g = (u_1 + u_2 + u_3 - 1.5) \cdot 2.0 \quad (\mathbb{E}[g] = 0,\; \text{Var}(g) = 1)$$
3. **Agrupamiento de haluro de plata multiescala (clumping):**
   Combina rejilla fina (calibre `8mm=2.2px`, `16mm=1.55px`, `35mm=1.0px`, `65mm=0.68px`, escalado por `size`) + rejilla gruesa ($2.1\times$) con interpolación bicúbica/Hermite ponderada por `roughness`.
4. **Modulación dependiente de luminancia e ISO en espacio de densidad óptica:**
   $$m(Y) = w_{\text{sh}} (1-Y)^2 \sqrt{Y} + w_{\text{mid}} \cdot 4 Y (1-Y) + w_{\text{hi}} Y^2 \sqrt{1-Y}$$
   $$\sigma_{\text{eff}} = \text{amount} \cdot \sqrt{\frac{\text{ISO}}{250}} \cdot m(Y)$$
   $$\mathbf{E}_{\text{out}} = \mathbf{E}_{\text{in}} \cdot \exp\bigl(\sigma_{\text{eff}} \cdot ((1 - c)\,g_{\text{mono}} + c\,\mathbf{g}_{\text{rgb}})\bigr)$$
   Al operar exponencialmente en luz lineal (= aditivo en densidad óptica), el grano nunca produce valores negativos ni nieve digital plana en negros/blancos.

---

## 4. Lens Effects (`src/engine/shaders/optics.glsl.ts`)

1. **Aberración cromática lateral radial (CA):**
   Dado vector radial centrado $\mathbf{d} = \text{uv} - (0.5, 0.5)$ y $r^2 = \|\mathbf{d}\|^2$:
   $$\text{uv}_R = \text{uv} - k_{\text{CA}}\, r^2\, \mathbf{d}, \qquad \text{uv}_G = \text{uv}, \qquad \text{uv}_B = \text{uv} + k_{\text{CA}}\, r^2\, \mathbf{d}$$
   Cero desenfoque en el centro óptico; dispersión realista progresiva en esquinas.
2. **Viñeta óptica $\cos^4(\theta)$ + Power Window:**
   $$\theta = \text{clamp}\!\left(\frac{\|\text{uv} - \mathbf{c}\| - r_0}{\max(f, 0.05)},\; 0,\; 1\right) \cdot \frac{\pi}{3}, \qquad V = \text{mix}(1.0,\; 2^{\text{expEv}},\; 1 - \cos^4(\theta))$$
3. **Difusión óptica (`softFocus`):** Mezcla conservadora con el nivel 1 de la pirámide lineal (`W/2`) preservando la acutancia central.
4. **Gate Weave y Film Damage deterministas:** Oscilación sub-píxel `(dx, dy)` y motas/rayones generados vía **PCG32** indexado por `(frameIndex, userSeed)` — reproducibles al 100% cuadro a cuadro.

---

## 5. Gestión de Buffers Intermedios y Presupuesto VRAM (`src/engine/webglBufferPool.ts`)

Para una textura `RGBA16F` (8 bytes/píxel) con buffers reutilizables sin re-alocación por frame:

| Recurso FBO | Escala | 1080p (1920×1080) | 4K UHD (3840×2160) |
|---|---|---|---|
| Ping-Pong Full-Res (×2) | `1/1` | 33.18 MB | 132.71 MB |
| Halation H/V (×2) | `1/2` | 8.29 MB | 33.18 MB |
| Bloom Pyramid (4 niveles + upsample) | `1/2..1/16` | 11.06 MB | 44.24 MB |
| **Total Pool Óptico `RGBA16F`** | — | **~52.5 MB** | **~210.1 MB** |

En una **RTX 5060 (8 GB VRAM)**, incluso a 4K UHD el pool óptico ocupa menos del **2.6%** de la VRAM total.
