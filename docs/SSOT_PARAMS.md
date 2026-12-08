# GradeSplitFilm — Contrato SSOT de Parámetros (v1.0.0)

> Documento generado automáticamente desde `specs/film_params.schema.json`. No editar manualmente.

- **Licencia:** Apache-2.0
- **Plugin OpenFX:** `GradeSplitFilm.ofx.bundle` (`com.gradesplit.film.engine`)
- **Categoría DaVinci Resolve:** `GradeSplit`
- **Total de secciones:** 8
- **Total de parámetros:** 69

## 1. Input (`input`)

Color space decode, working space, and scene exposure/white balance.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `input.inputSpace` | `gsf_in_space` | `enum` | `rec709`, `slog3`, `bmdfilm5`, `logc3`, `logc4`, `clog3`, `vlog`, `dlog_m`, `dlog`, `redlog3g10`, `applelog`, `davinci_intermediate`, `generic_log`, `custom_cst_lut` | `rec709` | Camera OETF / gamut decoded to scene-linear before sensitometry. |
| `input.workingSpace` | `gsf_in_work_space` | `enum` | `dwg`, `rec709` | `dwg` | Internal wide-gamut or display-referred working space. |
| `input.exposureEv` | `gsf_in_exp_ev` | `float` | -4 .. 4 EV | `0` | Photographic scene-linear exposure compensation in stops (2^EV). |
| `input.tempShift` | `gsf_in_temp` | `float` | -1 .. 1 | `0` | Pre-emulsion chromatic adaptation along warm/cool axis. |
| `input.tintShift` | `gsf_in_tint` | `float` | -1 .. 1 | `0` | Pre-emulsion green/magenta balance. |

## 2. Film (`film`)

Physical Hurter-Driffield (H&D) sensitometry, CMY optical density, DIR couplers, and developer/compression/expand.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `film.enabled` | `gsf_film_enable` | `bool` | `false` / `true` | `false` | Master bypass for the photochemical film negative stage. |
| `film.profileId` | `gsf_film_profile` | `string` | — | `gs-daylight-250d` | Identifier of an original .gsfilm.json negative/slide/B&W profile. |
| `film.engineMode` | `gsf_film_mode` | `enum` | `physical_hd`, `legacy_rec709` | `physical_hd` | Physical log10(E) H&D + CMY density + DIR engine vs legacy v2.7 display curve. |
| `film.pushPullEv` | `gsf_film_push_ev` | `float` | -2 .. 2 EV | `0` | Push (+EV) or Pull (-EV) development shift modifying exposure index, gamma slope, and toe. |
| `film.density` | `gsf_film_density` | `float` | 0 .. 1 | `0.5` | Subtractive CMY optical dye density scaling (0.5 = profile nominal). |
| `film.dirCouplerStrength` | `gsf_film_dir` | `float` | 0 .. 2 | `1` | Interlayer Dye Inhibitor Releasing (DIR) coupling multiplier in optical density space. |
| `film.developerEnabled` | `gsf_dev_enable` | `bool` | `false` / `true` | `false` | Enables developer contrast, gamma, color separation, and boost. |
| `film.developerContrast` | `gsf_dev_contrast` | `float` | -0.5 .. 0.6 | `0` | H&D midtone slope adjustment from development time/agitation. |
| `film.developerGamma` | `gsf_dev_gamma` | `float` | -0.4 .. 0.4 | `0` | Midtone density gamma bias. |
| `film.colorSeparation` | `gsf_dev_sep` | `float` | -0.5 .. 0.8 | `0` | Subtractive chroma separation with luminance-preserving dye deepening. |
| `film.colorBoost` | `gsf_dev_boost` | `float` | -0.5 .. 0.8 | `0` | Vibrance-weighted chromatic lift protecting already saturated hues. |
| `film.compressionEnabled` | `gsf_cmp_enable` | `bool` | `false` / `true` | `false` | Enables smooth hyperbolic highlight shoulder compression. |
| `film.compressionRollOff` | `gsf_cmp_rolloff` | `float` | 0 .. 1 | `0.45` | Strength of exponential shoulder compression. |
| `film.compressionShoulder` | `gsf_cmp_shoulder` | `float` | 0.55 .. 0.92 | `0.72` | Luminance threshold where highlight roll-off begins. |
| `film.compressionWhitePoint` | `gsf_cmp_white` | `float` | 0.85 .. 1 | `0.98` | Asymptotic highlight ceiling. |
| `film.compressionShadowProtect` | `gsf_cmp_sh_prot` | `float` | 0 .. 1 | `0.5` | Prevents toe crushing during strong highlight compression. |
| `film.expandEnabled` | `gsf_exp_enable` | `bool` | `false` / `true` | `false` | Black/white point expansion and shadow/highlight recovery. |
| `film.expandBlackPoint` | `gsf_exp_black` | `float` | -0.1 .. 0.15 | `0` | Toe black point remapping. |
| `film.expandWhitePoint` | `gsf_exp_white` | `float` | 0.85 .. 1.1 | `1` | Shoulder white point remapping. |
| `film.expandShadowRecovery` | `gsf_exp_sh_rec` | `float` | -0.5 .. 0.5 | `0` | Smooth low-luma recovery. |
| `film.expandHighlightRecovery` | `gsf_exp_hi_rec` | `float` | -0.5 .. 0.5 | `0` | Smooth high-luma recovery. |
| `film.cmyEnabled` | `gsf_cmy_enable` | `bool` | `false` / `true` | `false` | Subtractive Cyan/Magenta/Yellow optical enlarger filtration. |
| `film.cmyCyan` | `gsf_cmy_cyan` | `float` | -1 .. 1 | `0` | Subtractive Cyan density (+Cyan / -Red). |
| `film.cmyMagenta` | `gsf_cmy_magenta` | `float` | -1 .. 1 | `0` | Subtractive Magenta density (+Magenta / -Green). |
| `film.cmyYellow` | `gsf_cmy_yellow` | `float` | -1 .. 1 | `0` | Subtractive Yellow density (+Yellow / -Blue). |
| `film.cmyDensityComp` | `gsf_cmy_dcomp` | `bool` | `false` / `true` | `true` | Normalizes transmittance so CMY filtration preserves neutral luminance. |

## 3. Print (`print`)

Positive print emulsion H&D curve, RGB optical printer lights, and print stock tone reproduction.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `print.enabled` | `gsf_prt_enable` | `bool` | `false` / `true` | `false` | Enables positive print stock H&D emulation and RGB printer lights. |
| `print.profileId` | `gsf_prt_profile` | `string` | — | `gs-print-cinema-d65` | Identifier of an original .gsfilm.json print stock or Resolve LUT print profile. |
| `print.exposureEv` | `gsf_prt_exp_ev` | `float` | -1.5 .. 1.5 EV | `0` | Master optical printer exposure in stops. |
| `print.printerLightR` | `gsf_prt_light_r` | `float` | -12 .. 12 pts | `0` | Optical printer Red light trim in printer points (12 pts = 0.5 EV). |
| `print.printerLightG` | `gsf_prt_light_g` | `float` | -12 .. 12 pts | `0` | Optical printer Green light trim in printer points. |
| `print.printerLightB` | `gsf_prt_light_b` | `float` | -12 .. 12 pts | `0` | Optical printer Blue light trim in printer points. |
| `print.contrast` | `gsf_prt_contrast` | `float` | -0.4 .. 0.5 | `0` | Positive print emulsion gamma slope adjustment. |
| `print.density` | `gsf_prt_density` | `float` | 0 .. 1 | `0.5` | Print dye density and Dmax saturation depth. |
| `print.saturation` | `gsf_prt_sat` | `float` | -0.5 .. 0.5 | `0` | Print stock chromatic amplitude trim. |
| `print.lutMix` | `gsf_prt_mix` | `float` | 0 .. 1 | `1` | Blend between dry signal and print output. |

## 4. Grain (`grain`)

Silver-halide density-space film grain parameters (spatial multi-pass in Stage 2 / OFX Stage 3).

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `grain.enabled` | `gsf_grn_enable` | `bool` | `false` / `true` | `false` | Enables silver-halide film grain. |
| `grain.format` | `gsf_grn_format` | `enum` | `8mm`, `16mm`, `35mm`, `65mm` | `35mm` | Simulated film gauge controlling grain scale and clumping. |
| `grain.iso` | `gsf_grn_iso` | `int` | 50 .. 3200 ISO | `250` | Simulated emulsion sensitivity affecting grain variance. |
| `grain.amount` | `gsf_grn_amount` | `float` | 0 .. 1 | `0.25` | Overall film grain modulation strength. |
| `grain.size` | `gsf_grn_size` | `float` | 0.4 .. 2.5 | `1` | Relative grain crystal cluster size. |
| `grain.roughness` | `gsf_grn_rough` | `float` | 0 .. 1 | `0.5` | Micro-clumping variance. |
| `grain.chroma` | `gsf_grn_chroma` | `float` | 0 .. 1 | `0.3` | Dye cloud chromatic separation (0 = monochrome silver grain). |
| `grain.seed` | `gsf_grn_seed` | `int` | 0 .. 65535 | `1337` | Deterministic PCG32 base seed for reproducible renders. |

## 5. Halation (`halation`)

Anti-halation backing red-orange optical backscatter parameters.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `halation.enabled` | `gsf_hal_enable` | `bool` | `false` / `true` | `false` | Enables optical red-orange halation backscatter. |
| `halation.amount` | `gsf_hal_amount` | `float` | 0 .. 1 | `0.35` | Intensity of red-orange backing reflection. |
| `halation.threshold` | `gsf_hal_thresh` | `float` | 0.35 .. 0.98 | `0.78` | Highlight luminance threshold triggering halation. |
| `halation.radius` | `gsf_hal_radius` | `float` | 0.1 .. 1 | `0.45` | Normalized spatial diffusion radius. |
| `halation.hue` | `gsf_hal_hue` | `float` | -0.5 .. 0.5 | `0` | Red-to-amber tint trim for halation backscatter. |

## 6. Bloom (`bloom`)

Linear-light optical highlight glow and diffusion parameters.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `bloom.enabled` | `gsf_blm_enable` | `bool` | `false` / `true` | `false` | Enables optical highlight bloom. |
| `bloom.amount` | `gsf_blm_amount` | `float` | 0 .. 1 | `0.25` | Intensity of soft highlight glow. |
| `bloom.threshold` | `gsf_blm_thresh` | `float` | 0.4 .. 0.98 | `0.72` | Highlight knee where optical bloom activates. |
| `bloom.radius` | `gsf_blm_radius` | `float` | 0.1 .. 1 | `0.5` | Diffusion spread radius. |
| `bloom.warmth` | `gsf_blm_warmth` | `float` | -0.5 .. 0.5 | `0.1` | Warm/cool color tint of diffused highlight veil. |

## 7. Optics (`optics`)

Lens vignette, chromatic aberration, gate weave, dust, scratches, and diffusion.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `optics.vignetteEnabled` | `gsf_opt_vig_en` | `bool` | `false` / `true` | `false` | Cosine-fourth optical lens falloff. |
| `optics.vignetteAmount` | `gsf_opt_vig_amt` | `float` | 0 .. 1 | `0.28` | Corner illumination attenuation. |
| `optics.vignetteMidpoint` | `gsf_opt_vig_mid` | `float` | 0.2 .. 0.9 | `0.55` | Normalized radial midpoint of lens falloff. |
| `optics.chromaticAberration` | `gsf_opt_ca` | `float` | 0 .. 1 | `0` | Radial red/blue lateral chromatic dispersion. |
| `optics.gateWeave` | `gsf_opt_weave` | `float` | 0 .. 1 | `0` | Sub-pixel mechanical film gate oscillation. |
| `optics.softFocus` | `gsf_opt_soft` | `float` | 0 .. 1 | `0` | Pro-Mist style highlight halation/micro-contrast diffusion. |

## 8. Masks (`masks`)

Perceptual OKLCh semantic mask overlays and chromatic separation guards.

| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |
|---|---|---|---|---|---|
| `masks.overlayMode` | `gsf_msk_overlay` | `enum` | `off`, `all`, `skin`, `vegetation`, `earth`, `shadows` | `off` | Live GPU OKLCh semantic region QC visualization. |
| `masks.skinProtection` | `gsf_msk_skin` | `float` | 0 .. 1 | `0.72` | OKLCh skin hue & chroma preservation factor. |
| `masks.foliageProtection` | `gsf_msk_veg` | `float` | 0 .. 1 | `0.5` | Vegetation chromatic separation guard. |
| `masks.earthRichness` | `gsf_msk_earth` | `float` | 0 .. 1 | `0.5` | Soil and earth anti-magenta preservation. |
