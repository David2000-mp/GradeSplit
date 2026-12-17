# INTENZA Color — Plugin Nativo para Adobe Premiere Pro y After Effects (`IntenzaColor.aex`)

Este directorio contiene la implementación nativa **C++17 + NVIDIA CUDA** del motor **INTENZA Color Engine** para **Adobe Premiere Pro** y **Adobe After Effects**, compartiendo el 100% del núcleo matemático (`core/include`) y kernels CUDA (`ofx/src/CudaKernels.cu`).

## Cómo compilar `IntenzaColor.aex` en Windows (1 paso)
1. Descarga gratis el **Adobe After Effects / Premiere Pro SDK** desde [Adobe Developer Console](https://developer.adobe.com/console) y descomprímelo en `premiere/sdk/` (debe existir `premiere/sdk/Examples/Headers/AE_Effect.h`).
2. Ejecuta:
   ```powershell
   npm run build:premiere
   ```
3. Copia `premiere\build\IntenzaColor.aex` a:
   ```text
   C:\Program Files\Adobe\Common\Plug-ins\7.0\MediaCore\IntenzaColor.aex
   ```
4. Reinicia Adobe Premiere Pro: aparecerá en **Efectos de video → INTENZA Color → INTENZA Color Engine**.
