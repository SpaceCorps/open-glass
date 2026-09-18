export interface OpticalParams {
  /** Index of Refraction (e.g. 1.0 = air, 1.49 = acrylic, 1.52 = crown glass). */
  ior?: number;
  /** Dual Kawase frosted glass blur radius in pixels. */
  blurRadius?: number;
  /** Chromatic aberration spectral dispersion coefficient. */
  dispersion?: number;
  /** Specular rim lighting falloff power. */
  rimPower?: number;
  /** Fresnel sheen intensity along glass boundaries. */
  sheenIntensity?: number;
  /** Directional light angle in radians. */
  lightAngle?: number;
  /** Surface micro-roughness / frosting grain intensity. */
  roughness?: number;
  /**
   * Chroma boost applied after the tint mix; 1.0 leaves the backdrop's saturation untouched. The
   * default sits just above that, because real glass transmits chroma rather than amplifying it —
   * the CSS `saturate(180%)` fallback is a stylization, not what the physical panel does.
   */
  saturation?: number;
  /** Surface glass tint color (RGBA normalized 0.0 - 1.0). */
  tintColor?: [number, number, number, number];
}

export interface GlassQuadDescriptor {
  id: string | number;
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  optical?: OpticalParams;
}

export type GlassRendererBackend = "auto" | "webgpu" | "webgl2";

export type BackgroundTextureSource =
  | HTMLCanvasElement
  | OffscreenCanvas
  | ImageBitmap
  | ImageData
  | HTMLImageElement
  | HTMLVideoElement;

export interface GlassEngineConfig {
  backend?: GlassRendererBackend;
  width?: number;
  height?: number;
  /**
   * Device pixels per CSS pixel for the canvas backing store. Defaults to `window.devicePixelRatio`,
   * capped at 2 — see `MAX_PIXEL_RATIO`.
   */
  pixelRatio?: number;
  /** Enable automatic offscreen framebuffer allocation for background sampling. */
  enableBackgroundCapture?: boolean;
}

export interface GlassEngine {
  readonly backend: "webgpu" | "webgl2";
  readonly canvas: HTMLCanvasElement;
  resize(width: number, height: number): void;
  updateQuads(quads: GlassQuadDescriptor[]): void;
  /** Ingest an external image source or offscreen canvas as the background texture. */
  updateBackgroundSource(source: BackgroundTextureSource): void;
  /**
   * Tell the renderer where the backdrop raster sits on the canvas, in CSS pixels relative to the
   * canvas origin.
   *
   * The capture pipeline rasterizes a single DOM element, so its texture covers that element's rect
   * and not the whole canvas; without this the composite stretches an arbitrary sub-region of the
   * page across every panel. Optional, so a stand-in engine need not implement it — a renderer that
   * is never told treats the backdrop as covering the whole canvas.
   */
  setBackdropPlacement?(x: number, y: number, width: number, height: number): void;
  /** Check if a valid background texture has been provided. */
  hasBackgroundSource(): boolean;
  /**
   * Whether the backend is actually compositing glass pixels, so consumers can drop their CSS
   * fallback. Optional: a stand-in engine need not implement it, and callers must treat a missing
   * implementation as `false` (`engine.isRenderReady?.() ?? false`).
   */
  isRenderReady?(): boolean;
  render(): void;
  destroy(): void;
}
