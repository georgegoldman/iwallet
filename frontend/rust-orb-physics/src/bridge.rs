use core::f32::consts::PI;

pub const BRIDGE_MAX_PARTICLES: usize = 20480;

static mut BRIDGE_BASE: [f32; BRIDGE_MAX_PARTICLES * 3] = [0.0; BRIDGE_MAX_PARTICLES * 3];
static mut BRIDGE_SCATTER: [f32; BRIDGE_MAX_PARTICLES * 3] = [0.0; BRIDGE_MAX_PARTICLES * 3];
static mut BRIDGE_META: [f32; BRIDGE_MAX_PARTICLES * 3] = [0.0; BRIDGE_MAX_PARTICLES * 3];
static mut BRIDGE_POS: [f32; BRIDGE_MAX_PARTICLES * 3] = [0.0; BRIDGE_MAX_PARTICLES * 3];
static mut BRIDGE_VEL: [f32; BRIDGE_MAX_PARTICLES * 3] = [0.0; BRIDGE_MAX_PARTICLES * 3];
static mut BRIDGE_ENERGY: [f32; BRIDGE_MAX_PARTICLES] = [0.0; BRIDGE_MAX_PARTICLES];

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

#[no_mangle]
pub extern "C" fn get_bridge_base_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(BRIDGE_BASE) as *mut f32
}

#[no_mangle]
pub extern "C" fn get_bridge_meta_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(BRIDGE_META) as *mut f32
}

#[no_mangle]
pub extern "C" fn get_bridge_pos_ptr() -> *const f32 {
    core::ptr::addr_of!(BRIDGE_POS) as *const f32
}

#[no_mangle]
pub extern "C" fn get_bridge_energy_ptr() -> *const f32 {
    core::ptr::addr_of!(BRIDGE_ENERGY) as *const f32
}

/// Initializes a swirled 3D spiral galaxy dispersion field (`BRIDGE_SCATTER` -> `BRIDGE_POS`)
/// so the `vovavindar`-style 0 -> 100 preloader smoothly pulls stardust into final dune & figure forms.
#[no_mangle]
pub extern "C" fn init_bridge_physics(count: usize, seed: u32, start_scattered: u32) {
    let n = if count > BRIDGE_MAX_PARTICLES {
        BRIDGE_MAX_PARTICLES
    } else {
        count
    };
    let mut rng = if seed == 0 { 20261118 } else { seed };

    unsafe {
        for i in 0..n {
            let idx = i * 3;
            let bx = BRIDGE_BASE[idx];
            let by = BRIDGE_BASE[idx + 1];
            let bz = BRIDGE_BASE[idx + 2];

            // Build deterministic 3D swirling spiral dispersion around the centerpiece
            let angle = next_rand(&mut rng) * PI * 2.0;
            let radial = 1.4 + next_rand(&mut rng) * 3.8;
            let elev = (next_rand(&mut rng) - 0.5) * 3.2;
            let sx = bx * 0.45 + angle.cos() * radial;
            let sy = by * 0.35 + elev;
            let sz = bz * 0.35 + angle.sin() * radial * 0.72 + (next_rand(&mut rng) - 0.5) * 1.4;

            BRIDGE_SCATTER[idx] = sx;
            BRIDGE_SCATTER[idx + 1] = sy;
            BRIDGE_SCATTER[idx + 2] = sz;

            if start_scattered != 0 {
                BRIDGE_POS[idx] = sx;
                BRIDGE_POS[idx + 1] = sy;
                BRIDGE_POS[idx + 2] = sz;
                // Tangential vortex launch velocity
                BRIDGE_VEL[idx] = -angle.sin() * 1.35;
                BRIDGE_VEL[idx + 1] = (next_rand(&mut rng) - 0.5) * 0.45;
                BRIDGE_VEL[idx + 2] = angle.cos() * 1.15;
                BRIDGE_ENERGY[i] = 0.85;
            } else {
                BRIDGE_POS[idx] = bx;
                BRIDGE_POS[idx + 1] = by;
                BRIDGE_POS[idx + 2] = bz;
                BRIDGE_VEL[idx] = 0.0;
                BRIDGE_VEL[idx + 1] = 0.0;
                BRIDGE_VEL[idx + 2] = 0.0;
                BRIDGE_ENERGY[i] = 0.0;
            }
        }
    }
}

/// Steps 3D Lagrangian particle physics in native Rust WebAssembly:
/// - `coalesce` (0.0 -> 1.0): pulls initial spiral dispersion into dunes & reaching silhouettes
/// - Continuous travelling 3D wave harmonics, wind gusts, volumetric silhouette eddies & bridge flux
/// - Pointer/touch curl-vortex repulsion + shockwave ripples
#[no_mangle]
pub extern "C" fn step_bridge_physics(
    count: usize,
    time: f32,
    dt: f32,
    coalesce: f32,
    pointer_x: f32,
    pointer_y: f32,
    pointer_vx: f32,
    pointer_vy: f32,
    pulse_age: f32,
    pulse_x: f32,
    pulse_y: f32,
) {
    let n = if count > BRIDGE_MAX_PARTICLES {
        BRIDGE_MAX_PARTICLES
    } else {
        count
    };
    let clamped_dt = clamp_f32(dt, 0.001, 0.045);
    let blend = smoothstep(0.02, 0.98, coalesce);
    let scatter_weight = 1.0 - blend;
    let swirl_theta = scatter_weight * 2.15;
    let sc = swirl_theta.cos();
    let ss = swirl_theta.sin();

    // High-responsiveness critically-damped springs lock particles cleanly onto formed silhouettes & hands
    // right as coalesce reaches 1.0, while keeping pointer wakes & wave ripples buoyant and fluid
    let stiffness = 28.0 + 78.0 * blend;
    let damping = 7.5 + 10.2 * blend;

    let pointer_active = pointer_x > -50.0;
    let p_speed = (pointer_vx * pointer_vx + pointer_vy * pointer_vy).sqrt();

    let pulse_active = pulse_age >= 0.0 && pulse_age < 2.2;
    let pulse_radius = if pulse_active { pulse_age * 2.4 } else { -1.0 };
    let pulse_decay = if pulse_active {
        1.0 - smoothstep(0.0, 2.2, pulse_age)
    } else {
        0.0
    };

    unsafe {
        for i in 0..n {
            let idx = i * 3;
            let bx = BRIDGE_BASE[idx];
            let by = BRIDGE_BASE[idx + 1];
            let bz = BRIDGE_BASE[idx + 2];

            let layer = BRIDGE_META[idx] as i32;
            let phase = BRIDGE_META[idx + 1];
            let aux = BRIDGE_META[idx + 2];

            // Compute living 3D target motion per layer
            let (mut tx, mut ty, mut tz) = match layer {
                // Layer 0: Quiet deep-space sky dust gentle orbital shimmer
                0 => (
                    bx + (time * 0.14 + phase).sin() * 0.045,
                    by + (time * 0.18 + phase * 1.3).cos() * 0.032,
                    bz + (time * 0.11 + phase).sin() * 0.06,
                ),
                // Layer 1: 4-Ridge diagonal dunes — coherent travelling 3D wave fronts + laminar sand drift
                1 => {
                    let wave_a = (bx * 1.05 - time * 1.45 + bz * 0.92).sin() * (0.042 + aux * 0.048);
                    let wave_b = (bx * 1.95 - time * 0.95 + bz * 1.35).cos() * (0.018 + aux * 0.022);
                    let flow_x = (time * 1.02 - bx * 0.68 + bz * 1.05).sin() * (0.048 + aux * 0.038);
                    let flow_z = (time * 0.85 + bx * 0.78 - bz * 0.60).cos() * 0.058;
                    let crest_shimmer = aux * 0.012 * (time * 1.85 + bx * 1.65 + phase * 0.25).sin();
                    (bx + flow_x, by + wave_a + wave_b + crest_shimmer, bz + flow_z)
                }
                // Layer 2: Left Misty Agent Silhouette — tack-sharp reaching forearm/hand, softly breathing body
                2 => {
                    let is_reach = by > 0.44 && bx > -0.36;
                    let orbit_r = if is_reach {
                        0.0032
                    } else {
                        0.0072 + (1.0 - aux) * 0.0085
                    };
                    let ang = time * 1.75 + phase;
                    let lift = (time * 1.45 + phase * 0.7).sin()
                        * (if is_reach { 0.0038 } else { 0.011 });
                    (
                        bx + ang.cos() * orbit_r,
                        by + lift,
                        bz + ang.sin() * orbit_r * 1.15,
                    )
                }
                // Layer 3: Right Chiaroscuro Guardrail Owner Silhouette — tack-sharp clasped & trailing hands
                3 => {
                    let is_reach = by > 0.44 && bx < 0.28;
                    let is_trail_hand = by < 0.26 && bx > 0.52;
                    let orbit_r = if is_reach || is_trail_hand {
                        0.0032
                    } else {
                        0.0058 + (1.0 - aux) * 0.0068
                    };
                    let ang = -time * 1.62 + phase;
                    let lift = (time * 1.38 + phase).sin()
                        * (if is_reach || is_trail_hand {
                            0.0035
                        } else {
                            0.009
                        });
                    (
                        bx + ang.cos() * orbit_r,
                        by + lift,
                        bz + ang.sin() * orbit_r * 1.1,
                    )
                }
                // Layer 4: Translucent Upper-Left Ridge Veil — laminar sand-mist streaming toward handshake
                4 => {
                    let gust = (bx * 1.45 - time * 1.25 + phase * 0.35).sin();
                    let lift = (bx * 1.15 - time * 0.95 + phase * 0.5).cos() * (0.022 + aux * 0.024);
                    let drift_x = gust * (0.032 + aux * 0.028);
                    let drift_z = (time * 0.8 + bx * 0.9 + phase * 0.4).sin() * 0.04;
                    (bx + drift_x, by + lift, bz + drift_z)
                }
                // Layer 5: Tight Clasp Micro-Sparks strictly around joined palms (-0.035, 0.595, -0.08)
                _ => {
                    let theta = phase + time * (1.85 + aux * 1.35);
                    let r = 0.008 + aux * 0.020;
                    (
                        -0.035 + theta.cos() * r,
                        0.595 + (time * 2.1 + phase * 1.7).sin() * r * 0.62,
                        -0.08 + theta.sin() * r * 1.15,
                    )
                }
            };

            // Blend swirling scatter position cleanly along logarithmic convergence curve
            if scatter_weight > 0.0005 {
                let sx_raw = BRIDGE_SCATTER[idx];
                let sy_raw = BRIDGE_SCATTER[idx + 1];
                let sz_raw = BRIDGE_SCATTER[idx + 2];
                let sx = sx_raw * sc - sz_raw * ss;
                let sz = sx_raw * ss + sz_raw * sc;
                tx = tx * blend + sx * scatter_weight;
                ty = ty * blend + (sy_raw + scatter_weight * 0.14 * (time * 2.0 + phase).sin()) * scatter_weight;
                tz = tz * blend + sz * scatter_weight;
            }

            let cur_x = BRIDGE_POS[idx];
            let cur_y = BRIDGE_POS[idx + 1];
            let cur_z = BRIDGE_POS[idx + 2];

            // During active preloader coalesce, gently guide scattered outliers onto the convergent arc
            let mut gx = cur_x;
            let mut gy = cur_y;
            let mut gz = cur_z;
            if blend > 0.72 {
                let lock = smoothstep(0.72, 1.0, blend) * clamped_dt * 10.5;
                if lock > 0.0 {
                    let clamp_l = if lock > 0.45 { 0.45 } else { lock };
                    gx += (tx - gx) * clamp_l;
                    gy += (ty - gy) * clamp_l;
                    gz += (tz - gz) * clamp_l;
                }
            }

            // Hooke's law spring restoring force toward live animated target
            let mut fx = (tx - gx) * stiffness;
            let mut fy = (ty - gy) * stiffness;
            let mut fz = (tz - gz) * stiffness;

            let mut extra_energy = 0.0_f32;

            // Interactive 3D Pointer Curl Vortex & Aerodynamic Wake
            if pointer_active && blend > 0.35 {
                let dx = gx - pointer_x;
                let dy = gy - pointer_y;
                let dist_sq = dx * dx + dy * dy + gz * gz * 0.14;
                let max_r = 0.78;
                if dist_sq < max_r * max_r {
                    let dist = dist_sq.sqrt().max(0.025);
                    let falloff = 1.0 - dist / max_r;
                    let f2 = falloff * falloff;
                    let repulse = 5.4 * f2 * (1.0 + p_speed.min(2.5) * 0.55);
                    let curl = 3.8 * f2;
                    fx += (dx / dist) * repulse - (dy / dist) * curl + pointer_vx * 2.6 * f2;
                    fy += (dy / dist) * repulse + (dx / dist) * curl + pointer_vy * 2.6 * f2;
                    fz += (0.85 + 0.5 * phase.sin()) * 2.2 * f2;
                    extra_energy += f2 * 0.85;
                }
            }

            // Expanding graceful 3D Shockwave Ripple on user click/tap
            if pulse_active {
                let dx = gx - pulse_x;
                let dy = gy - pulse_y;
                let radial_d = (dx * dx + dy * dy).sqrt().max(0.01);
                let band = radial_d - pulse_radius;
                let ring = (-band * band * 16.0).exp() * pulse_decay;
                if ring > 0.01 {
                    fx += (dx / radial_d) * ring * 3.1;
                    fy += (dy / radial_d) * ring * 3.1 + ring * 1.1;
                    fz += ring * 2.4;
                    extra_energy += ring * 0.85;
                }
            }

            // Symplectic Euler integration with damping
            let vx = (BRIDGE_VEL[idx] + (fx - BRIDGE_VEL[idx] * damping) * clamped_dt)
                .clamp(-14.0, 14.0);
            let vy = (BRIDGE_VEL[idx + 1] + (fy - BRIDGE_VEL[idx + 1] * damping) * clamped_dt)
                .clamp(-14.0, 14.0);
            let vz = (BRIDGE_VEL[idx + 2] + (fz - BRIDGE_VEL[idx + 2] * damping) * clamped_dt)
                .clamp(-14.0, 14.0);

            BRIDGE_VEL[idx] = vx;
            BRIDGE_VEL[idx + 1] = vy;
            BRIDGE_VEL[idx + 2] = vz;

            BRIDGE_POS[idx] = gx + vx * clamped_dt;
            BRIDGE_POS[idx + 1] = gy + vy * clamped_dt;
            BRIDGE_POS[idx + 2] = gz + vz * clamped_dt;

            let speed_glow = ((vx * vx + vy * vy + vz * vz).sqrt() * 0.16).min(0.8);
            BRIDGE_ENERGY[i] = clamp_f32(extra_energy + speed_glow + scatter_weight * 0.35, 0.0, 1.4);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_physics_coalesces_without_nan_and_reacts_to_pointer() {
        let count = 64;
        unsafe {
            for i in 0..count {
                let idx = i * 3;
                BRIDGE_BASE[idx] = (i as f32 - 32.0) * 0.04;
                BRIDGE_BASE[idx + 1] = 0.25;
                BRIDGE_BASE[idx + 2] = 0.0;
                BRIDGE_META[idx] = (i % 6) as f32;
                BRIDGE_META[idx + 1] = i as f32 * 0.1;
                BRIDGE_META[idx + 2] = 0.5;
            }
        }

        init_bridge_physics(count, 42, 1);

        // Step through full coalesce sweep
        for step in 0..120 {
            let t = step as f32 * 0.016;
            let coalesce = (step as f32 / 110.0).min(1.0);
            step_bridge_physics(
                count, t, 0.016, coalesce, -99.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0,
            );
        }

        unsafe {
            for i in 0..count {
                let idx = i * 3;
                assert!(BRIDGE_POS[idx].is_finite());
                assert!(BRIDGE_POS[idx + 1].is_finite());
                assert!(BRIDGE_POS[idx + 2].is_finite());
                assert!(BRIDGE_ENERGY[i].is_finite());
            }
            // Center particle (layer 1 / i=31) should converge close to resting base
            let rest_x = BRIDGE_BASE[31 * 3];
            assert!((BRIDGE_POS[31 * 3] - rest_x).abs() < 0.45);
        }

        // Inject active pointer wake + pulse ripple and verify energy spikes
        step_bridge_physics(
            count, 2.1, 0.016, 1.0, 0.0, 0.25, 0.8, 0.2, 0.05, 0.0, 0.25,
        );
        unsafe {
            assert!(BRIDGE_ENERGY[32] > 0.1);
        }
    }
}
