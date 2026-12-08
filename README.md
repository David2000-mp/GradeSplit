# GradeSplit

**Estudio de escritorio para ciencia del color perceptual, igualación inteligente por referencia y creación de PowerGrades modulares con integración en vivo para DaVinci Resolve Studio.**

GradeSplit combina un visor GPU en tiempo real (**WebGL2 + LUT 3D `RGBA32F`**), un motor perceptual **OKLab/OKLCh** con separación semántica de color y un puente bidireccional hacia **DaVinci Resolve Studio 21.x** mediante `DaVinciResolveScript`, logrando paridad visual verificada (`ΔE2000 < 1.0`) entre el visor de la aplicación y el render nativo de Resolve.

---

## Características principales

### 1. Arquitectura Color-Managed de 13 nodos (Log → DWG → Display Rec.709)
- **Conversión de entrada CST (`65³` tetraédrica):** Soporta **DJI D-Log M 10-bit calibrado** (con enlace directo opcional al LUT oficial DJI en Nodo 01), Sony S-Log3 / S-Gamut3.Cine, Panasonic V-Log, Blackmagic Film Gen 5, ARRI LogC3/LogC4, Canon Log 3, RED Log3G10, Apple Log y LUTs `.cube` personalizadas.
- **Primarias nativas en ASC CDL (`02_EXPOSURE`, `03_WHITE_BALANCE`, `04_PRIMARY_CORRECTION`):** Operan en **DaVinci Wide Gamut / DaVinci Intermediate** para respuesta fotográfica por pasos EV.
- **Salida DRT única (`05_OUTPUT_CST`, `65³`) sin doble CST**, etapas fotoquímicas desacopladas (`06..10`), ajustes de look y secundarias (`11..12`) y ranura reservada para efectos ópticos OFX (`13_OPTICAL_EFFECTS`, nunca horneados en LUT).

### 2. Motor perceptual semántico OKLab / OKLCh
- Evalúa **8 regiones semánticas** (*piel, vegetación, tierra/madera, cielo, agua, sombras, altas luces y neutros*) sobre el píxel original sin desplazar.
- **Recorte automático** de barras de *letterbox* y tiras de paleta de color en referencias.
- **Controles de Separación Cromática en vivo:** límite de calidez en sombras, preservación de verdes, riqueza de tierra/madera (con guarda anti-magenta) y cono de protección de piel.
- **Vista de Máscaras Semánticas en GPU (QC Overlay):** Visualiza en tiempo real qué píxeles detecta y protege el motor OKLCh (*Todas, Piel, Verdes, Tierra, Sombras*).

### 3. Selector inteligente de referencias y Auto-Match en 1 clic
- Clasifica y ordena bibliotecas de referencias por afinidad semántica y lumínica respecto al clip activo (`%` de afinidad, etiqueta de escena y motivo de coincidencia).
- Soporta subir imágenes individuales, arrastrar y soltar, y cargar carpetas completas de referencias.
- Modo **Lote (Batch)** para emparejar múltiples tomas contra referencias de proyecto o de la Timeline.

### 4. Puente en vivo con DaVinci Resolve Studio 21.x
- Detecta proyecto, timeline, clip, timecode y versiones activas en la página Color.
- **Selector rápido de Versiones** directamente en la barra de puente para alternar entre las versiones de color del clip sin salir de GradeSplit.
- Envía **PowerGrades modulares de 13 nodos** o LUTs `.cube` (`33³` / `65³`) creando una versión protegida (`GS_*`) para no sobrescribir tu grade original.
- **Validador Resolve integrado:** lee Color Management del proyecto, detecta conflictos de doble CST o LUT duplicada, muestra de forma transparente los límites de la API (`API_UNAVAILABLE`) y compara el visor en vivo contra `ExportCurrentFrameAsStill`.

### 5. Visor GPU, Video Pro y Exportación de Comparativas
- **Visor GPU WebGL2 (60 FPS):** Interpolación tetraédrica exacta de Sakamoto, modos *Wipe* (vertical, horizontal, diagonal), *Antes | Después*, *Ref | Después* y *Scopes* en vivo.
- **Video Pro (FFmpeg/FFprobe):** Soporte para MP4, MOV, ProRes, MXF y 10-bit H.265/XAVC con detección automática de cámara y decodificación exacta `BT.709` + rango de datos.
- **Exportador de comparativas:** PNG/JPG/WebM, formatos `Original`, `16:9`, `9:16`, `4:5`, `1:1`, `2.39:1`, etiquetas, barra de metadatos (*slate*), marca de agua, reportes técnicos y hojas de contacto.

---

## Stack tecnológico

- **UI y Visor:** React 18 · TypeScript 5 · Vite 6 · WebGL2 (`RGBA32F`)
- **Escritorio y Media:** Electron 33 · FFmpeg / FFprobe
- **Puente DaVinci:** Python (`ResolvePython` + `DaVinciResolveScript`)
- **Ciencia del color:** CIE XYZ D65 · DaVinci Wide Gamut / Intermediate · OKLab / OKLCh · ΔE2000 · ASC CDL · 3D LUT `.cube`

---

## Inicio rápido

```bash
# 1. Instalar dependencias
npm install

# 2. Ejecutar en modo desarrollo (Vite + Electron)
npm run dev

# 3. Compilar para producción y abrir
npm start

# 4. Generar instalador NSIS y ejecutable portable para Windows (carpeta release/)
npm run dist:win
```

> **Requisito para el puente en vivo con DaVinci Resolve Studio:** activa en Resolve `Preferences → System → General → External scripting using = Local` y reinicia Resolve.

---

## Pruebas automatizadas

```bash
npx tsc --noEmit      # Verificación estricta de tipos TypeScript
npm run test:color    # Benchmark de fidelidad cromática (7 escenas + foto real)
npm run test:pipeline # Validación antes/después en 6 fotografías reales
npm run test:resolve  # Validación de 4 perfiles Log y precisión CST 33³ vs 65³
```

---

## Atajos de teclado (Comparador)

`A` Ver Referencia 100% · `B` Ver Final 100% · `R` Centrar wipe al 50% · `←`/`→` Ajuste fino · `S` Scopes · `F` False Color · `M` Monocromo · `Tab` Modo Cine · `Ctrl+C` Copiar comparativa al portapapeles.
