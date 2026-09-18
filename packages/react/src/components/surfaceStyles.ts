/**
 * Shared surface styling for the glass panels, so the CSS layer and the GPU composite describe one
 * piece of glass instead of two stacked ones.
 *
 * Every panel paints a `position: absolute; inset: 0` sheen layer above the composited pixels. That
 * layer exists for the CSS-fallback path, where a `backdrop-filter` blur alone reads as flat frosted
 * plastic and the gradient is the only thing selling a curved, lit surface. Once
 * `isRenderReady` is true, `glass_composite.frag` is already modelling the bevel — its Fresnel,
 * specular and rim-hairline terms are computed from the real surface normal and confined to the
 * bevel band — and the CSS gradient becomes a second, *wrong* light model laid over a correct one:
 * a panel-wide white wash that lifts the whole surface toward grey and destroys the transparency
 * that distinguishes macOS Tahoe's Liquid Glass from Yosemite-era vibrancy.
 *
 * So the gradients do not switch off, they *attenuate*. A trace of the top-edge highlight survives
 * to catch the panel's own chrome (titlebar, dock icons) which the shader never sees because that
 * chrome is drawn above the canvas, not captured below it.
 */

/**
 * How much of a sheen gradient's opacity survives once the GPU path is compositing.
 *
 * Not zero: the shader only knows about the captured backdrop, so a panel's own children get no
 * lighting from it at all and a completely flat overlay makes the titlebar look pasted on. Not
 * anywhere near one either — at full strength this single layer was the largest contributor to the
 * grey-plastic look, outweighing every parameter in the optical engine.
 */
export const GPU_SHEEN_SCALE = 0.22;

/** Scales one gradient stop's alpha for whichever path is in charge. */
export function sheenAlpha(isRenderReady: boolean, fallbackAlpha: number): number {
  const alpha = isRenderReady ? fallbackAlpha * GPU_SHEEN_SCALE : fallbackAlpha;
  // Three decimals: enough to keep the scaled stops distinct, short enough that the serialized
  // gradient strings the component tests match against stay readable.
  return Math.round(alpha * 1000) / 1000;
}

/** `rgba(255, 255, 255, a)` with the alpha already scaled by {@link sheenAlpha}. */
export function sheenWhite(isRenderReady: boolean, fallbackAlpha: number): string {
  return `rgba(255, 255, 255, ${sheenAlpha(isRenderReady, fallbackAlpha)})`;
}

/**
 * The hairline border around a panel.
 *
 * The composite draws its own rim highlight on exactly this outline, so leaving the CSS border at
 * full strength double-draws it into a chalky 2px band. Reduced rather than removed: the CSS border
 * is geometrically exact and antialiased by the browser, which keeps the corner arcs clean at any
 * size, while the shader's rim supplies the lit/shaded asymmetry.
 */
export function glassBorder(isRenderReady: boolean, fallbackAlpha: number, width = 1): string {
  const alpha = isRenderReady ? fallbackAlpha * 0.55 : fallbackAlpha;
  return `${width}px solid rgba(255, 255, 255, ${Math.round(alpha * 1000) / 1000})`;
}
