use core::f32::consts::PI;

pub const HORIZON_RIBBONS: usize = 12;
pub const HORIZON_RIBBON_POINTS: usize = 80;
pub const HORIZON_RIBBON_STRIDE: usize = 3; // [x, y, intensity]

pub const HORIZON_PARTICLES: usize = 420;
pub const HORIZON_PARTICLE_STRIDE: usize = 7; // [x, y, prev_x, prev_y, size, alpha, tone]

// 3D Radial Perspective Warp Light-Beams for the pure-black architectural Hero
pub const WARP_BEAMS: usize = 160;
pub const WARP_BEAM_STRIDE: usize = 7; // [x0, y0, x1, y1, width, alpha, tone]

// Flat linear-memory render buffers read directly by JS Float32Array (zero per-frame GC)
static mut RIBBON_OUT: [f32; HORIZON_RIBBONS * HORIZON_RIBBON_POINTS * HORIZON_RIBBON_STRIDE] =
    [0.0; HORIZON_RIBBONS * HORIZON_RIBBON_POINTS * HORIZON_RIBBON_STRIDE];
static mut PARTICLE_OUT: [f32; HORIZON_PARTICLES * HORIZON_PARTICLE_STRIDE] =
    [0.0; HORIZON_PARTICLES * HORIZON_PARTICLE_STRIDE];
static mut WARP_OUT: [f32; WARP_BEAMS * WARP_BEAM_STRIDE] = [0.0; WARP_BEAMS * WARP_BEAM_STRIDE];

// Per-particle internal state: [u_param, speed, ribbon_or_y, phase, layer, tone]
static mut PARTICLE_STATE: [f32; HORIZON_PARTICLES * 6] = [0.0; HORIZON_PARTICLES * 6];
// Per-beam internal state: [angle, radial_offset, z, speed, length, thickness, tone]
static mut WARP_STATE: [f32; WARP_BEAMS * 7] = [0.0; WARP_BEAMS * 7];

// Critically-damped pointer, scroll, and pulse state
static mut SMOOTH_PX: f32 = 0.0;
static mut SMOOTH_PY: f32 = 0.0;
static mut SMOOTH_VX: f32 = 0.0;
static mut SMOOTH_VY: f32 = 0.0;
static mut SMOOTH_SCROLL: f32 = 0.0;
static mut PULSE_AGE: f32 = 9.0;
static mut INITIALIZED: u32 = 0;
static mut WARP_INITIALIZED: u32 = 0;
static mut WARP_PX: f32 = 0.0;
static mut WARP_PY: f32 = 0.0;
static mut WARP_PULSE_AGE: f32 = 9.0;

#[inline(always)]
fn clamp_f32(v: f32, lo: f32, hi: f32) -> f32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline(always)]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline(always)]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = clamp_f32((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline(always)]
fn next_rand(state: &mut u32) -> f32 {
    *state = state.wrapping_add(0x6D2B_79F5);
    let mut t = *state;
    t = (t ^ (t >> 15)).wrapping_mul(t | 1);
    t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
    ((t ^ (t >> 14)) as f32) / 4_294_967_296.0
}

/// Evaluates a single ribbon vertex across 4 distinct scroll-choreographed geometries in Rust:
/// - Stage 0 (scroll 0.00 -> 0.25): Planetary Orbital Horizon Arcs (Hero)
/// - Stage 1 (scroll 0.25 -> 0.54): Converging Cross-Chain Routing Braid (Any-Token Pay & DEX Routing)
/// - Stage 2 (scroll 0.54 -> 0.80): 3D-Projected Harmonic Market Depth Terrain (24/7 Agent)
/// - Stage 3 (scroll 0.80 -> 1.00): Concentric Orbital Vault Gyroscope Rings (Face ID Security & CTA)
///
/// `frac` is in [0.0 .. 1.0] along the ribbon. Returns `(x, y, intensity)` in NDC-like [-1.15 .. 1.15].
#[inline(always)]
fn evaluate_morph_point(
    ribbon_idx: usize,
    frac: f32,
    time: f32,
    px: f32,
    py: f32,
    scroll: f32,
    pulse_age: f32,
    mode: u32,
) -> (f32, f32, f32) {
    let rf = ribbon_idx as f32;
    let r_norm = rf / ((HORIZON_RIBBONS - 1) as f32);
    let r_signed = r_norm * 2.0 - 1.0; // -1.0 .. +1.0

    let base_x = -1.12 + frac * 2.24;
    let speed = match mode {
        1 => 0.78, // 24/7 Agent
        2 => 0.62, // Low-Fee DEX
        _ => 0.48, // Any-Token Bridge
    };

    // --- STAGE 0: Liquid-Silk Horizon Aurora ---
    let s0_x = base_x;
    let s0_crest = -0.02 + rf * 0.044;
    let s0_curv = 0.28 + rf * 0.028;
    let liquid_drip =
        (base_x * (2.6 + rf * 0.14) - time * (speed * 1.18) + rf * 0.52).sin()
            * (0.028 + r_norm * 0.016)
        + (base_x * (4.8 - rf * 0.12) + time * (speed * 0.78) - rf * 0.85).cos()
            * (0.012 + (1.0 - r_norm) * 0.008)
        + (base_x * 1.4 - time * 0.55 + rf * 0.31).sin() * 0.018;
    let s0_y = s0_crest + base_x * base_x * s0_curv + liquid_drip;
    let s0_edge = 1.0 - smoothstep(0.74, 1.12, base_x.abs());
    let s0_int = ((-base_x * base_x * 1.35).exp() * (0.86 - r_norm * 0.28)) * s0_edge;

    // --- STAGE 1: 3D Liquid Double-Helix Cross-Rail Stream ---
    let s1_x = base_x;
    let helix_env = 0.22 + 0.78 * (1.0 - (-base_x * base_x * 2.8).exp());
    let twist_theta = base_x * 2.95 - time * (speed * 1.65) + r_norm * PI * 2.0;
    let helix_radius = (0.16 + 0.22 * helix_env) * (0.65 + 0.35 * (base_x * 1.7 + time * 0.6).cos());
    let s1_y = -0.02 + twist_theta.sin() * helix_radius + r_signed * 0.08 * helix_env;
    let depth_sheen = 0.45 + 0.55 * (twist_theta.cos() * 0.5 + 0.5);
    let nexus_glow = (-base_x * base_x * 3.8).exp() * 0.72;
    let s1_int = clamp_f32((0.28 + depth_sheen * 0.52 + nexus_glow * 0.45) * s0_edge, 0.0, 1.0);

    // --- STAGE 2: 3D-Projected Harmonic Liquid Market Wavefront ---
    let perspective = 0.74 + r_norm * 0.46;
    let s2_x = base_x * perspective;
    let ridge_a = (base_x * 3.6 - time * 1.42 + rf * 0.44).sin();
    let ridge_b = (base_x * 6.8 + time * 0.96 - rf * 0.92).cos();
    let market_spike = (-((base_x - (time * 0.28).sin() * 0.48) * 3.8).powi(2)).exp()
        * (0.16 + (1.0 - r_norm) * 0.11);
    let s2_y = -0.36 + r_norm * 0.84 + ridge_a * (0.075 * (1.0 - r_norm * 0.25))
        + ridge_b * 0.032
        - market_spike;
    let scan_x = ((time * 0.48) % 2.4) - 1.2;
    let scanner_band = (-((base_x - scan_x) * 5.8).powi(2)).exp() * 0.82;
    let s2_int = clamp_f32((0.28 + scanner_band + market_spike * 2.4) * s0_edge, 0.0, 1.0);

    // --- STAGE 3: 3D Rotating Liquid-Light Torus Gyroscope ---
    let theta = frac * PI * 2.0 + time * (0.32 + r_norm * 0.16) * (if (ribbon_idx & 1) == 0 { 1.0 } else { -1.0 });
    let radius_x = 0.22 + r_norm * 0.60;
    let radius_y = (0.18 + r_norm * 0.48) * (0.64 + 0.26 * (rf * 0.72 + time * 0.42).cos());
    let tilt = r_signed * 0.42 + (time * 0.26 + rf * 0.35).sin() * 0.18;
    let ct = tilt.cos();
    let st = tilt.sin();
    let rx = theta.cos() * radius_x;
    let ry = theta.sin() * radius_y;
    let s3_x = rx * ct - ry * st;
    let s3_y = rx * st + ry * ct + 0.01;
    let rim_shimmer = 0.48 + 0.52 * (theta * 2.0 - time * 1.75).cos().abs();
    let s3_int = (0.36 + rim_shimmer * 0.58) * (1.0 - r_norm * 0.18);

    // Smooth chapter weights across scroll [0.0 .. 1.0]
    let t01 = smoothstep(0.14, 0.36, scroll);
    let t12 = smoothstep(0.44, 0.66, scroll);
    let t23 = smoothstep(0.74, 0.94, scroll);

    let x01 = lerp(s0_x, s1_x, t01);
    let y01 = lerp(s0_y, s1_y, t01);
    let i01 = lerp(s0_int, s1_int, t01);

    let x012 = lerp(x01, s2_x, t12);
    let y012 = lerp(y01, s2_y, t12);
    let i012 = lerp(i01, s2_int, t12);

    let mut x = lerp(x012, s3_x, t23);
    let mut y = lerp(y012, s3_y, t23);
    let mut intensity = lerp(i012, s3_int, t23);

    // Interactive pointer gravitational deflection & specular wake across ALL 4 stages
    let dx = x - px;
    let dy = y - py;
    let dist_sq = dx * dx + dy * dy;
    let magnet = (-0.044 * (1.0 - r_norm * 0.35)) / (0.14 + dist_sq * 2.3);
    x += dx * magnet * 0.35;
    y += dy * magnet;

    // Expanding interactive shockwave ring on mode/token/slider click
    if pulse_age < 1.9 {
        let wave_r = pulse_age * 1.45;
        let radial = (x * x + y * y).sqrt();
        let ring = (-((radial - wave_r) * 5.6).powi(2)).exp();
        let decay = 1.0 - smoothstep(0.0, 1.9, pulse_age);
        y -= ring * decay * 0.026;
        intensity += ring * decay * 0.78;
    }

    let pointer_glow = (0.30 / (0.10 + dist_sq * 3.8)) * (1.0 - r_norm * 0.3);
    intensity = clamp_f32(intensity + pointer_glow, 0.0, 1.0);

    (x, y, intensity)
}

#[no_mangle]
pub extern "C" fn get_horizon_ribbon_ptr() -> *const f32 {
    core::ptr::addr_of!(RIBBON_OUT) as *const f32
}

#[no_mangle]
pub extern "C" fn get_horizon_particle_ptr() -> *const f32 {
    core::ptr::addr_of!(PARTICLE_OUT) as *const f32
}

#[no_mangle]
pub extern "C" fn get_horizon_ribbon_count() -> usize {
    HORIZON_RIBBONS
}

#[no_mangle]
pub extern "C" fn get_horizon_ribbon_points() -> usize {
    HORIZON_RIBBON_POINTS
}

#[no_mangle]
pub extern "C" fn get_horizon_particle_count() -> usize {
    HORIZON_PARTICLES
}

#[no_mangle]
pub extern "C" fn init_horizon_engine(seed: u32) {
    let mut rng = if seed == 0 { 20261229 } else { seed };
    unsafe {
        SMOOTH_PX = 0.0;
        SMOOTH_PY = 0.0;
        SMOOTH_VX = 0.0;
        SMOOTH_VY = 0.0;
        SMOOTH_SCROLL = 0.0;
        PULSE_AGE = 9.0;
        INITIALIZED = 1;

        for i in 0..HORIZON_PARTICLES {
            let s = i * 6;
            let o = i * HORIZON_PARTICLE_STRIDE;

            // 280 ribbon-riding luminous liquid droplets + 140 quiet falling/drifting ambient droplets
            if i < 280 {
                let frac = next_rand(&mut rng);
                let speed = 0.036 + next_rand(&mut rng) * 0.088;
                let ribbon = (next_rand(&mut rng) * (HORIZON_RIBBONS as f32)).floor();
                let phase = next_rand(&mut rng) * PI * 2.0;
                let tone = if next_rand(&mut rng) < 0.42 {
                    1.0 // molten vermilion (#fb3401)
                } else if next_rand(&mut rng) < 0.34 {
                    2.0 // electric Naira emerald (#10b981)
                } else {
                    0.0 // liquid chrome / silver
                };

                PARTICLE_STATE[s] = frac;
                PARTICLE_STATE[s + 1] = speed;
                PARTICLE_STATE[s + 2] = ribbon;
                PARTICLE_STATE[s + 3] = phase;
                PARTICLE_STATE[s + 4] = 1.0; // ribbon-stream layer
                PARTICLE_STATE[s + 5] = tone;

                PARTICLE_OUT[o] = 0.0;
                PARTICLE_OUT[o + 1] = 0.0;
                PARTICLE_OUT[o + 2] = 0.0;
                PARTICLE_OUT[o + 3] = 0.0;
                PARTICLE_OUT[o + 4] = 1.55 + next_rand(&mut rng) * 2.15;
                PARTICLE_OUT[o + 5] = 0.0;
                PARTICLE_OUT[o + 6] = tone;
            } else {
                let ax = next_rand(&mut rng) * 2.1 - 1.05;
                let ay = next_rand(&mut rng) * 2.0 - 1.0;
                let phase = next_rand(&mut rng) * PI * 2.0;
                let fall_speed = 0.055 + next_rand(&mut rng) * 0.12;
                let tone = if next_rand(&mut rng) < 0.34 {
                    1.0
                } else if next_rand(&mut rng) < 0.24 {
                    2.0
                } else {
                    0.0
                };

                PARTICLE_STATE[s] = ax;
                PARTICLE_STATE[s + 1] = fall_speed;
                PARTICLE_STATE[s + 2] = ay;
                PARTICLE_STATE[s + 3] = phase;
                PARTICLE_STATE[s + 4] = 0.0; // liquid drip / falling droplet layer
                PARTICLE_STATE[s + 5] = tone;

                PARTICLE_OUT[o] = ax;
                PARTICLE_OUT[o + 1] = ay;
                PARTICLE_OUT[o + 2] = ax;
                PARTICLE_OUT[o + 3] = ay;
                PARTICLE_OUT[o + 4] = 1.15 + next_rand(&mut rng) * 1.65;
                PARTICLE_OUT[o + 5] = 0.32;
                PARTICLE_OUT[o + 6] = tone;
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn trigger_horizon_pulse(_mode: u32) {
    unsafe {
        PULSE_AGE = 0.0;
    }
}

/// Steps the 4-stage scroll-morphing Rust WASM rendering engine.
#[no_mangle]
pub extern "C" fn step_horizon_engine(
    time: f32,
    dt: f32,
    pointer_x: f32,
    pointer_y: f32,
    scroll_p: f32,
    mode: u32,
) {
    let clamped_dt = clamp_f32(dt, 0.001, 0.05);
    let target_scroll = clamp_f32(scroll_p, 0.0, 1.0);
    let target_px = clamp_f32(pointer_x, -1.2, 1.2);
    let target_py = clamp_f32(pointer_y, -1.2, 1.2);

    unsafe {
        if INITIALIZED == 0 {
            init_horizon_engine(20261229);
        }

        // Critically-damped pointer spring + silky exponential scroll smoothing
        let stiffness = 24.0;
        let damping = 9.4;
        let ax = (target_px - SMOOTH_PX) * stiffness - SMOOTH_VX * damping;
        let ay = (target_py - SMOOTH_PY) * stiffness - SMOOTH_VY * damping;
        SMOOTH_VX += ax * clamped_dt;
        SMOOTH_VY += ay * clamped_dt;
        SMOOTH_PX += SMOOTH_VX * clamped_dt;
        SMOOTH_PY += SMOOTH_VY * clamped_dt;

        let scroll_alpha = 1.0 - (-clamped_dt * 8.5).exp();
        SMOOTH_SCROLL = lerp(SMOOTH_SCROLL, target_scroll, scroll_alpha);

        if PULSE_AGE < 9.0 {
            PULSE_AGE += clamped_dt;
        }

        let px = SMOOTH_PX;
        let py = SMOOTH_PY;
        let scroll = SMOOTH_SCROLL;
        let pulse_age = PULSE_AGE;

        // 1. Evaluate all 7 morphing ribbons into RIBBON_OUT
        for r in 0..HORIZON_RIBBONS {
            for p in 0..HORIZON_RIBBON_POINTS {
                let frac = (p as f32) / ((HORIZON_RIBBON_POINTS - 1) as f32);
                let (x, y, intensity) =
                    evaluate_morph_point(r, frac, time, px, py, scroll, pulse_age, mode);
                let out_idx = (r * HORIZON_RIBBON_POINTS + p) * HORIZON_RIBBON_STRIDE;
                RIBBON_OUT[out_idx] = x;
                RIBBON_OUT[out_idx + 1] = y;
                RIBBON_OUT[out_idx + 2] = intensity;
            }
        }

        // 2. Step all 360 liquidity motes riding the live morphed geometry
        let stream_boost = match mode {
            1 => 1.55,
            2 => 1.22,
            _ => 1.0,
        };
        let scroll_energy = 1.0 + smoothstep(0.45, 0.72, scroll) * 0.45;
        let pulse_boost = if pulse_age < 1.4 {
            1.0 + (1.0 - smoothstep(0.0, 1.4, pulse_age)) * 1.15
        } else {
            1.0
        };

        for i in 0..HORIZON_PARTICLES {
            let s = i * 6;
            let o = i * HORIZON_PARTICLE_STRIDE;
            let layer = PARTICLE_STATE[s + 4];
            let phase = PARTICLE_STATE[s + 3];
            let base_tone = PARTICLE_STATE[s + 5];

            if layer > 0.5 {
                let mut frac = PARTICLE_STATE[s];
                let speed = PARTICLE_STATE[s + 1];
                let ribbon_idx = (PARTICLE_STATE[s + 2] as usize).min(HORIZON_RIBBONS - 1);

                let dir = 1.0_f32;
                let prev_frac = frac;
                frac += dir * speed * stream_boost * scroll_energy * pulse_boost * clamped_dt;

                let mut wrapped = false;
                if frac > 1.0 {
                    frac -= 1.0;
                    wrapped = true;
                } else if frac < 0.0 {
                    frac += 1.0;
                    wrapped = true;
                }
                PARTICLE_STATE[s] = frac;

                let (rx, ry, r_int) =
                    evaluate_morph_point(ribbon_idx, frac, time, px, py, scroll, pulse_age, mode);
                let jitter = (time * 1.5 + phase).sin() * 0.010;
                let x = rx;
                let y = ry + jitter;

                let (prev_x, prev_y) = if wrapped {
                    (x, y)
                } else {
                    let (prx, pry, _) = evaluate_morph_point(
                        ribbon_idx,
                        prev_frac,
                        time,
                        px,
                        py,
                        scroll,
                        pulse_age,
                        mode,
                    );
                    (prx, pry + jitter)
                };

                let ring_mode = smoothstep(0.76, 0.94, scroll);
                let edge_fade = lerp(
                    1.0 - smoothstep(0.38, 0.50, (frac - 0.5).abs()),
                    1.0,
                    ring_mode,
                );
                let twinkle = 0.65 + 0.35 * (time * 2.1 + phase).sin();
                let alpha = clamp_f32((0.20 + r_int * 0.78) * edge_fade * twinkle, 0.0, 0.94);

                // Shift subtle accent emphasis toward emerald in the 24/7 Agent chapter (scroll ~0.55..0.82)
                let in_agent_chapter = scroll > 0.52 && scroll < 0.84;
                let tone = if (mode == 1 || in_agent_chapter) && base_tone > 0.5 {
                    2.0
                } else {
                    base_tone
                };

                PARTICLE_OUT[o] = x;
                PARTICLE_OUT[o + 1] = y;
                PARTICLE_OUT[o + 2] = prev_x;
                PARTICLE_OUT[o + 3] = prev_y;
                PARTICLE_OUT[o + 5] = alpha;
                PARTICLE_OUT[o + 6] = tone;
            } else {
                // Slow luminous liquid droplets gently dripping down with pointer parallax
                let ax = PARTICLE_STATE[s];
                let fall_speed = PARTICLE_STATE[s + 1];
                let prev_ay = PARTICLE_STATE[s + 2];
                let mut ay = prev_ay + fall_speed * (0.75 + scroll_energy * 0.35) * clamped_dt;
                let wrapped = ay > 1.08;
                if wrapped {
                    ay = -1.08;
                }
                PARTICLE_STATE[s + 2] = ay;

                let sway = (time * 0.65 + phase).sin() * 0.022;
                let x = ax + sway - px * 0.045;
                let y = ay - py * 0.030;
                let prev_y = if wrapped { y } else { prev_ay - py * 0.030 };
                let edge_y = 1.0 - smoothstep(0.75, 1.06, ay.abs());
                let shimmer = 0.55 + 0.45 * (time * 1.6 + phase).sin();
                let alpha = clamp_f32(0.42 * edge_y * shimmer, 0.0, 0.52);

                PARTICLE_OUT[o] = x;
                PARTICLE_OUT[o + 1] = y;
                PARTICLE_OUT[o + 2] = x;
                PARTICLE_OUT[o + 3] = prev_y;
                PARTICLE_OUT[o + 5] = alpha;
                PARTICLE_OUT[o + 6] = base_tone;
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn get_warp_beam_ptr() -> *const f32 {
    core::ptr::addr_of!(WARP_OUT) as *const f32
}

#[no_mangle]
pub extern "C" fn get_warp_beam_count() -> usize {
    WARP_BEAMS
}

#[no_mangle]
pub extern "C" fn init_warp_beams(seed: u32) {
    let mut rng = if seed == 0 { 20261229 } else { seed };
    unsafe {
        WARP_INITIALIZED = 1;
        WARP_PX = 0.0;
        WARP_PY = 0.0;
        WARP_PULSE_AGE = 9.0;

        for i in 0..WARP_BEAMS {
            let s = i * 7;
            // Stratified full 360-degree radial distribution with subtle organic jitter
            let base_angle = ((i as f32) / (WARP_BEAMS as f32)) * PI * 2.0;
            let angle = base_angle + (next_rand(&mut rng) - 0.5) * 0.14;
            // Minimum inner radius keeps central headline cleanly framed while radiating out
            let radial = 0.24 + next_rand(&mut rng) * 0.72;
            let z = 0.08 + next_rand(&mut rng) * 1.15;
            let speed = 0.20 + next_rand(&mut rng) * 0.34;
            let length = 0.14 + next_rand(&mut rng) * 0.24;
            let thickness = 0.55 + next_rand(&mut rng) * 1.65;
            let r_tone = next_rand(&mut rng);
            let tone = if r_tone < 0.34 {
                1.0 // luminous vermilion (#fb3401)
            } else if r_tone < 0.50 {
                2.0 // subtle Naira emerald (#10b981)
            } else {
                0.0 // crisp architectural steel / ice white
            };

            WARP_STATE[s] = angle;
            WARP_STATE[s + 1] = radial;
            WARP_STATE[s + 2] = z;
            WARP_STATE[s + 3] = speed;
            WARP_STATE[s + 4] = length;
            WARP_STATE[s + 5] = thickness;
            WARP_STATE[s + 6] = tone;
        }
    }
}

#[no_mangle]
pub extern "C" fn trigger_warp_pulse() {
    unsafe {
        WARP_PULSE_AGE = 0.0;
    }
}

/// Steps 160 3D perspective radial light-beams blasting outward from center focal point.
/// Output per beam: `[x0, y0, x1, y1, width, alpha, tone]` in NDC [-1.6 .. 1.6].
#[no_mangle]
pub extern "C" fn step_warp_beams(
    time: f32,
    dt: f32,
    pointer_x: f32,
    pointer_y: f32,
    scroll_p: f32,
) {
    let clamped_dt = clamp_f32(dt, 0.001, 0.05);
    let scroll = clamp_f32(scroll_p, 0.0, 1.0);
    let target_px = clamp_f32(pointer_x, -1.0, 1.0);
    let target_py = clamp_f32(pointer_y, -1.0, 1.0);

    unsafe {
        if WARP_INITIALIZED == 0 {
            init_warp_beams(20261229);
        }

        let p_alpha = 1.0 - (-clamped_dt * 6.5).exp();
        WARP_PX = lerp(WARP_PX, target_px, p_alpha);
        WARP_PY = lerp(WARP_PY, target_py, p_alpha);
        if WARP_PULSE_AGE < 9.0 {
            WARP_PULSE_AGE += clamped_dt;
        }

        let pulse_boost = if WARP_PULSE_AGE < 1.2 {
            1.0 + (1.0 - smoothstep(0.0, 1.2, WARP_PULSE_AGE)) * 2.2
        } else {
            1.0
        };
        let speed_mult = (1.0 + scroll * 1.45) * pulse_boost;
        let streak_mult = 1.0 + scroll * 0.85 + (pulse_boost - 1.0) * 0.45;
        let vp_x = -WARP_PX * 0.14;
        let vp_y = -WARP_PY * 0.10;
        let slow_spin = time * 0.032;

        for i in 0..WARP_BEAMS {
            let s = i * 7;
            let o = i * WARP_BEAM_STRIDE;

            let angle = WARP_STATE[s] + slow_spin * (if (i & 1) == 0 { 1.0 } else { -0.65 });
            let radial = WARP_STATE[s + 1];
            let mut z = WARP_STATE[s + 2];
            let speed = WARP_STATE[s + 3];
            let length = WARP_STATE[s + 4] * streak_mult;
            let thickness = WARP_STATE[s + 5];
            let tone = WARP_STATE[s + 6];

            z -= speed * speed_mult * clamped_dt;
            if z < 0.045 {
                z += 1.20;
            }
            WARP_STATE[s + 2] = z;

            let dir_x = angle.cos();
            let dir_y = angle.sin();

            // Perspective projection: head at z (closer), tail at z + length (farther)
            let inv_near = 0.42 / (z + 0.05);
            let inv_far = 0.42 / (z + length + 0.05);

            let x1 = vp_x + dir_x * radial * inv_near;
            let y1 = vp_y + dir_y * radial * inv_near;
            let x0 = vp_x + dir_x * radial * inv_far;
            let y0 = vp_y + dir_y * radial * inv_far;

            let width = clamp_f32(thickness * inv_near * 1.65, 0.8, 16.0);
            let fade_in = smoothstep(1.22, 0.72, z);
            let fade_out = smoothstep(0.045, 0.16, z);
            let alpha = clamp_f32(fade_in * fade_out * (0.28 + inv_near * 0.16), 0.0, 0.92);

            WARP_OUT[o] = x0;
            WARP_OUT[o + 1] = y0;
            WARP_OUT[o + 2] = x1;
            WARP_OUT[o + 3] = y1;
            WARP_OUT[o + 4] = width;
            WARP_OUT[o + 5] = alpha;
            WARP_OUT[o + 6] = tone;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warp_beams_project_cleanly_in_3d() {
        init_warp_beams(1337);
        trigger_warp_pulse();
        for k in 0..30 {
            step_warp_beams(0.5 + (k as f32) * 0.032, 0.032, 0.25, -0.15, (k as f32) / 30.0);
        }
        unsafe {
            let beams = &*core::ptr::addr_of!(WARP_OUT);
            for &v in beams.iter() {
                assert!(v.is_finite(), "Warp beam coordinate must be finite");
            }
        }
        assert_eq!(get_warp_beam_count(), WARP_BEAMS);
    }

    #[test]
    fn horizon_engine_morphs_cleanly_across_all_4_scroll_chapters() {
        init_horizon_engine(42);
        trigger_horizon_pulse(1);
        for &scroll in &[0.0_f32, 0.35, 0.65, 0.95] {
            for mode in 0..3u32 {
                // Step multiple frames so smooth scroll settles into each chapter
                for k in 0..20 {
                    step_horizon_engine(
                        1.0 + (k as f32) * 0.05,
                        0.032,
                        0.2,
                        -0.1,
                        scroll,
                        mode,
                    );
                }
                unsafe {
                    let ribbons = &*core::ptr::addr_of!(RIBBON_OUT);
                    let particles = &*core::ptr::addr_of!(PARTICLE_OUT);
                    for &v in ribbons.iter() {
                        assert!(v.is_finite(), "Ribbon value must be finite at scroll={scroll}");
                    }
                    for &v in particles.iter() {
                        assert!(v.is_finite(), "Particle value must be finite at scroll={scroll}");
                    }
                }
            }
        }
        assert_eq!(get_horizon_ribbon_count(), HORIZON_RIBBONS);
        assert_eq!(get_horizon_ribbon_points(), HORIZON_RIBBON_POINTS);
        assert_eq!(get_horizon_particle_count(), HORIZON_PARTICLES);
    }
}
