#version 300 es
precision highp float;

// Liquid Glass composite.
//
// The model is a thin slab of glass with a bevelled rim, not a sheet of frosted plastic. That
// distinction drives every choice below, and it is what separates macOS Tahoe's glass from the
// Yosemite-era vibrancy this shader used to approximate:
//
//   * the interior is a *window*. It transmits the backdrop at close to full strength with a
//     moderate blur, so shapes behind the panel stay legible;
//   * the rim is a *lens*. Refraction, dispersion, sharpening and every light term are confined to
//     a band roughly the corner radius wide, where the bevel's surface actually curves;
//   * light is applied by screen-blending and multiplication, never by adding a constant. A
//     panel-wide additive sheen clips a bright backdrop to white and drags a dark one to grey,
//     which is precisely the flat plastic slab this replaces.
//
// Calibrated against a screen capture of real Tahoe glass over a blue wallpaper: the wallpaper
// reads rgb(83, 140, 196) and the pixels just inside the glass edge read rgb(67, 122, 173) — a
// slight, hue-preserving dim (per-channel 0.81 / 0.87 / 0.88), with no wash toward grey. Any change
// here that pushes the composite toward neutral is moving away from the reference.

in vec2 v_uv;
out vec4 fragColor;

/// The backdrop after the dual-Kawase chain. What the flat interior of the panel transmits.
uniform sampler2D u_blurred_texture;
/// The unblurred backdrop. Mixed in over the bevel only: a lens compresses a thin slice of the
/// scene rather than smearing it, and sampling the blurred chain there gives a soft grey halo
/// instead of the crisp bent edge that reads as glass.
uniform sampler2D u_sharp_texture;
/// Where the captured backdrop actually sits on the canvas, as `x, y, width, height` in canvas UV
/// (bottom-up, matching `u_glass_bounds`).
///
/// The capture rasterizes one DOM element, so its texture covers that element's rect rather than
/// the whole canvas. Sampling it with raw canvas UVs therefore stretched an arbitrary sub-region of
/// the page across every panel: the glass refracted the wrong content, and did so at the wrong
/// scale. `to_backdrop` maps canvas UV into that rect so a panel shows what is genuinely beneath it.
uniform vec4 u_backdrop_rect;
uniform vec2 u_resolution;
uniform vec4 u_glass_bounds; // x, y, width, height (normalized UV)
uniform float u_corner_radius;
uniform float u_ior;
uniform float u_dispersion;
uniform float u_rim_power;
uniform float u_sheen_intensity;
uniform float u_light_angle;
uniform float u_roughness;
uniform float u_saturation;
uniform vec4 u_tint_color;

const float HALF_PI = 1.5707963267948966;

float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - r;
}

/// Canvas UV to backdrop-texture UV.
vec2 to_backdrop(vec2 uv) {
    return (uv - u_backdrop_rect.xy) / max(u_backdrop_rect.zw, vec2(1e-4));
}

/// One RGB sample with the three channels displaced by slightly different amounts.
vec3 sample_dispersed(sampler2D tex, vec2 uv_r, vec2 uv_g, vec2 uv_b) {
    return vec3(
        texture(tex, uv_r).r,
        texture(tex, uv_g).g,
        texture(tex, uv_b).b
    );
}

void main() {
    vec2 pixel_pos = v_uv * u_resolution;
    vec2 glass_center = (u_glass_bounds.xy + u_glass_bounds.zw * 0.5) * u_resolution;
    vec2 glass_half_size = (u_glass_bounds.zw * 0.5) * u_resolution;
    vec2 p = pixel_pos - glass_center;

    float dist = sdRoundedBox(p, glass_half_size, u_corner_radius);
    float alpha = 1.0 - smoothstep(-1.0, 1.0, dist);
    if (alpha <= 0.0) {
        discard;
    }

    float eps = 1.0;
    float dx = sdRoundedBox(p + vec2(eps, 0.0), glass_half_size, u_corner_radius) -
               sdRoundedBox(p - vec2(eps, 0.0), glass_half_size, u_corner_radius);
    float dy = sdRoundedBox(p + vec2(0.0, eps), glass_half_size, u_corner_radius) -
               sdRoundedBox(p - vec2(0.0, eps), glass_half_size, u_corner_radius);
    // Guarded rather than a bare `normalize`: the SDF gradient vanishes at the exact centre of the
    // box, and `normalize(vec2(0.0))` is a NaN that survives every later multiply — including the
    // `* 0.0` that is supposed to cancel it — and lands in the framebuffer as a black pixel.
    vec2 gradient = vec2(dx, dy);
    float gradient_length = length(gradient);
    vec2 normal_2d = gradient_length > 1e-5 ? gradient / gradient_length : vec2(0.0, 1.0);

    // Depth into the panel, in pixels, measured against the bevel band. `t` is 0 exactly on the
    // border and reaches 1 once the surface has flattened out; `edge` is its complement. Every
    // optical term below is gated on one of the two, which is what keeps the interior a clean
    // window instead of a tinted sheet.
    float depth = -dist;
    // The bevel's width is the slab's *thickness* seen from above — a property of the glass, not of
    // the panel's outline. Deriving it from `u_corner_radius` alone (as `max(radius, 12)`) conflated
    // the two: a 16px-radius panel got a 16px-deep bevel, and the specular highlight, which peaks
    // where the curving normal bisects the view and light directions, landed as a bright ring
    // ~14px *inside* the border instead of sitting on it. Real glass concentrates that highlight
    // into the last few pixels.
    //
    // The radius still caps it, so a small control with a tight corner never gets a bevel wider than
    // its own rounding, and the floor keeps a square-cornered panel from losing its edge entirely.
    // Values are device pixels, matching `u_resolution` and the DPR-scaled `u_corner_radius`.
    float band = clamp(u_corner_radius * 0.45, 4.0, 14.0);
    float t = clamp(depth / band, 0.0, 1.0);
    float edge = 1.0 - t;

    // Bevel cross-section as a quarter circle: near-vertical at the border, flat in the interior.
    // The surface normal follows directly from it, so the refraction below ramps hard into the last
    // few pixels the way a real rounded edge does, rather than displacing the whole panel evenly.
    float normal_z = sin(t * HALF_PI);
    float normal_xy = cos(t * HALF_PI);
    vec3 normal = normalize(vec3(normal_2d * normal_xy, max(normal_z, 0.02)));

    // Snell's law through the bevel. Entering the denser medium bends the ray toward the normal,
    // so `refracted.xy` points *inward*: the rim samples content from under the panel and throws it
    // outward, which is the magnified, compressed edge that reads unmistakably as glass.
    float eta = 1.0 / max(u_ior, 1.0);
    vec3 refracted = refract(vec3(0.0, 0.0, -1.0), normal, eta);
    // Total internal reflection returns a zero vector; the guard turns that into no displacement
    // rather than a division blow-up.
    float slab_thickness = band * 0.5;
    vec2 displacement_px = refracted.xy / max(-refracted.z, 0.1) * slab_thickness;
    // Into backdrop UV, not canvas UV: the backdrop occupies only `u_backdrop_rect` of the canvas,
    // so a displacement expressed against the full canvas would be scaled down by that same factor
    // and the rim would bend the image by less than the geometry says.
    vec2 displacement = displacement_px
        / max(u_resolution * u_backdrop_rect.zw, vec2(1.0));

    // Grain rides the bevel only. Real Liquid Glass shows no frosting texture across its face, and
    // a full-panel hash is a visible dither pattern at any roughness high enough to matter.
    float grain_hash = fract(sin(dot(v_uv, vec2(12.9898, 78.233))) * 43758.5453);
    vec2 grain = vec2(grain_hash - 0.5) * u_roughness * edge * 0.004;

    vec2 base_uv = to_backdrop(v_uv);

    // Dispersion splits the *refraction*, so like the refraction it is a rim effect and vanishes
    // across the interior instead of fringing the whole panel.
    float disp_strength = u_dispersion * 0.35;
    vec2 uv_r = base_uv + displacement * (1.0 + disp_strength) + grain;
    vec2 uv_g = base_uv + displacement + grain;
    vec2 uv_b = base_uv + displacement * (1.0 - disp_strength) + grain;

    vec3 blurred = sample_dispersed(u_blurred_texture, uv_r, uv_g, uv_b);
    vec3 sharp = sample_dispersed(u_sharp_texture, uv_r, uv_g, uv_b);
    // Squared so the sharpening stays in the outer part of the bevel and does not creep into the
    // interior as a visible ring.
    vec3 backdrop = mix(blurred, sharp, edge * edge * 0.75);

    // Chroma first, tint second, and both as scales rather than additions.
    //
    // The old order tinted toward white and then asked the saturation to claw the chroma back out
    // of an already-whitened colour, which is a large part of why the panel read grey. Scaling the
    // clean backdrop's chroma and only then biasing it by a small tint keeps the hue the reference
    // capture says real glass keeps.
    float luma = dot(backdrop, vec3(0.2126, 0.7152, 0.0722));
    // The clamp matters: `mix` with a factor above 1.0 extrapolates and can drive a channel outside
    // [0, 1] before anything downstream sees it.
    vec3 saturated = clamp(mix(vec3(luma), backdrop, u_saturation), 0.0, 1.0);
    vec3 color = mix(saturated, u_tint_color.rgb, u_tint_color.a);

    // Fresnel. `normal_z` is 1 across the flat interior, so this term is zero there by construction
    // and only the grazing angles of the bevel reflect anything.
    float fresnel = pow(1.0 - normal_z, max(u_rim_power, 0.1));

    vec3 view_dir = vec3(0.0, 0.0, 1.0);
    vec3 light_dir = normalize(vec3(cos(u_light_angle), sin(u_light_angle), 0.55));
    vec3 half_dir = normalize(view_dir + light_dir);
    // A tight exponent: one travelling highlight where the bevel happens to face the light, not the
    // broad constant the previous 32-power term produced over the whole rim. Weighted by `edge` on
    // top of that, because the highlight's peak sits partway down the bevel by construction and
    // without the weight it reads as a bright band floating inside the panel, detached from the
    // border it belongs to.
    float specular = pow(max(dot(normal, half_dir), 0.0), 48.0) * edge;

    // The polished hairline along the border itself — the single most recognisable cue, and the one
    // that survives at small sizes. Bright where the edge faces the light, faintly dark opposite it.
    float rim_line = smoothstep(2.5, 0.0, depth) * smoothstep(-1.0, 0.5, depth);
    float facing = dot(normal_2d, light_dir.xy);
    float lit_edge = rim_line * max(facing, 0.0);
    float shaded_edge = rim_line * max(-facing, 0.0);

    // Screen, not add. An additive sheen over a light backdrop clips straight to white and the
    // panel flattens into a pale slab; screening leaves a bright backdrop bright and still lifts a
    // dark one, which is how a highlight behaves on real glass.
    float sheen = clamp(
        fresnel * u_sheen_intensity * 0.35 + specular * 0.3 + lit_edge * 0.5,
        0.0,
        1.0
    );
    color = 1.0 - (1.0 - color) * (1.0 - sheen);

    // The underside of the bevel turns away from the light. Without this the panel reads as a decal
    // printed on the backdrop rather than an object sitting above it.
    color *= 1.0 - shaded_edge * 0.18;

    fragColor = vec4(clamp(color, 0.0, 1.0), alpha);
}
