/**
 * GradeSplitFilm — Reusable WebGL2 RGBA16F Framebuffer & Texture Pool (Apache-2.0)
 *
 * Manages named intermediate render targets (full-res ping-pong, half-res halation,
 * 4-level bloom pyramid) with zero per-frame allocations and exact VRAM accounting.
 * Automatically detects EXT_color_buffer_float for RGBA16F (8 bytes/px) and falls back
 * cleanly to RGBA8 (4 bytes/px) on restricted drivers.
 */

export interface RenderTargetSlot {
  name: string;
  width: number;
  height: number;
  fbo: WebGLFramebuffer;
  texture: WebGLTexture;
  bytes: number;
}

export interface GpuMemoryStats {
  pixelFormat: 'RGBA16F' | 'RGBA8';
  bytesPerPixel: number;
  targetCount: number;
  totalBytes: number;
  totalMB: number;
  targets: Array<{ name: string; width: number; height: number; mb: number }>;
}

/**
 * Pure analytical VRAM estimate for the standard Stage 2 Optical Engine buffer pool
 * at any resolution (used in diagnostics, tests, and Stage 3 OFX budgeting).
 */
export function estimateOpticalPoolVramBytes(
  width: number,
  height: number,
  useFloat16 = true
): {
  bytesPerPixel: number;
  totalBytes: number;
  totalMB: number;
  breakdown: Array<{ name: string; width: number; height: number; bytes: number }>;
} {
  const bpp = useFloat16 ? 8 : 4;
  const dims = (div: number): [number, number] => [
    Math.max(1, Math.floor(width / div)),
    Math.max(1, Math.floor(height / div)),
  ];
  const [w2, h2] = dims(2);
  const [w4, h4] = dims(4);
  const [w8, h8] = dims(8);
  const [w16, h16] = dims(16);

  const specs: Array<[string, number, number]> = [
    ['ping_full_a', width, height],
    ['ping_full_b', width, height],
    ['halation_half_a', w2, h2],
    ['halation_half_b', w2, h2],
    ['bloom_mip_0', w2, h2],
    ['bloom_mip_1', w4, h4],
    ['bloom_mip_2', w8, h8],
    ['bloom_mip_3', w16, h16],
    ['bloom_up_0', w2, h2],
    ['bloom_up_1', w4, h4],
    ['bloom_up_2', w8, h8],
  ];

  const breakdown = specs.map(([name, w, h]) => ({
    name,
    width: w,
    height: h,
    bytes: w * h * bpp,
  }));
  const totalBytes = breakdown.reduce((sum, item) => sum + item.bytes, 0);
  return {
    bytesPerPixel: bpp,
    totalBytes,
    totalMB: +(totalBytes / (1024 * 1024)).toFixed(2),
    breakdown,
  };
}

export class WebGLBufferPool {
  private gl: WebGL2RenderingContext;
  private supportsFloat16: boolean;
  private targets = new Map<string, RenderTargetSlot>();

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    // WebGL2 requires EXT_color_buffer_float (or EXT_color_buffer_half_float) to render into RGBA16F
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalf = gl.getExtension('EXT_color_buffer_half_float');
    // OES_texture_half_float_linear is core in WebGL2 for RGBA16F linear filtering
    this.supportsFloat16 = Boolean(extFloat || extHalf);
  }

  public isFloat16Enabled(): boolean {
    return this.supportsFloat16;
  }

  /**
   * Acquires (or lazily creates / resizes) a named render target.
   * Zero allocations on steady-state frames with unchanged dimensions.
   */
  public acquire(name: string, width: number, height: number): RenderTargetSlot {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const existing = this.targets.get(name);
    if (existing && existing.width === w && existing.height === h) {
      return existing;
    }
    if (existing) {
      this.release(name);
    }

    const gl = this.gl;
    const texture = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!texture || !fbo) {
      throw new Error(`[WebGLBufferPool] Failed to allocate FBO/texture for "${name}"`);
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const internalFormat = this.supportsFloat16 ? gl.RGBA16F : gl.RGBA8;
    const type = this.supportsFloat16 ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, gl.RGBA, type, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE && this.supportsFloat16) {
      // Driver lied about RGBA16F renderability: fall back gracefully to RGBA8
      this.supportsFloat16 = false;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    const bpp = this.supportsFloat16 ? 8 : 4;
    const slot: RenderTargetSlot = {
      name,
      width: w,
      height: h,
      fbo,
      texture,
      bytes: w * h * bpp,
    };
    this.targets.set(name, slot);
    return slot;
  }

  public release(name: string): void {
    const slot = this.targets.get(name);
    if (!slot) return;
    this.gl.deleteFramebuffer(slot.fbo);
    this.gl.deleteTexture(slot.texture);
    this.targets.delete(name);
  }

  public getMemoryStats(): GpuMemoryStats {
    const bpp = this.supportsFloat16 ? 8 : 4;
    let totalBytes = 0;
    const targets: Array<{ name: string; width: number; height: number; mb: number }> = [];
    for (const slot of this.targets.values()) {
      totalBytes += slot.bytes;
      targets.push({
        name: slot.name,
        width: slot.width,
        height: slot.height,
        mb: +(slot.bytes / (1024 * 1024)).toFixed(2),
      });
    }
    return {
      pixelFormat: this.supportsFloat16 ? 'RGBA16F' : 'RGBA8',
      bytesPerPixel: bpp,
      targetCount: this.targets.size,
      totalBytes,
      totalMB: +(totalBytes / (1024 * 1024)).toFixed(2),
      targets,
    };
  }

  public dispose(): void {
    for (const key of Array.from(this.targets.keys())) {
      this.release(key);
    }
  }
}
