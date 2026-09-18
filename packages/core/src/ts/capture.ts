export interface DomCapturePipelineOptions {
  /** Target frame rate for DOM rasterization. Defaults to 30. */
  fps?: number;
  /**
   * Scale factor for rasterization resolution. Defaults to `window.devicePixelRatio` capped at 2.
   *
   * The raster is the backdrop the glass refracts, so capturing it at CSS resolution and then
   * sampling it into a retina drawing buffer throws away half the detail the panel could have
   * shown — visible as soft, slightly smeared text behind the glass.
   */
  scale?: number;
  /** Notified every time a capture attempt throws, with the running failure count. */
  onError?: (error: unknown, failureCount: number) => void;
  /** Consecutive failures after which the pipeline stops attempting captures. Defaults to 5. */
  maxFailures?: number;
  /** Upper bound for the exponential retry backoff in milliseconds. Defaults to 5000. */
  maxBackoffMs?: number;
}

/** Upper bound on the capture scale, mirroring the renderer's own `MAX_PIXEL_RATIO`. */
export const MAX_CAPTURE_SCALE = 2;

/** The default capture scale: the display's pixel ratio, capped, and 1 outside a browser. */
export function defaultCaptureScale(): number {
  const ratio = typeof window !== "undefined" ? window.devicePixelRatio : undefined;
  // An explicit zero/NaN check, not `??`: a mocked window can report 0, which is defined.
  return ratio && ratio > 0 ? Math.min(ratio, MAX_CAPTURE_SCALE) : 1;
}

export const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** One ancestor's painted background, positioned relative to the captured element. */
export interface BackdropLayer {
  /** The computed `background-image`, or `"none"`. */
  image: string;
  /** The computed `background-color`. */
  color: string;
  /** Offset and size of the painting ancestor's border box, relative to the capture's top-left. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Everything a rasterized backdrop needs that the captured subtree itself does not carry. */
export interface BackdropBase {
  /** Painting ancestors, back to front — paint in array order. */
  layers: BackdropLayer[];
  /** The opaque colour under them all. */
  baseColor: string;
}

/** The alpha channel of a computed `background-color`, or 0 for `transparent`. */
export function parseCssAlpha(color: string): number {
  if (!color || color === "transparent") return 0;
  const match = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  if (!match) return 1; // a keyword or hex the browser did not normalize: assume opaque
  // Both serializations, because which one `getComputedStyle` returns depends on the engine:
  // legacy `rgba(r, g, b, a)` and modern `rgb(r g b / a)`. Pulling the numbers out rather than
  // splitting on a separator handles either, and the percentage form of the alpha as well.
  const numbers = match[1].match(/-?[\d.]+%?/g);
  if (!numbers || numbers.length < 4) return 1; // three components: no alpha, so opaque
  const alpha = numbers[3];
  const value = alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : Number(alpha);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 1;
}

/**
 * Reconstruct what the compositor paints *behind* the captured subtree.
 *
 * The capture rasterizes one DOM subtree through `foreignObject`, which paints only that subtree.
 * Everything outside it is absent, and every pixel the subtree does not cover comes back
 * transparent. But the shader samples the backdrop's `.rgb` with no alpha to composite against, so
 * a transparent pixel reads as *opaque whatever-RGB-happens-to-be-there*. The playground captures an
 * element that is `rgba(10, 12, 24, 0.4)` sitting on an ancestor's purple radial gradient: its raster
 * is a mostly-transparent near-black, and the glass faithfully refracted a near-black nobody could
 * see. That is what made every panel read as a dark grey slab on a purple desktop rather than a
 * window onto it.
 *
 * Rather than guessing a flat colour, this walks the ancestor chain and collects each ancestor that
 * actually paints — `background-color` with any alpha, or a `background-image` such as a gradient —
 * recording its geometry relative to the capture so the raster can replay the same stack underneath.
 * A gradient reproduced at its own ancestor's size and offset lands exactly where the compositor put
 * it, which a single averaged colour never could.
 *
 * The walk stops at the first fully opaque `background-color`, since nothing behind it is visible.
 */
export function resolveBackdropBase(element: HTMLElement): BackdropBase {
  const view = element.ownerDocument?.defaultView;
  const layers: BackdropLayer[] = [];
  // Opaque black, matching what a browser shows through a fully transparent page.
  const fallback: BackdropBase = { layers, baseColor: "#000000" };
  if (!view?.getComputedStyle || !element.getBoundingClientRect) return fallback;

  const origin = element.getBoundingClientRect();

  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    const image = style.backgroundImage;
    const color = style.backgroundColor;
    const alpha = parseCssAlpha(color);
    const paints = alpha > 0 || (image !== "none" && image !== "");

    if (alpha >= 1 && image === "none") {
      // Fully opaque and nothing layered on it: this is the floor, and it needs no geometry.
      return { layers, baseColor: color };
    }

    if (paints) {
      const rect = node.getBoundingClientRect();
      // Unshifted: `layers` is painted back-to-front, and an ancestor is always behind the ones
      // already collected, so it goes at the front of the list.
      layers.unshift({
        image,
        color,
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        width: rect.width,
        height: rect.height,
      });
    }

    if (alpha >= 1) return { layers, baseColor: color };
  }

  return fallback;
}

/** The backdrop layers as absolutely positioned XHTML divs, to sit under the captured subtree. */
export function backdropLayerMarkup(base: BackdropBase): string {
  return base.layers
    .map((layer) => {
      // Longhands, never the `background` shorthand. A computed `background-image` can be a *list*
      // ("radial-gradient(...), linear-gradient(...)"), and the shorthand parses a colour followed by
      // a list as the final layer's colour — so `background: rgba(0,0,0,0) a, b` silently reassigns
      // which gradient is on top and drops the rest. Here that flipped an opaque warm
      // `linear-gradient` in front of the purple radial one that was supposed to be the backdrop,
      // and then the near-transparent element painted over it, which is why reproducing the
      // ancestor's gradient appeared to do nothing at all.
      const image = layer.image === "none" ? "" : `background-image:${layer.image};`;
      // `escapeXmlAttribute`, because a computed gradient carries commas and parentheses and, via
      // `url(...)`, can carry quotes — any of which would otherwise break the XML parse and blank
      // the entire raster rather than just this layer.
      const style = escapeXmlAttribute(
        `position:absolute;left:${layer.left}px;top:${layer.top}px;` +
          `width:${layer.width}px;height:${layer.height}px;` +
          `background-color:${layer.color};${image}`,
      );
      return `<div xmlns="${XHTML_NAMESPACE}" style="${style}"></div>`;
    })
    .join("");
}

/** XML-escapes an attribute value. */
export function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Ensure a serialized HTML root carries the XHTML namespace so it paints inside `foreignObject`.
 *
 * Everything inside `foreignObject` inherits the SVG namespace unless the subtree root declares its
 * own, in which case the browser has no HTML box to lay out and rasterizes an empty image. The
 * injection is idempotent: some engines already emit `xmlns` when serializing, and a duplicate
 * attribute is an XML parse error, which would blank the raster just as reliably.
 */
export function ensureXhtmlNamespace(serialized: string): string {
  // Attribute values are XML-escaped by XMLSerializer, so `>` cannot appear inside one.
  const tagMatch = /<([a-zA-Z][^\s/>]*)([^>]*)>/.exec(serialized);
  if (!tagMatch) {
    return serialized;
  }

  const [openingTag, tagName, rawAttributes] = tagMatch;
  if (/(^|\s)xmlns\s*=/.test(rawAttributes)) {
    return serialized;
  }

  const isSelfClosing = rawAttributes.trimEnd().endsWith("/");
  const attributes = isSelfClosing ? rawAttributes.replace(/\s*\/\s*$/, "") : rawAttributes;
  const namespaced = `<${tagName}${attributes} xmlns="${XHTML_NAMESPACE}"${isSelfClosing ? " /" : ""}>`;

  return (
    serialized.slice(0, tagMatch.index) +
    namespaced +
    serialized.slice(tagMatch.index + openingTag.length)
  );
}

/**
 * Real-time DOM rasterization pipeline that captures HTML subtrees
 * into GPU-ready canvas or image bitmap textures via SVG ForeignObject.
 */
/** A captured raster's source rect, in viewport CSS pixels. */
export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class DomCapturePipeline {
  private target: HTMLElement | null = null;
  private dirty = true;
  private fps: number;
  private scale: number;
  private lastCaptureTime = 0;
  private mutationObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cachedResult: HTMLCanvasElement | OffscreenCanvas | ImageBitmap | null = null;
  private isCapturing = false;
  private onError?: (error: unknown, failureCount: number) => void;
  private maxFailures: number;
  private maxBackoffMs: number;
  private consecutiveFailures = 0;
  private nextRetryTime = 0;
  private lastError: unknown = null;
  private lastRect: CaptureRect | null = null;

  constructor(element?: HTMLElement | null, options: DomCapturePipelineOptions = {}) {
    this.fps = Math.max(1, options.fps ?? 30);
    this.scale = options.scale && options.scale > 0 ? options.scale : defaultCaptureScale();
    this.onError = options.onError;
    this.maxFailures = Math.max(1, options.maxFailures ?? 5);
    this.maxBackoffMs = Math.max(0, options.maxBackoffMs ?? 5000);
    if (element) {
      this.attach(element);
    }
  }

  /**
   * Where the most recent successful capture's raster came from, in viewport CSS pixels.
   *
   * The renderer needs this to place the backdrop texture: the raster covers the target element's
   * rect, not the whole canvas, and sampling it as though it were full-canvas stretches an
   * arbitrary sub-region of the page across every panel. `null` before the first success.
   */
  get lastCaptureRect(): CaptureRect | null {
    return this.lastRect;
  }

  /**
   * Whether the attached DOM element has changed since the last capture.
   */
  get isDirty(): boolean {
    return this.dirty;
  }

  /**
   * The currently attached target HTML element.
   */
  get targetElement(): HTMLElement | null {
    return this.target;
  }

  /**
   * Frame interval in milliseconds derived from the target FPS.
   */
  get frameInterval(): number {
    return 1000 / this.fps;
  }

  /**
   * Number of consecutive failed capture attempts.
   */
  get failureCount(): number {
    return this.consecutiveFailures;
  }

  /**
   * The error thrown by the most recent failed capture attempt, if any.
   */
  get lastCaptureError(): unknown {
    return this.lastError;
  }

  /**
   * Whether the pipeline has given up after `maxFailures` consecutive failures.
   */
  get isFailing(): boolean {
    return this.consecutiveFailures >= this.maxFailures;
  }

  /**
   * Set the target frame rate for capture throttling.
   */
  setFps(fps: number): void {
    this.fps = Math.max(1, fps);
  }

  /**
   * Attach the pipeline to an HTML container element and start observing mutations.
   */
  attach(element: HTMLElement): void {
    if (this.target === element) {
      return;
    }
    this.detach();
    this.target = element;
    this.dirty = true;
    this.resetFailures();

    if (typeof MutationObserver !== "undefined") {
      this.mutationObserver = new MutationObserver(() => {
        this.dirty = true;
      });
      this.mutationObserver.observe(element, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.dirty = true;
      });
      this.resizeObserver.observe(element);
    }
  }

  /**
   * Detach from the observed DOM element and disconnect observers.
   */
  detach(): void {
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.target = null;
    this.lastRect = null;
  }

  /**
   * Mark the capture pipeline dirty to force a re-capture on next frame.
   *
   * A genuine DOM change deserves a fresh attempt, so this also clears any accumulated
   * failure backoff.
   */
  invalidate(): void {
    this.dirty = true;
    this.resetFailures();
  }

  /**
   * Reset the failure counter, retry backoff and recorded error.
   */
  private resetFailures(): void {
    this.consecutiveFailures = 0;
    this.nextRetryTime = 0;
    this.lastError = null;
  }

  /**
   * Build the SVG wrapper markup that rasterizes an HTML subtree via `foreignObject`.
   */
  buildSvgMarkup(element: HTMLElement, width: number, height: number, base?: BackdropBase): string {
    const serializer = new XMLSerializer();
    const serialized = ensureXhtmlNamespace(serializer.serializeToString(element));
    // The layers are absolutely positioned against the foreignObject's own box, so they need a
    // positioned, full-size root to resolve against; the subtree then paints over them in document
    // order. `base` is optional so a caller (and the existing tests) can ask for the bare subtree.
    const layers = base ? backdropLayerMarkup(base) : "";
    const body = layers
      ? `<div xmlns="${XHTML_NAMESPACE}" style="position:relative;width:${width}px;height:${height}px;">${layers}${serialized}</div>`
      : serialized;
    return `<svg xmlns="${SVG_NAMESPACE}" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${body}</foreignObject></svg>`;
  }

  /**
   * Rasterize an arbitrary HTML element into an offscreen canvas or image bitmap.
   */
  async captureElement(
    element: HTMLElement,
  ): Promise<HTMLCanvasElement | OffscreenCanvas | ImageBitmap> {
    const rect = element.getBoundingClientRect?.() ?? { x: 0, y: 0, width: 300, height: 150 };
    const cssWidth = rect.width || element.clientWidth || 300;
    const cssHeight = rect.height || element.clientHeight || 150;
    const width = Math.max(1, Math.round(cssWidth * this.scale));
    const height = Math.max(1, Math.round(cssHeight * this.scale));

    // Recorded before the raster is attempted so a caller that reads it after a *successful*
    // capture always sees that capture's own geometry, never the previous frame's.
    this.lastRect = {
      x: rect.x ?? 0,
      y: rect.y ?? 0,
      width: cssWidth,
      height: cssHeight,
    };

    if (typeof XMLSerializer === "undefined") {
      // Non-browser or fallback environment
      const canvas =
        typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(width, height)
          : typeof document !== "undefined"
            ? document.createElement("canvas")
            : null;
      if (canvas) {
        canvas.width = width;
        canvas.height = height;
        return canvas;
      }
      throw new Error("[open-glass] XMLSerializer is not available in this environment.");
    }

    // Resolved from the live DOM, before the async raster: by the time `img.onload` fires the layout
    // may have moved on, and a backdrop from a different frame is worse than none.
    const base = resolveBackdropBase(element);
    // In CSS pixels: the layer geometry above is CSS-pixel measurements from
    // `getBoundingClientRect`, so the SVG's coordinate system has to match. `drawImage` below scales
    // the result up to the device-pixel canvas.
    const svg = this.buildSvgMarkup(element, cssWidth, cssHeight, base);

    return new Promise((resolve, reject) => {
      if (typeof Image === "undefined") {
        // Fallback for non-browser environment
        const canvas =
          typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(width, height)
            : typeof document !== "undefined"
              ? document.createElement("canvas")
              : null;
        if (canvas) {
          canvas.width = width;
          canvas.height = height;
          resolve(canvas);
          return;
        }
        reject(new Error("[open-glass] Image constructor is not available."));
        return;
      }

      const img = new Image();
      let settled = false;

      img.onload = () => {
        try {
          const canvas =
            typeof OffscreenCanvas !== "undefined"
              ? new OffscreenCanvas(width, height)
              : typeof document !== "undefined"
                ? document.createElement("canvas")
                : null;

          if (canvas) {
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d") as
              | CanvasRenderingContext2D
              | OffscreenCanvasRenderingContext2D
              | null;
            if (ctx) {
              // Under the raster, not over it: the foreignObject image is transparent wherever the
              // subtree does not paint, and the shader reads `.rgb` with no alpha to composite
              // against. Without this base the glass refracts whatever RGB happens to sit under a
              // near-zero alpha — for the playground, a near-black the user never actually sees.
              ctx.fillStyle = base.baseColor;
              ctx.fillRect(0, 0, width, height);
              ctx.drawImage(img as any, 0, 0, width, height);
            }
            settled = true;
            resolve(canvas);
            return;
          }

          settled = true;
          resolve(img as any);
        } catch (err) {
          settled = true;
          reject(err);
        }
      };

      img.onerror = (event) => {
        // A real rejection, not a blank canvas.
        //
        // This path used to resolve a freshly constructed OffscreenCanvas that had never been drawn
        // into. It is truthy, so the provider uploaded an all-zero texture and flipped
        // `hasBackgroundSource` true: the composite ran over nothing, every panel dropped its CSS blur
        // and the glass became a flat block, with no failure recorded anywhere. Rejecting instead feeds
        // the failure counter, the exponential backoff, the `onError` callback and the circuit breaker
        // in `capture()` — all of which already exist — and leaves readiness false.
        settled = true;
        reject(
          new Error(
            "[open-glass] Failed to rasterize the DOM subtree to an image. The SVG " +
              "foreignObject raster did not load, so there is no backdrop to refract.",
            { cause: event },
          ),
        );
      };

      // Always a `data:` URL — never `URL.createObjectURL`. Chrome taints a 2D canvas that a
      // `blob:`-URL SVG image has been drawn into, and uploading a tainted canvas then throws
      // `SecurityError: Tainted canvases may not be loaded.` from `texImage2D`. That kills the whole
      // GPU path while the capture itself looks perfectly healthy — `img.onload` fires, `drawImage`
      // succeeds, and only the upload fails. A `data:` URL is same-origin, so the canvas stays clean:
      // `getImageData` works and the raster uploads as a texture. `createImageBitmap(blob)` is not an
      // escape route either; Chrome cannot decode SVG that way (`InvalidStateError`).
      //
      // The cost is size: `encodeURIComponent` inflates the payload for a large subtree. That is a
      // performance consideration, not a reason to go back to a blob.
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

      // Guard for JSDOM or headless test environments where image loading events may not trigger
      if (
        typeof process !== "undefined" &&
        (process.env?.NODE_ENV === "test" || (globalThis as any).VI_TEST)
      ) {
        setTimeout(() => {
          if (!settled) {
            try {
              const testCanvas =
                typeof OffscreenCanvas !== "undefined"
                  ? new OffscreenCanvas(width, height)
                  : typeof document !== "undefined"
                    ? document.createElement("canvas")
                    : null;
              if (testCanvas) {
                testCanvas.width = width;
                testCanvas.height = height;
                settled = true;
                resolve(testCanvas);
              }
            } catch {}
          }
        }, 15);
      }
    });
  }

  /**
   * Capture the attached element if it is dirty and the frame interval has elapsed.
   * Returns the updated canvas/image source, or the previously cached frame if clean, throttled,
   * backing off after a failure, or already given up.
   *
   * A failed attempt never rejects — callers get the last good frame (or `null`) back, so a
   * render loop does not need a try/catch to stay alive.
   */
  async capture(): Promise<HTMLCanvasElement | OffscreenCanvas | ImageBitmap | null> {
    if (!this.target) {
      return null;
    }

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();

    if (this.isFailing) {
      return this.cachedResult;
    }

    if (now < this.nextRetryTime) {
      return this.cachedResult;
    }

    const elapsed = now - this.lastCaptureTime;

    if (!this.dirty && this.cachedResult) {
      return this.cachedResult;
    }

    if (elapsed < this.frameInterval && this.cachedResult) {
      return this.cachedResult;
    }

    if (this.isCapturing) {
      return this.cachedResult;
    }

    this.isCapturing = true;
    try {
      const result = await this.captureElement(this.target);
      this.cachedResult = result;
      this.dirty = false;
      this.lastCaptureTime = now;
      this.resetFailures();
      return result;
    } catch (err) {
      // `dirty` deliberately stays true: a failed attempt captured nothing, so the target is still
      // unrepresented and the next attempt must be allowed to run. Clearing it here meant the very
      // first failure was permanent — `capture()` returns early on `!dirty && cachedResult`, and the
      // provider's own `pipeline.isDirty` gate stopped even calling in — so a transient rasterization
      // failure at mount left the glass with no backdrop for the lifetime of the page.
      //
      // Re-serializing the subtree every frame is prevented by `nextRetryTime` below, and a
      // permanently broken capture by the `isFailing` circuit breaker; neither needs `dirty` false.
      this.lastCaptureTime = now;
      this.consecutiveFailures += 1;
      this.lastError = err;
      this.nextRetryTime =
        now + Math.min(this.frameInterval * 2 ** this.consecutiveFailures, this.maxBackoffMs);
      this.onError?.(err, this.consecutiveFailures);
      return this.cachedResult;
    } finally {
      this.isCapturing = false;
    }
  }

  /**
   * Disconnect observers and release cached canvas resources.
   */
  destroy(): void {
    this.detach();
    this.dirty = false;
    this.cachedResult = null;
    this.lastRect = null;
    this.resetFailures();
  }
}
