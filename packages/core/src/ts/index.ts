import initWasm, {
  calculate_fresnel,
  init_panic_hook,
  RendererBackend,
  WasmGlassEngine,
} from "@open-glass/core/wasm";
import type {
  BackgroundTextureSource,
  GlassEngine,
  GlassEngineConfig,
  GlassQuadDescriptor,
  GlassRendererBackend,
  OpticalParams,
} from "./types";
import { warnOnce } from "./warn";

export * from "./types";
export * from "./capture";

export type { InitInput, InitOutput, SyncInitInput } from "@open-glass/core/wasm";

export { calculate_fresnel, init_panic_hook, RendererBackend, WasmGlassEngine };

/**
 * Whether the renderer backend composites real pixels.
 *
 * `WebGl2Renderer` in `packages/core/src/renderer/webgl2.rs` is a complete dual-Kawase blur plus
 * rounded-rect composite pipeline, and `createGlassEngine()` now awaits `initWasmEngine()` before it
 * constructs the facade, so the renderer compiles its GLSL programs and issues draw calls at runtime
 * in the browser.
 *
 * The claim is measured, not assumed. `packages/core/tests/webgl2_browser.rs` uploads a
 * four-quadrant backdrop under `wasm-pack test --headless --chrome`, renders a panel over it and reads
 * the framebuffer back, asserting the interior is non-uniform and that each sample tracks the DOM
 * quadrant beneath it. In the playground under headless Chrome, hiding the glass canvas while leaving
 * the DOM untouched changes the pixels inside every panel and nothing outside one, and the mean
 * absolute luma gradient inside a panel measures ~1.5 with the canvas compositing against ~9.8 without
 * it: fine detail removed, large-scale structure kept, which is a blur rather than a flat fill.
 *
 * This flag is a static claim about the backend, not about any particular engine instance: it says
 * the WebGL2 path draws pixels when it comes up. Per-instance readiness is `isRenderReady()`, which
 * additionally requires a live `wasmEngine` (wasm loaded and the renderer constructed), a
 * `backgroundSource`, and a backdrop the renderer confirms it actually holds
 * (`WasmGlassEngine.has_real_background()`) — a headless context, a blocked wasm fetch, a rejected
 * texture upload or a capture that never rasterized all leave it `false` while this stays `true`.
 *
 * That last requirement is not belt-and-braces. `glass_composite.frag` writes `alpha = 1.0` across the
 * whole rounded-box SDF, so compositing over an empty backdrop paints a uniform opaque rectangle over
 * the DOM — worse than the CSS fallback. `WebGl2Renderer::render` skips the composite pass entirely
 * until a backdrop upload has succeeded, and this gate is what keeps consumers on CSS until then.
 *
 * Consumers key their CSS fallback off `GlassEngine.isRenderReady()`, never off
 * `hasBackgroundSource()` — an uploaded texture says nothing about whether anything was drawn with it.
 */
export const RENDERER_PRODUCES_PIXELS: boolean = true;

export const DEFAULT_OPTICAL_PARAMS: Required<OpticalParams> = {
  ior: 1.52,
  blurRadius: 16,
  dispersion: 0.04,
  // Sets the *width* of the lit rim, not just its falloff: the Fresnel term is
  // `(1 - normal_z)^rimPower` over a bevel whose normal sweeps a quarter circle.
  rimPower: 2.0,
  sheenIntensity: 0.75,
  lightAngle: Math.PI / 2, // straight up: macOS lights its glass from above
  roughness: 0.03,
  // Deliberately *not* the `saturate(180%)` of the CSS fallback. Real glass transmits the backdrop's
  // colour; it does not amplify it. Mirrors `OpticalParams::default()` in `optical/physics.rs`,
  // which carries the reference measurement this is calibrated against.
  saturation: 1.12,
  tintColor: [0.96, 0.98, 1.0, 0.05],
};

/**
 * Device pixels per CSS pixel to render the glass layer at.
 *
 * Capped at 2. The backing store's cost is quadratic in this, and a 3x phone display resolves the
 * bevel and the rim hairline just as well at 2x as at 3x. Falls back to 1 wherever
 * `devicePixelRatio` is unavailable (Node, jsdom), which keeps every non-browser caller on the
 * one-to-one mapping it had before.
 */
export const MAX_PIXEL_RATIO = 2;

export function resolvePixelRatio(requested?: number): number {
  const fromWindow = typeof window !== "undefined" ? window.devicePixelRatio : undefined;
  // An explicit zero/NaN check, not `??`: a mocked window can report 0, which is defined.
  const candidate =
    requested && requested > 0 ? requested : fromWindow && fromWindow > 0 ? fromWindow : 1;
  return Math.min(candidate, MAX_PIXEL_RATIO);
}

let wasmEngineLoaded = false;

/**
 * Check whether the WebAssembly optical engine is initialized and ready.
 */
export function isWasmEngineLoaded(): boolean {
  return wasmEngineLoaded;
}

/**
 * Initialize the open-glass WebAssembly optical engine.
 *
 * @param wasmModuleUrlOrBuffer Optional module source (URL, Response, ArrayBuffer, BufferSource, or WebAssembly.Module).
 * In browser contexts, defaults to the bundled wasm binary loaded via standard ES module mechanisms.
 * In Node.js / test environments, automatically resolves and loads the local wasm binary if no argument is provided.
 */
export async function initWasmEngine(
  wasmModuleUrlOrBuffer?:
    | string
    | ArrayBuffer
    | ArrayBufferView
    | Response
    | URL
    | WebAssembly.Module,
): Promise<void> {
  if (wasmEngineLoaded) {
    return;
  }

  let source: unknown = wasmModuleUrlOrBuffer;

  // In Node.js environments where fetch does not support file:// URLs,
  // load the wasm file directly into a buffer if no custom source is provided.
  if (typeof source === "undefined" && typeof process !== "undefined" && process.versions?.node) {
    try {
      const { existsSync, readFileSync } = await import("node:fs");
      const { fileURLToPath } = await import("node:url");
      const candidate1 = fileURLToPath(new URL("./wasm/open_glass_core_bg.wasm", import.meta.url));
      const candidate2 = fileURLToPath(
        new URL("../../dist/wasm/open_glass_core_bg.wasm", import.meta.url),
      );
      if (existsSync(candidate1)) {
        source = readFileSync(candidate1);
      } else if (existsSync(candidate2)) {
        source = readFileSync(candidate2);
      }
    } catch {
      // Fall through to standard default loader
    }
  }

  if (source !== undefined) {
    await initWasm({ module_or_path: source as any });
  } else {
    await initWasm();
  }

  try {
    init_panic_hook();
  } catch {
    // Console panic hook initialization is best-effort
  }

  wasmEngineLoaded = true;
}

/**
 * Calculate Fresnel reflectance using Schlick's approximation.
 * Delegates to the Rust WebAssembly implementation when initialized, or uses a TypeScript fallback.
 */
export function calculateFresnel(cosTheta: number, n1: number, n2: number): number {
  if (wasmEngineLoaded) {
    return calculate_fresnel(cosTheta, n1, n2);
  }
  const r0 = Math.pow((n1 - n2) / (n1 + n2), 2);
  const clampedCos = Math.max(0, Math.min(1, cosTheta));
  return r0 + (1 - r0) * Math.pow(1 - clampedCos, 5);
}

/**
 * Probe WebGPU availability in the current browsing context.
 */
export async function probeWebGpuSupport(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return false;
  }
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

/**
 * Determine the active graphics backend given the user configuration.
 */
export async function negotiateBackend(
  requested: GlassRendererBackend = "auto",
): Promise<"webgpu" | "webgl2"> {
  if (requested === "webgl2") {
    return "webgl2";
  }
  if (requested === "webgpu") {
    const hasWebGpu = await probeWebGpuSupport();
    if (!hasWebGpu) {
      console.warn("[open-glass] WebGPU requested but not supported; falling back to WebGL2.");
    } else {
      console.warn(
        "[open-glass] WebGPU is supported by this browser but the WebGPU renderer is not " +
          "implemented yet; falling back to WebGL2.",
      );
    }
    return "webgl2";
  }
  // Auto negotiation always lands on WebGL2 while `WebGpuRenderer::new` is a stub that unconditionally
  // returns Err (see packages/core/src/renderer/webgpu.rs). Reporting "webgpu" off a resolving
  // `requestAdapter()` — true on any ordinary modern Chrome — was a lie with teeth: `WasmGlassEngine`
  // silently falls back to `WebGl2Renderer`, so a live WebGL2 renderer would be labelled "webgpu" and
  // every backend-gated code path skipped over it. This returns the backend that will actually run.
  return "webgl2";
}

class GlassEngineImpl implements GlassEngine {
  readonly backend: "webgpu" | "webgl2";
  readonly canvas: HTMLCanvasElement;
  private quads: GlassQuadDescriptor[] = [];
  private glContext: WebGL2RenderingContext | null = null;
  private wasmEngine: WasmGlassEngine | null = null;
  private destroyed = false;
  private backgroundSource: BackgroundTextureSource | null = null;
  // No JS-side WebGL background texture. There used to be one, filled by a `texImage2D` fallback in
  // `updateBackgroundSource`, and nothing in the repo ever sampled it: `WebGl2Renderer` owns its own
  // `background_texture` and the composite shader only ever reads the blur mip chain. The fallback
  // wrote pixels into a texture that was allocated, uploaded to and deleted without being drawn, which
  // made a failed Rust upload look survivable. Removed rather than kept as a decorative no-op.
  private bgTextureWebGPU: unknown = null;
  /**
   * Device pixels per CSS pixel for the canvas backing store.
   *
   * Without this the drawing buffer was sized in CSS pixels, so on any retina display the entire
   * glass layer rendered at half resolution and was upscaled by the compositor — the rim highlight
   * and the bevel, both only a few pixels wide, blurred into a soft grey band. Capped at 2: beyond
   * that the cost is quadratic and the bevel is already comfortably resolved.
   */
  private pixelRatio = 1;
  constructor(canvas: HTMLCanvasElement, backend: "webgpu" | "webgl2", pixelRatio?: number) {
    this.canvas = canvas;
    this.backend = backend;
    this.pixelRatio = resolvePixelRatio(pixelRatio);
    this.initContext();
    this.initWasm();
  }

  private initContext(): void {
    if (this.backend === "webgl2") {
      try {
        this.glContext = this.canvas.getContext("webgl2", {
          alpha: true,
          premultipliedAlpha: false,
          antialias: true,
        });
      } catch {
        this.glContext = null;
      }
    }
  }

  private initWasm(): void {
    if (isWasmEngineLoaded()) {
      try {
        const backendEnum =
          this.backend === "webgpu" ? RendererBackend.WebGpu : RendererBackend.WebGl2;
        const width = this.canvas.width || 300;
        const height = this.canvas.height || 150;
        this.wasmEngine = new WasmGlassEngine(this.canvas, backendEnum, width, height);
      } catch (error) {
        // Fall back gracefully to the CSS path if WasmGlassEngine construction fails — but say why.
        // `WebGl2Renderer::new` formats the driver's own info log (`shader compilation failed: {log}`,
        // `program link failed: {log}`, `blur framebuffer is incomplete (status {status})`) and this
        // catch used to discard all of it, so a GLSL error presented as glass that never turned on.
        this.wasmEngine = null;
        warnOnce(
          "wasm-renderer-construction",
          "the wasm glass renderer could not be constructed; falling back to CSS glass:",
          error,
        );
      }
    }
  }

  /**
   * Size the canvas from a CSS-pixel box.
   *
   * The backing store is `pixelRatio` times larger, while the CSS box stays as laid out. Every
   * geometry input the renderer takes — quad rects, the backdrop placement — is in CSS pixels, and
   * `run_composite_pass` scales them by the drawing buffer's own dimensions, so nothing downstream
   * needs to know the ratio.
   */
  resize(width: number, height: number): void {
    if (this.destroyed) return;
    const deviceWidth = Math.max(1, Math.round(width * this.pixelRatio));
    const deviceHeight = Math.max(1, Math.round(height * this.pixelRatio));
    this.canvas.width = deviceWidth;
    this.canvas.height = deviceHeight;
    if (this.glContext) {
      this.glContext.viewport(0, 0, deviceWidth, deviceHeight);
    }
    if (this.wasmEngine) {
      try {
        this.wasmEngine.resize(deviceWidth, deviceHeight);
      } catch {
        // ignore
      }
    }
  }

  setBackdropPlacement(x: number, y: number, width: number, height: number): void {
    if (this.destroyed || !this.wasmEngine) return;
    try {
      // Scaled into device pixels, the space the renderer's own width/height live in. Passing CSS
      // pixels would place the backdrop at 1/pixelRatio of its true size on a retina display.
      this.wasmEngine.set_backdrop_placement(
        x * this.pixelRatio,
        y * this.pixelRatio,
        width * this.pixelRatio,
        height * this.pixelRatio,
      );
    } catch {
      // An older wasm binary without the export: the composite falls back to treating the backdrop
      // as full-canvas, which is what it did before this existed.
    }
  }

  updateQuads(quads: GlassQuadDescriptor[]): void {
    if (this.destroyed) return;
    this.quads = [...quads];
    if (!this.wasmEngine && isWasmEngineLoaded()) {
      this.initWasm();
    }
    if (this.wasmEngine) {
      try {
        this.wasmEngine.clear_quads();
        for (const quad of quads) {
          const optical = { ...DEFAULT_OPTICAL_PARAMS, ...quad.optical };
          // Positional, and the order must mirror `OpticalParams`' field order in
          // `packages/core/src/optical/physics.rs`. A swap here is silent — it would feed the
          // saturation into a tint channel — so `packages/core/tests/webgl2_browser.rs`'s
          // `the_saturation_term_reaches_the_composite` and `engine.test.ts`' argument-order
          // assertion both pin it.
          // CSS pixels in, device pixels out: the renderer measures everything against the drawing
          // buffer. `cornerRadius` scales with them, or the bevel would be a different physical
          // width on a retina display than on a standard one.
          const scale = this.pixelRatio;
          this.wasmEngine.add_quad(
            quad.x * scale,
            quad.y * scale,
            quad.width * scale,
            quad.height * scale,
            quad.cornerRadius * scale,
            optical.ior,
            optical.blurRadius * scale,
            optical.dispersion,
            optical.rimPower,
            optical.sheenIntensity,
            optical.lightAngle,
            optical.roughness,
            optical.saturation,
            optical.tintColor[0],
            optical.tintColor[1],
            optical.tintColor[2],
            optical.tintColor[3],
          );
        }
      } catch {
        // ignore
      }
    }
  }

  /**
   * Hand a canvas-backed backdrop to the Rust renderer, which owns the WebGL2 background texture.
   *
   * `uploaded` is false when Rust cannot accept this source, so the caller falls back to the JS
   * upload. `error` carries a thrown rejection rather than warning about it here: the JS path may
   * still accept the same source, and only a failure of *both* paths is worth telling anyone about.
   */
  private uploadBackgroundViaWasm(source: BackgroundTextureSource): {
    uploaded: boolean;
    error: unknown;
  } {
    if (!this.wasmEngine) return { uploaded: false, error: null };
    try {
      if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
        this.wasmEngine.set_background_from_canvas(source);
        return { uploaded: true, error: null };
      }
      if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas) {
        this.wasmEngine.set_background_from_offscreen_canvas(source);
        return { uploaded: true, error: null };
      }
    } catch (error) {
      return { uploaded: false, error };
    }
    return { uploaded: false, error: null };
  }

  updateBackgroundSource(source: BackgroundTextureSource): void {
    if (this.destroyed) return;
    this.backgroundSource = source;

    // Thrown upload failures accumulate here instead of being swallowed. A tainted capture canvas
    // makes *every* upload route throw `SecurityError`, and with both catches silent the symptom was
    // glass that composites over a permanently blank texture — flat, and with nothing in the console.
    let uploadError: unknown = null;

    // Routed off the presence of the wasm engine, deliberately not off `this.backend`. The renderer
    // that actually runs is `WebGl2Renderer` whatever `negotiateBackend` reported, so gating the
    // upload on `backend === "webgl2"` meant a browser negotiated onto any other backend kept a live
    // wasm renderer that could never be handed a backdrop — and composited a grey block over the DOM
    // because `backgroundSource` was assigned anyway.
    //
    // ImageBitmap / ImageData / HTMLImageElement / HTMLVideoElement are not accepted by the Rust
    // entry points; those sources leave the backdrop untouched, which `isRenderReady()` reflects.
    if (this.wasmEngine) {
      const wasmUpload = this.uploadBackgroundViaWasm(source);
      if (wasmUpload.uploaded) {
        return;
      }
      uploadError = wasmUpload.error;
    }

    if (this.backend === "webgpu") {
      try {
        const gpuNav = typeof navigator !== "undefined" ? (navigator as any).gpu : null;
        if (gpuNav && (this.canvas as any)._gpuDevice) {
          const device = (this.canvas as any)._gpuDevice;
          const width = (source as any).width || this.canvas.width || 300;
          const height = (source as any).height || this.canvas.height || 150;
          if (!this.bgTextureWebGPU && device.createTexture) {
            this.bgTextureWebGPU = device.createTexture({
              size: [width, height, 1],
              format: "rgba8unorm",
              usage: 0x04 | 0x08 | 0x10, // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT
            });
          }
          if (this.bgTextureWebGPU && device.queue?.copyExternalImageToTexture) {
            device.queue.copyExternalImageToTexture(
              { source: source as any },
              { texture: this.bgTextureWebGPU },
              [width, height],
            );
          }
        }
      } catch (error) {
        uploadError = error;
      }
    }

    if (uploadError) {
      warnOnce(
        "background-texture-upload",
        "failed to upload the backdrop texture; the glass composite has no content to refract " +
          "and will render flat:",
        uploadError,
      );
    }
  }

  hasBackgroundSource(): boolean {
    return this.backgroundSource !== null;
  }

  /**
   * Whether the renderer holds a backdrop raster it can actually refract.
   *
   * Asked of Rust rather than inferred from `backgroundSource`, because assigning that field says
   * only that a source was handed over — not that `texImage2D` accepted it. `WebGl2Renderer` sets its
   * own flag exclusively on a successful upload, never for the 1x1 transparent seed it allocates at
   * construction.
   */
  private hasRealBackdrop(): boolean {
    if (!this.wasmEngine) return false;
    try {
      return this.wasmEngine.has_real_background();
    } catch {
      // An older wasm binary without the export: treat the unknown as not ready rather than claiming
      // a backdrop we cannot confirm.
      return false;
    }
  }

  isRenderReady(): boolean {
    return (
      RENDERER_PRODUCES_PIXELS &&
      !this.destroyed &&
      this.backgroundSource !== null &&
      this.wasmEngine !== null &&
      // A live renderer is not a drawn frame: without a real backdrop the composite pass is skipped
      // (see WebGl2Renderer::render), so reporting readiness here would strip every consumer's CSS
      // blur in exchange for an empty canvas.
      this.hasRealBackdrop()
    );
  }

  render(): void {
    if (this.destroyed) return;
    if (!this.wasmEngine && isWasmEngineLoaded()) {
      this.initWasm();
    }
    if (this.wasmEngine) {
      try {
        this.wasmEngine.render();
        return;
      } catch (error) {
        // Fallback to a WebGL2 clear if wasm render errors in a headless/mock context.
        warnOnce("wasm-render", "the wasm renderer threw while drawing a frame:", error);
      }
    }
    if (this.glContext) {
      const gl = this.glContext;
      gl.clearColor(0.0, 0.0, 0.0, 0.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.wasmEngine) {
      try {
        this.wasmEngine.free();
      } catch {
        // ignore
      }
      this.wasmEngine = null;
    }
    if (this.bgTextureWebGPU) {
      try {
        (this.bgTextureWebGPU as any).destroy?.();
      } catch {
        // ignore
      }
      this.bgTextureWebGPU = null;
    }
    this.backgroundSource = null;
    this.quads = [];
    this.glContext = null;
  }
}

/**
 * Initialize an Apple Glass optical GPU engine on the given HTML canvas element.
 */
export async function createGlassEngine(
  canvas: HTMLCanvasElement,
  config: GlassEngineConfig = {},
): Promise<GlassEngine> {
  const backend = await negotiateBackend(config.backend ?? "auto");

  // Mount the wasm optical engine before constructing the facade: GlassEngineImpl's constructor only
  // builds a WasmGlassEngine when isWasmEngineLoaded() is already true. Failure here is not fatal —
  // no WebGL2, a blocked wasm fetch or a headless context must still yield a working engine that
  // degrades to the CSS fallback, so this never rethrows.
  try {
    await initWasmEngine();
  } catch (error) {
    console.warn(
      "[open-glass] wasm optical engine failed to initialize; using CSS fallback:",
      error,
    );
  }

  const engine = new GlassEngineImpl(canvas, backend, config.pixelRatio);

  // An explicit zero check, not `??`: an unlaid-out canvas reports clientWidth 0, which is a
  // perfectly defined number, so `??` would never fire and the engine would start 0x0.
  const measuredWidth = canvas.clientWidth > 0 ? canvas.clientWidth : 300;
  const measuredHeight = canvas.clientHeight > 0 ? canvas.clientHeight : 150;
  const initialWidth = config.width && config.width > 0 ? config.width : measuredWidth;
  const initialHeight = config.height && config.height > 0 ? config.height : measuredHeight;
  engine.resize(initialWidth, initialHeight);

  return engine;
}
