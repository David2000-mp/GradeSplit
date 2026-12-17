# INTENZA Color — Informe Técnico, Auditoría y Preparación Comercial (v4.1.0)

**Marca:** INTENZA — Independent Creative Software  
**Producto:** INTENZA Color  
**Versión auditada:** `4.1.0`  
**Fecha:** 2026-12-17  
**Propuesta central:** *Convertir una referencia visual en una propuesta de corrección de color aplicable a toda una línea de tiempo de DaVinci Resolve Studio, con resultados medibles (CIEDE2000) y control creativo no destructivo del usuario.*

---

## 1. Funcionalidades Implementadas (8 Pilares Comerciales)

| Pilar | Módulo(s) | Estado | Capacidades verificadas |
|---|---|---|---|
| **1. Reference Intelligence** | `src/engine/referenceIntelligence.ts`, `src/components/SimilarityPanel.tsx` | **Implementado y probado** | Análisis determinista reproducible: estadísticas RGB + clipping, histogramas 64-bin RGB/L\*, rango dinámico y clave tonal, estimación CCT Kelvin (McCamy CIE xy) + tinte `a*`, dominantes en sombras/medios/altas luces, extracción determinista de paleta de 6 colores (CIE Lab k-means++ con semilla fija), comparación entre referencias (`compareReferenceProfiles`) y exportación `.json`. |
| **2. Grade Engine** | `src/engine/powerGradeEngine.ts`, `src/engine/lutGenerator.ts`, `src/engine/selectiveCurvesEngine.ts`, `src/engine/photochemicalEngine.ts` | **Implementado y probado** | Propuestas no destructivas y editables: exposición, balance de blancos, contraste/pivot, saturación, Lift/Gamma/Gain + zonas HDR, curvas tonales/RGB + curvas selectivas OKLCh (`Lum/Sat/Hue`), intensidad regulable, protección de piel y conservación de altas luces (shoulder roll-off). |
| **3. Timeline Intelligence** | `src/engine/timelineOperationLog.ts`, `src/components/BatchMatchView.tsx`, `electron/resolve_bridge.py` | **Implementado y probado** | Detección de proyecto/timeline/clip activo en DaVinci Resolve Studio, lectura de fotogramas de timeline, emparejamiento multi-clip, **exclusión individual de clips** (`excludedClipIds`), aplicación segura creando **siempre versiones nuevas** (sin sobrescribir originales), registro persistente por clip y **recuperación ante interrupciones / cancelación** ("Reanudar clips pendientes"). |
| **4. Color Metrics (CIEDE2000)** | `src/engine/colorMetrics.ts`, `src/engine/colorSimilarity.ts` | **Implementado y validado** | Conversión exacta IEC 61966-2-1 sRGB → CIE L\*a\*b\* D65 (`eps = 216/24389`, `kappa = 24389/27`) y fórmula **ISO/CIE CIEDE2000 (ΔE₀₀)** verificada contra los pares de referencia publicados por **Sharma, Wu & Dalal (2005)** (`|error| < 0.0002`). Separación estricta entre **Diferencia Cromática (ΔE₀₀ media/mediana/P95/máx/% < 2.0 JND)**, **Similitud Tonal (CIE L\*)** y **Similitud Visual (ADN Look)**, más mapa regional 3×3 y declaración honesta de `measurementBasis` (`pixel-paired` vs `distribution-zones`). |
| **5. Comparison Studio** | `src/components/CanvasStage.tsx`, `src/components/SimilarityPanel.tsx`, `src/components/PhotoStudio.tsx` | **Implementado y probado** | Antes/Después, Referencia/Resultado, cortina dividida (vertical/horizontal/diagonal), superposición, zoom sincronizado, ROI normalizado, visualización de diferencias/clipping/scopes (Waveform/Parade/Vectorscope) y acceso directo a métricas científicas y mapa 3×3. |
| **6. PowerGrade Intelligence** | `src/engine/powerGradeIntelligence.ts`, `src/components/PowerGradeStudio.tsx` | **Implementado y probado** | Organización de PowerGrades locales y galería de Resolve, extracción de huella cromática/tonal (temperatura, tinte, contraste, saturación, split-toning, print), comparación entre PowerGrades (`comparePowerGrades`) y recomendación ordenada de los mejores puntos de partida para la referencia activa (`rankPowerGradesForReference`). |
| **7. Client Report** | `src/engine/reportExporter.ts` | **Implementado y probado** | Generador de informe comercial autocontenido `.html` imprimible a PDF en identidad oficial INTENZA (`#171717` / `#FFC400` / `#F04424`) con imágenes de referencia y resultado embebidas, métricas estrictamente separadas (ΔE₀₀ / Tonal / Visual), cuadrícula regional 3×3, paleta Reference Intelligence, parámetros aplicados, proyecto/versión de Resolve, fecha y versión del software. Además se renovaron las exportaciones `.png`, `.txt` y `.json` eliminando encabezados heredados de `GradeSplit`. |
| **8. Node Structure Audit** | `src/engine/nodeStructureAudit.ts`, `src/components/DaVinciBridgeBar.tsx`, `src/components/BatchMatchView.tsx` | **Implementado y probado (solo lectura)** | Auditor estrictamente `readOnly: true` del grafo de nodos de Resolve: detecta nodos deshabilitados (bypass), LUTs duplicadas, etiquetas duplicadas, grafos complejos (>10 nodos), cadenas de ≥3 LUTs 3D, posibles nodos redundantes y divergencias entre clips de una línea de tiempo (conteo de nodos, clips sin grade, mezcla de versiones). |

---

## 2. Funcionalidades Optimizadas y Errores Corregidos en la Auditoría

### Ciencia de color y precisión
1. **Reemplazo de ΔE heurístico por CIEDE2000 real (`src/engine/colorSimilarity.ts`):** La versión anterior calculaba `meanDeltaE` con `Math.hypot(ΔL*0.5, Δa, Δb)` y usaba la aproximación `k = 903.3` en vez de `24389 / 27`. Ahora usa `srgb8ToCieLab` y `deltaE2000` (ISO 11664-6) exactos, tanto a nivel global/regional (`72×45` alineado) como por zonas Lift/Gamma/Gain.
2. **Separación honesta de métricas:** Se separaron en UI y reportes la **Diferencia Cromática (ΔE₀₀)**, la **Similitud Tonal (L\*)** y la **Similitud Visual (ADN Look)**, añadiendo una advertencia explícita cuando se comparan planos distintos (`measurementBasis: 'distribution-zones'`).
3. **Limpieza de marca comercial (`src/engine/reportExporter.ts`):** Se eliminaron referencias heredadas `GRADESPLIT` / `GradeSplit` en reportes TXT, JSON y PNG a favor de `INTENZA Color — Independent Creative Software`.

### Seguridad (OWASP / Electron) y Estabilidad
4. **Endurecimiento aplicado desde v3.8.0–v4.1.0:**
   - Sanitización contra prototype pollution y límites de tamaño en deserialización (`src/engine/safeJson.ts`).
   - Escape HTML estricto (`escapeHtml`) en todos los campos del reporte comercial HTML para prevenir inyección XSS desde nombres de proyecto/archivo o notas.
   - `contextIsolation: true`, `nodeIntegration: false`, CSP estricta, validación de rutas y allowlist de extensiones en `gradesplit-media://` con CORS y rangos HTTP `206`/`416`.
   - Prevención de fugas de memoria con `BoundedLruCache` y reutilización de buffers scratch cero-asignación en motores WebGL2 y CPU 16-bit.
   - Reproducción de vídeo 10-bit/4:2:2 sin fotograma negro (proxy H.264 720p + fallback FFmpeg + audio + recorte In/Out) y puente CEP nativo en loopback `127.0.0.1:47891` para Adobe Premiere Pro.

---

## 3. Archivos Creados y Modificados en v4.1.0

### Nuevos módulos
- `src/engine/colorMetrics.ts` — CIE L\*a\*b\* D65 + CIEDE2000 exacto + cuadrícula regional 3×3 + histograma de error.
- `src/engine/referenceIntelligence.ts` — Análisis forense de referencias, Kelvin CCT, paleta k-means++ determinista y comparación entre referencias.
- `src/engine/nodeStructureAudit.ts` — Auditor de estructura de nodos de Resolve (clip y timeline, estrictamente solo lectura).
- `src/engine/timelineOperationLog.ts` — Registro transaccional no destructivo y recuperación ante interrupciones en timeline.
- `src/engine/powerGradeIntelligence.ts` — Huella cromática, comparación y ranking de PowerGrades contra una referencia.
- `scripts/testCommercialV41.ts` — Batería automatizada de validación científica (Sharma 2005) y de los nuevos pilares comerciales.
- `THIRD_PARTY_LICENSES.md` — Auditoría completa de licencias y obligaciones de distribución comercial.
- `docs/COMMERCIAL_READINESS_REPORT.md` — Este informe técnico-comercial.

### Archivos actualizados
- `src/engine/colorSimilarity.ts` — Integración de `colorMetrics.ts` (CIEDE2000 exacto + `scientificMetrics`).
- `src/engine/reportExporter.ts` — Reporte comercial de cliente HTML/PDF + limpieza de marca `INTENZA Color`.
- `src/components/SimilarityPanel.tsx` — Tarjetas separadas ΔE₂₀₀₀ / Tonal / Visual, Reference Intelligence, cuadrícula 3×3 y botón Reporte Cliente.
- `src/components/RightInspector.tsx` — Propagación de propiedades de Reference Intelligence y Reporte Cliente.
- `src/components/DaVinciBridgeBar.tsx` — Botón y popover de `Node Structure Audit (Solo lectura)`.
- `src/components/BatchMatchView.tsx` — Exclusión por clip, barra de auditoría de timeline, cancelar y reanudar operaciones interrumpidas.
- `src/components/PowerGradeStudio.tsx` — Ranking inteligente y etiquetas de `PowerGrade Intelligence` en biblioteca de PowerGrades.
- `src/App.tsx` — Integración de todos los flujos comerciales y versión `4.1.0`.
- `package.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml` — Script `test:commercial` y versión `4.1.0`.

---

## 4. Limitaciones Reales Documentadas de la API de DaVinci Resolve Studio

INTENZA Color **no simula** capacidades que la API oficial de scripting de Blackmagic Design no expone:

1. **Lectura interna de ruedas/curvas/qualifiers:** La API de scripting de Resolve (`Graph.GetNodeLabel`, `GetLUT`, `GetNodeEnabled`, `GetNumNodes`) expone la topología, etiquetas, LUTs y estado activo/bypass, pero **no expone** los parámetros numéricos internos de Lift/Gamma/Gain, Curves, Color Warper ni Qualifiers. Por ello, `Node Structure Audit` marca explícitamente `API_UNAVAILABLE` para herramientas internas y advierte al colorista antes de eliminar un nodo aparentemente vacío.
2. **Requiere DaVinci Resolve Studio** (versión de pago) para `External Scripting = Local` en procesos externos. La versión gratuita de DaVinci Resolve restringe el scripting externo; en ese caso el flujo soportado es exportación de LUTs `.cube` y PowerGrades `.drx` manuales.
3. **Plantilla de 13 nodos (`.drx`):** La API de Resolve no permite crear nodos seriales arbitrarios desde cero mediante código; requiere capturar una vez la plantilla de 13 nodos (`Capturar plantilla de 13 nodos`) para aplicar grades modulares completos en nuevas versiones.

---

## 5. Compatibilidad Comprobada vs. No Comprobada

| Plataforma / Host | Estado real | Notas |
|---|---|---|
| **Windows 10 / 11 (x64)** | **Comprobado** | Compilado, probado y empaquetado (NSIS Setup + Portable `.exe` + plugin OFX Windows + `intenza_raw_decoder.exe`). |
| **DaVinci Resolve Studio (Windows x64)** | **Comprobado** | Puente Python local, lectura de timeline, aplicación en nuevas versiones, exportación de LUTs 33³/65³ y paridad OFX CPU/CUDA verificada (`Max ΔE2000 = 0.00008`). |
| **Adobe Premiere Pro (Windows x64)** | **Comprobado parcialmente (CEP dev mode)** | Puente CEP loopback `127.0.0.1:47891` + lectura `.prproj` + exportación `.cube` con Lumetri. Requiere firma ZXP para producción sin `PlayerDebugMode`. |
| **macOS (Apple Silicon / Intel)** | **NO COMPROBADO — NO ANUNCIAR** | No existe aún build `.dmg`, compilación Metal/Apple Silicon del plugin OFX ni binario macOS de `intenza_raw_decoder` ni notarización Apple. |
| **Linux** | **NO COMPROBADO — NO ANUNCIAR** | Sin empaquetado AppImage/deb ni validación de host Resolve Linux. |

---

## 6. Protocolo Honesto de Benchmark Comparativo (vs. DaVinci Shot Match & Colourlab AI)

INTENZA Color **no publica cifras inventadas** frente a DaVinci Resolve Shot Match ni Colourlab AI porque dichas pruebas requieren ejecutar ambas herramientas externas sobre los mismos archivos en una estación con licencias activas. Para la validación humana previa al lanzamiento comercial 2027, se define el siguiente protocolo reproducible:

### Dataset mínimo de validación
- **4 perfiles de cámara:** Sony S-Log3 / S-Gamut3.Cine (10-bit), ARRI LogC3/LogC4, RED IPP2, Apple Log / Rec.709.
- **3 escenarios de referencia:** (1) misma escena distinta exposición/WB, (2) distinto plano con iluminación similar, (3) referencia cinematográfica de alto contraste/split-toning.
- **1 línea de tiempo de prueba:** 30–50 clips heterogéneos.

### Métricas a registrar objetivamente (misma máquina, mismo clip)
1. **Tiempo de procesamiento:** segundos desde importación de referencia hasta aplicación en 30 clips.
2. **Precisión objetiva (CIEDE2000):** `mean ΔE00`, `P95 ΔE00`, `% < 2.0 JND` medidos sobre fotogramas exportados desde Resolve con `computeScientificMetricsFromBuffers()`.
3. **Preservación de piel y altas luces:** `% clipped white` y ΔE₀₀ en región de piel.
4. **Intervención manual requerida:** número de nodos/ajustes adicionales necesarios para aprobación de cliente (escala 0–5).
5. **Seguridad de timeline:** verificación de que el 100% de los clips conservan intacta su versión original.

### Resultados medidos actualmente dentro de INTENZA Color (datos reales de suites automatizadas)
- **Precisión matemática CIEDE2000:** error máximo `< 0.0002` frente a la tabla de referencia Sharma, Wu & Dalal (2005).
- **Paridad motor CPU vs. OpenFX / CUDA:** `Max ΔE2000 = 0.00008 < 0.05`, `PCG32 diff = 0.00e+0`.
- **Motor RAW 16-bit (20.3 MP, Bradford + OKLCh + Guided Filter):** ~9.3 s en 1 hilo (~1.6 s en 6 Web Workers paralelos).
- **Cobertura de pruebas automatizadas:** 19 suites (`test:commercial`, `test:v4`, `test:hardening`, `test:stageg`–`test:stagec`, `test:packa`, `test:stage5`–`test:stage3`, `test:history`, `test:film`, `test:optics`, `test:color`, `test:pipeline`, `test:resolve`, `test:ofx`, `sync:check`).

---

## 7. Problemas Pendientes, Riesgos y Requisitos Externos para Comercialización 2027

Los siguientes puntos requieren acción externa (credenciales, certificados, infraestructura o hardware) y **no pueden completarse solo modificando código**:

1. **Firma de código Windows (EV Authenticode Certificate):** Actualmente `signAndEditExecutable: false`. Sin certificado EV, Windows SmartScreen mostrará advertencia de editor desconocido a compradores comerciales.
2. **Migración de identificador de aplicación (`appId` y `productName`):** `package.json` mantiene `appId: "com.gradesplit.app"` y `productName: "GradeSplit"` para no romper el auto-actualizador de usuarios actuales. Antes del lanzamiento comercial 2027 se recomienda planificar una migración limpia a `com.intenza.color` / `INTENZA Color`.
3. **Sistema de licenciamiento comercial y recuperación de licencias:** Requiere backend de emisión/activación offline-friendly (ej. Lemon Squeezy / Paddle / Keygen) + portal de recuperación de claves por correo. No se simuló ningún validador falso.
4. **Firma ZXP del panel Premiere CEP:** Requiere certificado de firma ZXP para eliminar el requisito de `PlayerDebugMode=1`.
5. **Portabilidad macOS (Universal2 / Apple Silicon):** Requiere hardware Mac, cuenta Apple Developer (notarización + Developer ID), compilación Metal del plugin OFX y compilación arm64/x64 de `intenza_raw_decoder`.
6. **Cumplimiento LibRaw LGPL-2.1 / CDDL-1.0:** Publicar enlace al código fuente exacto de `raw/` + LibRaw 0.21.5 o adquirir licencia comercial de LibRaw LLC antes de ventas masivas.
7. **Pruebas de campo con coloristas externos y benchmark comparativo real** frente a DaVinci Resolve Shot Match y Colourlab AI siguiendo la Sección 6.

---

## 8. Veredicto de Preparación Comercial

- **Estado técnico en Windows 10/11 + DaVinci Resolve Studio:** **Beta Comercial Avanzada (Release Candidate funcional)**. Los 8 pilares del producto, la ciencia de color CIEDE2000 auditada, la seguridad Electron/OWASP, el flujo no destructivo en timeline, los reportes de cliente y la auditoría de nodos están implementados y verificados con pruebas automatizadas.
- **Bloqueantes antes de venta pública masiva en 2027:** Firma de código EV, infraestructura de licenciamiento/facturación, definición de EULA comercial + cumplimiento LibRaw, benchmark externo con material real de cámara y (si se anuncia) port/certificación en macOS.
