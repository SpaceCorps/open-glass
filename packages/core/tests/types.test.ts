import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_OPTICAL_PARAMS } from "../src/ts/index";
import type { OpticalParams } from "../src/ts/types";

describe("packages/core types and defaults", () => {
  it("provides physically sensible default optical params", () => {
    expect(DEFAULT_OPTICAL_PARAMS.ior).toBeCloseTo(1.52); // Crown glass
    expect(DEFAULT_OPTICAL_PARAMS.blurRadius).toBe(16);
    expect(DEFAULT_OPTICAL_PARAMS.dispersion).toBe(0.04);
    expect(DEFAULT_OPTICAL_PARAMS.rimPower).toBe(2.0);
    expect(DEFAULT_OPTICAL_PARAMS.sheenIntensity).toBe(0.75);
    expect(DEFAULT_OPTICAL_PARAMS.roughness).toBe(0.03);
    // Deliberately nowhere near the `saturate(180%)` of the CSS fallback: real glass transmits the
    // backdrop's chroma rather than amplifying it, so the composite stays close to 1.0. Kept in
    // lockstep with `OpticalParams::default()` in `optical/physics.rs`.
    expect(DEFAULT_OPTICAL_PARAMS.saturation).toBeGreaterThan(1.0);
    expect(DEFAULT_OPTICAL_PARAMS.saturation).toBeLessThan(1.25);
    // A cool near-white at low strength, not 12% pure white — that much neutral tint is what made
    // the panel read as grey plastic.
    expect(DEFAULT_OPTICAL_PARAMS.tintColor[3]).toBeLessThanOrEqual(0.06);
  });

  it("allows customizing partial optical parameters", () => {
    const custom: OpticalParams = {
      ior: 1.49, // Acrylic
      blurRadius: 24,
      dispersion: 0.08,
    };

    const merged = { ...DEFAULT_OPTICAL_PARAMS, ...custom };
    expect(merged.ior).toBe(1.49);
    expect(merged.blurRadius).toBe(24);
    expect(merged.dispersion).toBe(0.08);
    expect(merged.sheenIntensity).toBe(DEFAULT_OPTICAL_PARAMS.sheenIntensity);
  });
});
