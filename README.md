# open-glass

Apple Glass UI for the web. A React component library that renders frosted glass, backed by a Rust/WebAssembly optical core that refracts the live DOM on the GPU with dual-Kawase blur, Snell's-law refraction and chromatic dispersion — and falls back to CSS `backdrop-filter` wherever that pipeline cannot come up.

## Project Status

Pre-alpha. This section is the source of truth for what is real — the rest of this README describes the architecture being built toward.

### Working today

- **React component library** — `<GlassProvider>`, `<GlassCanvas>`, `<GlassCard>`, `<GlassWindow>`, `<GlassDock>`, `<GlassButton>`, `<GlassNavbar>`, rendering frosted glass via CSS `backdrop-filter`, with pointer event passthrough.
- **DOM-to-quad synchronization** — components measure their own layout and publish quad descriptors (position, size, corner radius, optical parameters) into the glass context, ready for a GPU consumer. Quads are measured in the canvas's own coordinate space, against the container the canvas fills (`containerRef`), not against whatever positioned ancestor a caller happens to introduce. The provider re-measures every registered element at the top of its `requestAnimationFrame` loop, so a dragged or scrolled panel's quad stays correct with no React render involved.
- **Explicit three-layer compositing model** — `packages/react/src/layers.ts` names the stacking order once: refracted content below (`GLASS_Z_UNDERLYING`), the glass canvas above it (`GLASS_Z_CANVAS`), and each panel's own borders, text and children above that (`GLASS_Z_SURFACE`). The container sets `isolation: isolate` so an ancestor's stacking context cannot reorder it, and `.open-glass-content` declares no `zIndex` — one there would trap the canvas below every descendant. Glass panels nested inside other glass panels are a documented limitation, not a supported case.
- **DOM background capture** — background content is serialized into an SVG `<foreignObject>` and rasterized to an offscreen canvas, over a reconstruction of what the compositor paints _behind_ it. `foreignObject` rasterizes only the serialized subtree, so every pixel the subtree does not cover comes back transparent — and the shader samples the backdrop's `.rgb` with no alpha to composite against, which made the glass faithfully refract an opaque near-black nobody could see. `resolveBackdropBase()` walks the ancestor chain collecting each ancestor that actually paints, with its geometry relative to the capture, and `backdropLayerMarkup()` replays that stack as absolutely positioned divs under the subtree. Those divs carry `background-color` and `background-image` as separate longhands, never the `background` shorthand: a computed `background-image` can be a list, and `background: <color> a, b` binds the colour to the _last_ layer, silently reordering which gradient is on top. `ensureXhtmlNamespace()` (`packages/core/src/ts/capture.ts:173`, applied at `capture.ts:370`) gives the serialized root the `xmlns="http://www.w3.org/1999/xhtml"` it needs to paint inside an SVG document, idempotently, so engines that already emit the attribute do not end up with a duplicate. The pipeline throttles to a frame interval, backs off exponentially on failure and trips a `maxFailures` circuit breaker instead of re-serializing the DOM forever, reporting each failure through `onError`. The raster feeds the Rust renderer as its backdrop texture.
- **Optical physics in Rust** — Snell's law refraction, Schlick's Fresnel approximation, chromatic dispersion and dual-Kawase sample offsets, unit-tested under `cargo test` and compiled to WebAssembly by `scripts/build-wasm.sh`.
- **WebGL2 render pipeline in Rust** — `WebGl2Renderer` takes the `HtmlCanvasElement` and acquires the `webgl2` context itself through `web-sys`, compiles `kawase_blur.frag` and `glass_composite.frag` against a fullscreen-triangle vertex stage, and issues draw calls for a dual-Kawase ping-pong blur (traversed to a depth derived from `blur_radius`, up to 5 levels) followed by a per-quad rounded-rect composite with `OpticalParams` uniforms and alpha blending. The composite applies a luma-preserving saturation term after the tint mix (`u_saturation`, default 1.12 — see "Calibrated against real macOS glass" below), and the blur is calibrated so `blur_radius` R composites like CSS `blur(2R px)` (`packages/core/src/optical/physics.rs`'s `CSS_BLUR_PIXELS_PER_RADIUS` / `KAWASE_STEP_SCALE`), so the playground's 16px default reads like the `blur(32px)` literal it stands in for. Backdrop uploads from an `HTMLCanvasElement` or `OffscreenCanvas` are ingested by Rust. `createGlassEngine()` awaits `initWasmEngine()`, so the pipeline compiles its GLSL and draws in the browser.
- **The GPU path draws real refracted pixels.** `packages/core/tests/webgl2_browser.rs` runs under `wasm-pack test --headless --chrome` (`pnpm --filter @open-glass/core test:browser`) and reads the framebuffer back: it uploads a four-quadrant backdrop, renders a panel over it, and asserts the panel interior is non-uniform and that each sample tracks the DOM quadrant beneath it — which also pins the Y orientation of the whole upload/sample/composite chain. A negative control proves the driver would reject a GLSL typo, and a second test asserts a renderer with no backdrop draws nothing at all. In the playground under headless Chrome, hiding the glass canvas while leaving the DOM untouched changes the pixels inside every panel and nothing outside one: the mean absolute luma gradient inside a panel measures ~1.5 with the canvas compositing against ~9.8 without it, i.e. fine detail removed while large-scale structure is kept, which is what a blur does.
- **CSS → GPU handover** — every panel component (`GlassCard`, `GlassWindow`, `GlassDock`, `GlassNavbar`, `GlassButton`) drops its CSS `backdrop-filter` and dials its background tint down only when the renderer reports `isRenderReady()`. That requires a live wasm renderer _and_ a backdrop the renderer confirms it holds (`WasmGlassEngine.has_real_background()`), so a headless context, a blocked wasm fetch, a rejected upload or a capture that never rasterized all keep consumers on CSS glass. `WebGl2Renderer::render` correspondingly skips the composite until an upload has succeeded — compositing over the empty placeholder texture would paint a flat opaque rectangle over the DOM, which is worse than the fallback it replaces.
- **Engine facade & backend probing** — `createGlassEngine()` probes for WebGPU, negotiates a backend, awaits `initWasmEngine()` and acquires a WebGL2 context. A failed wasm load never rethrows: the facade still resolves, `isRenderReady()` stays `false`, and consumers degrade to the CSS fallback — after saying why on the console, prefixed `[open-glass]`, once per failure class rather than once per frame.
- **Calibrated against real macOS glass.** The defaults are measured against a screen capture of macOS 26 "Tahoe" Liquid Glass rather than against the CSS fallback. A wallpaper reading `rgb(83, 140, 196)` reads `rgb(67, 122, 173)` through the system's own glass: the hue is preserved and the chroma is very slightly _reduced_. So `saturation` is 1.12, not the 1.8 of `saturate(180%)`; `tintColor` is a cool near-white at 0.05 alpha, not white at 0.12, which was enough to visibly grey out a saturated backdrop; `lightAngle` is straight up, which is where macOS lights its glass from. The rendered layer is also sized in device pixels (`MAX_PIXEL_RATIO`, capped at 2) — the bevel and the rim hairline are only a few pixels wide, and rendering them at CSS resolution on a retina display blurred them into a soft grey band.
- **The bevel is the slab's thickness, not the panel's corner radius.** `glass_composite.frag` derives the lit band from `clamp(u_corner_radius * 0.45, 4, 14)` and weights the specular term by the same `edge` ramp. Deriving it from the corner radius alone conflated a property of the glass with a property of the outline, and put the specular peak roughly 14px _inside_ the border as a second bright ring detached from the edge it belonged to.
- **The CSS surface treatments step aside for the shader.** `packages/react/src/components/surfaceStyles.ts` scales each component's white sheen overlay and border alpha down once `isRenderReady` is true (`GPU_SHEEN_SCALE`), rather than leaving the CSS to re-add in paint the panel-wide sheen the shader deliberately stopped drawing.
- **Playground app** — `apps/playground`, a Vite+ single-page app with a control for every optical parameter — including Frosting Saturation — and live-updating numeric readouts, a macOS-style desktop scene and a visionOS-style spatial scene.

### Not implemented yet

- **The WebGPU backend.** `WebGpuRenderer::new` in `packages/core/src/renderer/webgpu.rs` deliberately fails at construction (`Err("WebGPU backend not yet implemented")`) so that `RendererBackend::Auto` falls back to the WebGL2 renderer; its `GlassRenderer` impl is therefore never reached. Because of that, `negotiateBackend()` reports `"webgl2"` even on a browser whose `navigator.gpu.requestAdapter()` resolves: reporting `"webgpu"` would label a live WebGL2 renderer as something it is not.
- **The WGSL shaders are not wired up.** `packages/core/src/shaders/` holds `glass_composite.wgsl`, `kawase_down.wgsl` and `kawase_up.wgsl` for that backend; no code reads them yet. (The GLSL siblings `kawase_blur.frag` and `glass_composite.frag` _are_ compiled, by the WebGL2 renderer via `include_str!`.)
- **Per-quad `blurRadius` is not honoured.** `glass_composite.frag` samples a single `u_blurred_texture`, so `WebGl2Renderer::render` blurs the backdrop once at `average_blur_radius(&self.quads)` and every quad composites against that shared result. Two panels with different `blurRadius` values render identically.
- **The backdrop texture is always allocated.** `background_texture` is a plain `WebGlTexture` rather than an `Option`, seeded with a single transparent pixel. `render()` no longer composites over that placeholder — it checks `has_real_background` and clears the canvas instead — but the allocation and the seed upload still happen unconditionally at construction, and the emptiness is tracked by a separate `bool` rather than expressed in the type.
- **`OpticalParams` do not affect the CSS fallback.** Every component publishes its optical parameters into the glass context, and the playground's `ControlsPanel` lets you edit them and shows the numeric values updating live, but each component's CSS `backdrop-filter` is a hardcoded literal: `blur(20px)` for `GlassCard`, `blur(24px) saturate(180%)` for `GlassNavbar`, `blur(28px) saturate(190%)` for `GlassDock`, `blur(32px) saturate(180%)` for `GlassWindow`, `blur(16px)` for `GlassButton`. Each now switches between its literal and `none` on renderer readiness, which is a choice between two constants, not a parameter being read. The parameters do reach the GPU composite for every quad, so a slider changes the rendered glass once the renderer is ready — and changes nothing at all while the CSS fallback is in charge.
- **The GPU composite is still less chromatic than the CSS fallback it replaces, though the gap has closed considerably.** Measured over the same 400x130 region of the "System Monitor" window body used by [Plan 00612](plan://00612)'s evidence harness, before and after adding the saturation term and recalibrating the blur ([Plan 00625](plan://00625)): per-channel σ went from 27.3 / 26.7 / 25.1 to 33.86 / 33.26 / 30.80, against the CSS capture's own 34.25 / 31.69 / 24.27 — matching or exceeding it on two of three channels and within 1.1% on the third. Mean per-pixel channel spread (`max(rgb) - min(rgb)`, averaged over the region) went from 11.0 to 19.02, against the CSS capture's 40.08 — closer, but still a real gap on this metric, which the σ improvement alone does not close. Edge energy also rose, from 2.73 to 6.19 against the CSS capture's 2.09: the dual-Kawase pyramid's bilinear up-magnification reintroduces high-frequency detail a true Gaussian blur would not, so the panel now reads sharper than a CSS blur at the same nominal radius even though its chroma and mid-scale structure are closer to matching. See the Roadmap for what's left.

So: the physics is real and tested, the component API is real and usable, and the pipe between them is connected end to end — the renderer composites the captured DOM behind every registered panel, with the CSS fallback still carrying anything the GPU path cannot.

## Roadmap

1. **Per-quad blur** — one blur chain per distinct `blurRadius` (or a mip-level uniform), so the shared `average_blur_radius` backdrop goes away.
2. **Background texture ingestion in Rust** — the remaining `BackgroundTextureSource` variants (`ImageBitmap`, `ImageData`, `HTMLImageElement`, `HTMLVideoElement`) still upload from TypeScript.
3. **WebGPU backend** — the WGSL passes; until they exist, WebGPU negotiation reports and uses WebGL2.
4. **Performance & polish** — frame budgets, resize handling, reduced-motion and reduced-transparency support.
5. **Releasing the backdrop** — switching DOM capture off leaves the engine holding its last successful upload, so the glass keeps refracting a frozen frame instead of returning to the CSS fallback. There is no way to tell the engine its backdrop is gone.
6. **Chroma parity with the CSS fallback is no longer the target.** The remaining gap between the GPU composite's mean channel spread and the CSS capture's was closed from the other end: matching `saturate(180%)` means matching a stylization, and real macOS glass does not amplify chroma at all. The measurement that matters now is the reference capture in `OpticalParams::default()`. What is still open is the _backdrop's_ fidelity rather than the composite's — the reconstructed base replays ancestor gradients, but not an ancestor's `background-size`, `background-position`, `border-radius`, `opacity` or `filter`.

## Monorepo Architecture

```text
open-glass/
├── packages/
│   ├── core/         # Rust optical physics engine, WebGPU/WebGL2 shader sources, wasm + TS facade
│   └── react/        # Declarative React components & glass context bridge
└── apps/
    └── playground/   # Vite+ interactive showcase with a control per optical parameter
```

`packages/core` compiles the Rust optical crate to WebAssembly with `wasm-pack` and exposes it behind a
TypeScript facade (`createGlassEngine`, `initWasmEngine`, `calculateFresnel`). `packages/react` layers
declarative components on top, publishing each element's geometry as a glass quad. `apps/playground`
exercises the whole surface. It is **not** Storybook — it is a hand-written Vite+ single-page app.

## Form Controls

`packages/react` ships five glass form controls alongside the panel surfaces, so a login form, a
settings pane or a preferences dialog can be built out of the library rather than around it:

| Component       | Underlying element        | Notes                                                                                                                                    |
| --------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GlassInput`    | `<input>`                 | Optional `label`, `error` (rendered `role="alert"`) and `invalid`; `aria-describedby` merges with the caller's rather than replacing it. |
| `GlassToggle`   | `<button role="switch">`  | `checked` / `onCheckedChange`; both Space and Enter toggle.                                                                              |
| `GlassSlider`   | `<input type="range">`    | Arrows step by `step`, `Home`/`End` clamp, `PageUp`/`PageDown` move by `10 × step`.                                                      |
| `GlassCheckbox` | `<input type="checkbox">` | `indeterminate` is set as a DOM property and reported as `aria-checked="mixed"`.                                                         |
| `GlassSelect`   | `<select>`                | Styled native element; its dropdown list is UA-rendered and is not glass.                                                                |

Each one registers a glass quad through `useGlassElement` and switches its CSS `backdrop-filter`
literal to `none` on `isRenderReady`, exactly like the panel components.

**Native elements, deliberately.** Select, slider and checkbox wrap real form elements instead of
hand-rolled widgets. A custom listbox needs full ARIA combobox semantics, focus trapping and
type-ahead, and a half-implemented one is worse for assistive-technology users than a styled native
element — which also brings the platform popup on mobile for free. The slider and checkbox do add
explicit key handlers with `preventDefault()`, so a keypress produces exactly one step or toggle
rather than two, and so the keyboard contract is assertable rather than assumed.

**The focus ring is a box-shadow, never an `outline`.** `useFocusRing` resolves focus-visible in
JavaScript — inline styles cannot express a pseudo-class and this package has no stylesheet — by
tracking pointer modality: a `pointerdown` immediately before focus means the focus came from a
mouse and no ring is drawn. `focusRing()` in `packages/react/src/components/glassFieldStyles.ts`
then returns a `border` plus two stacked box-shadows, a dark contrast ring under a bright halo, so
the indicator holds up against both the light CSS-blur fallback and the GPU composite. An `outline`
would not: once the renderer is ready the control sets `backdrop-filter: none`, leaving the outline
drawn over GPU-composited pixels with no guaranteed contrast. The unfocused state keeps the same
border width, so gaining focus never reflows layout.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v22+)
- [pnpm](https://pnpm.io/) (v11+)
- [Rust](https://www.rust-lang.org/) (1.80+) with the `wasm32-unknown-unknown` target
- [wasm-pack](https://rustwasm.github.io/wasm-pack/)
- [Vite+](https://viteplus.dev/) (`vp`)

### Installation & Development

```bash
# Install dependencies
pnpm install

# Build the wasm core and workspace packages
pnpm run build

# Run the interactive playground
pnpm run dev

# Run all test suites
pnpm test
cargo test --workspace

# Lint and format checks
vp check
cargo clippy --workspace -- -D warnings
```

## Contributing

The Roadmap above is the priority order. If you are adding to the README, keep the Project Status
section honest: describe what the code does now, and put anything unbuilt under Roadmap.

## License

Dual-licensed under either of

- Apache License, Version 2.0 ([./LICENSE-APACHE](./LICENSE-APACHE))
- MIT License ([./LICENSE-MIT](./LICENSE-MIT))

at your option.
