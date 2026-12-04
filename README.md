# GradeSplit — Comparador de Stills de Corrección de Color

Aplicación de escritorio (Electron + React + TypeScript) diseñada para coloristas: permite comparar dos stills (**Referencia** vs **Final**) y exportar la comparativa en alta resolución (`PNG` o `JPG`) con control total de encuadre, etiquetas, barra de metadatos y marca de agua.

## Inicio rápido

1. **Abrir la aplicación:** haz doble clic en `Abrir-GradeSplit.bat` o ejecuta:
   ```bash
   npm start
   ```
2. **Modo desarrollo (con recarga en vivo):**
   ```bash
   npm run dev
   ```
3. **Generar instalador `.exe` y versión portable para Windows:** haz doble clic en `Generar-Instalador-Windows.bat` o ejecuta:
   ```bash
   npm run dist:win
   ```
   Los ejecutables se generarán en la carpeta `release/`.

## Funciones principales

- **Formatos soportados:** `PNG`, `JPG`, `WebP` y `TIFF` (8-bit y 16-bit, ideal para stills exportados desde DaVinci Resolve).
- **Modos de comparación:** Wipe vertical, Wipe horizontal, Wipe diagonal (ángulo ajustable de -65° a +65°), Lado a lado horizontal y Apilado vertical.
- **Presets de relación de aspecto:** `Original`, `16:9`, `9:16` (Reels/TikTok), `4:5` (Instagram), `1:1` y `2.39:1` (Scope), con ajuste `Cubrir (Crop + reencuadre X/Y)` o `Ajustar (fondo sólido o desenfocado)`.
- **Etiquetas y línea divisoria:** Textos editables, estilos visuales (`Píldora`, `Técnica`, `Barra lateral`, `Minimalista`), grosor, color, sombra y opción de incluir o no el círculo divisor en la exportación.
- **Barra de metadatos (Slate):** Proyecto, escena/plano, cámara/espacio de color, LUT y notas; ubicable fuera de la imagen (sin tapar píxeles) o superpuesta.
- **Marca de agua / Logo:** Carga de PNG/SVG/WebP/JPG en cualquier esquina, centro o integrado dentro de la barra de metadatos.
- **Presets de estudio:** Guarda y reutiliza configuraciones completas (etiquetas, formato, metadatos y logo).
- **Atajos de teclado:** `A` (ver Referencia 100%), `B` (ver Final 100%), `R` (centrar wipe al 50%), `←`/`→` (ajuste fino del corte), `0` (ajustar zoom a pantalla), `Rueda del ratón` (zoom), `Alt + Arrastrar` (mover imagen ampliada).
