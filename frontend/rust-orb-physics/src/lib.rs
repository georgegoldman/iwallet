pub mod avatar_rig;
pub mod bridge;
pub mod horizon_field;

const MAX_VERTICES: usize = 16384;

static mut BASE_POS: [f32; MAX_VERTICES * 3] = [0.0; MAX_VERTICES * 3];
static mut OUT_POS: [f32; MAX_VERTICES * 3] = [0.0; MAX_VERTICES * 3];
static mut OUT_NORM: [f32; MAX_VERTICES * 3] = [0.0; MAX_VERTICES * 3];
static mut VEL_X: [f32; MAX_VERTICES] = [0.0; MAX_VERTICES];
static mut VEL_Y: [f32; MAX_VERTICES] = [0.0; MAX_VERTICES];
static mut VEL_Z: [f32; MAX_VERTICES] = [0.0; MAX_VERTICES];

#[no_mangle]
pub extern "C" fn get_base_pos_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(BASE_POS) as *mut f32
}

#[no_mangle]
pub extern "C" fn get_out_pos_ptr() -> *const f32 {
    core::ptr::addr_of!(OUT_POS) as *const f32
}

#[no_mangle]
pub extern "C" fn get_out_norm_ptr() -> *const f32 {
    core::ptr::addr_of!(OUT_NORM) as *const f32
}

#[no_mangle]
pub extern "C" fn reset_state(count: usize) {
    let n = if count > MAX_VERTICES { MAX_VERTICES } else { count };
    unsafe {
        for i in 0..n {
            VEL_X[i] = 0.0;
            VEL_Y[i] = 0.0;
            VEL_Z[i] = 0.0;
            let idx = i * 3;
            OUT_POS[idx] = BASE_POS[idx];
            OUT_POS[idx + 1] = BASE_POS[idx + 1];
            OUT_POS[idx + 2] = BASE_POS[idx + 2];
            OUT_NORM[idx] = BASE_POS[idx];
            OUT_NORM[idx + 1] = BASE_POS[idx + 1];
            OUT_NORM[idx + 2] = BASE_POS[idx + 2];
        }
    }
}

#[inline(always)]
fn gyroid_wave(x: f32, y: f32, z: f32, t: f32, freq: f32) -> f32 {
    let sx = (x * freq + t * 1.35).sin();
    let cy = (y * freq - t * 1.15).cos();
    let sy = (y * freq + t * 0.95).sin();
    let cz = (z * freq + t * 1.45).cos();
    let sz = (z * freq - t * 1.25).sin();
    let cx = (x * freq - t * 0.85).cos();
    (sx * cy + sy * cz + sz * cx) * 0.33333334
}

#[inline(always)]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Computes the 3D target position (tx, ty, tz) for the Chromatic Energy Morph
/// morphing strictly between Circle (Radiant Sphere) and Square (Soft Rounded Square Cushion).
#[inline(always)]
fn evaluate_energy_morph_point(
    nx: f32,
    ny: f32,
    nz: f32,
    time: f32,
    energy: f32,
    mode: u32,
) -> (f32, f32, f32) {
    let speed = match mode {
        1 => 1.35, // listening
        2 => 1.65, // thinking
        3 => 1.50, // speaking
        _ => 1.0,
    };
    let t = time * speed;
    let cycle = t % 10.0;

    // 1. Circle (Pure Radiant Sphere)
    let sph_x = nx * 0.96;
    let sph_y = ny * 0.96;
    let sph_z = nz * 0.96;

    // 2. Square (Axis-aligned Soft Rounded Square Cushion via pi/4 polynomial mapping)
    let sc: f32 = 0.70710677; // cos(pi/4)
    let ss: f32 = 0.70710677; // sin(pi/4)
    let qx = nx * sc - ny * ss;
    let qy = nx * ss + ny * sc;
    let sq_rx = qx * (1.02 - 0.54 * qy * qy);
    let sq_ry = qy * (1.02 - 0.54 * qx * qx);
    let sq_x = sq_rx * sc + sq_ry * ss;
    let sq_y = -sq_rx * ss + sq_ry * sc;
    let sq_z = nz * 0.90;

    let (mut tx, mut ty, mut tz) = if cycle < 5.0 {
        let u = smoothstep(0.5, 4.5, cycle);
        (
            sph_x * (1.0 - u) + sq_x * u,
            sph_y * (1.0 - u) + sq_y * u,
            sph_z * (1.0 - u) + sq_z * u,
        )
    } else {
        let u = smoothstep(5.5, 9.5, cycle);
        (
            sq_x * (1.0 - u) + sph_x * u,
            sq_y * (1.0 - u) + sph_y * u,
            sq_z * (1.0 - u) + sph_z * u,
        )
    };

    // Interactive acoustic wave displacement when the agent is speaking, listening, or thinking
    let wave_freq = match mode {
        1 => 3.2,
        2 => 4.5,
        3 => 2.8,
        _ => 2.0,
    };
    let wave_amp = 0.025 + energy * 0.16;
    let w = gyroid_wave(nx, ny, nz, t * 1.4, wave_freq) * wave_amp;
    let pulse = 1.0 + w + (if mode == 3 { (t * 7.5).sin() * energy * 0.06 } else { 0.0 });

    tx *= pulse;
    ty *= pulse;
    tz *= pulse;

    (tx, ty, tz)
}

#[no_mangle]
pub extern "C" fn step_energy_morph(
    count: usize,
    time: f32,
    dt: f32,
    pointer_x: f32,
    pointer_y: f32,
) {
    step_orb_physics(count, time, dt, 0.12, 0, pointer_x, pointer_y);
}

/// Unified 3D Spring-Damper Physics for both Landing Page & Interactive Agent Voice/Transact Pages.
/// mode: 0 = idle, 1 = listening, 2 = thinking, 3 = speaking
#[no_mangle]
pub extern "C" fn step_orb_physics(
    count: usize,
    time: f32,
    dt: f32,
    energy: f32,
    mode: u32,
    pointer_x: f32,
    pointer_y: f32,
) {
    let n = if count > MAX_VERTICES { MAX_VERTICES } else { count };
    let clamped_dt = dt.clamp(0.001, 0.05);

    let (stiffness, damping) = match mode {
        1 => (30.0, 4.2),
        2 => (36.0, 3.9),
        3 => (34.0, 4.0),
        _ => (24.0, 4.8),
    };

    unsafe {
        for i in 0..n {
            let idx = i * 3;
            let bx = BASE_POS[idx];
            let by = BASE_POS[idx + 1];
            let bz = BASE_POS[idx + 2];

            let len = (bx * bx + by * by + bz * bz).sqrt().max(0.0001);
            let nx = bx / len;
            let ny = by / len;
            let nz = bz / len;

            let (mut tx, mut ty, mut tz) =
                evaluate_energy_morph_point(nx, ny, nz, time, energy, mode);

            // Pointer magnetic pull
            let dx = nx - pointer_x * 0.55;
            let dy = ny - pointer_y * 0.55;
            let dist_sq = dx * dx + dy * dy + (nz - 0.85) * (nz - 0.85);
            let pull = (0.045 / (0.22 + dist_sq)) * (if nz > 0.0 { nz } else { 0.0 });
            tx += nx * pull;
            ty += ny * pull;
            tz += nz * pull;

            let cur_x = OUT_POS[idx];
            let cur_y = OUT_POS[idx + 1];
            let cur_z = OUT_POS[idx + 2];

            let vx = (VEL_X[i] + ((tx - cur_x) * stiffness - VEL_X[i] * damping) * clamped_dt);
            let vy = (VEL_Y[i] + ((ty - cur_y) * stiffness - VEL_Y[i] * damping) * clamped_dt);
            let vz = (VEL_Z[i] + ((tz - cur_z) * stiffness - VEL_Z[i] * damping) * clamped_dt);

            VEL_X[i] = vx;
            VEL_Y[i] = vy;
            VEL_Z[i] = vz;

            OUT_POS[idx] = cur_x + vx * clamped_dt;
            OUT_POS[idx + 1] = cur_y + vy * clamped_dt;
            OUT_POS[idx + 2] = cur_z + vz * clamped_dt;
        }
    }
}
