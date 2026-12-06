//! 60fps Critically-Damped 3D Facial Rig & Elastic Head-Relief Mesh Solver (Rust -> WASM)
//!
//! Drives Three.js WebGL avatar meshes with Memoji-inspired organic 3D head pose (pitch, yaw, roll),
//! pointer gaze tracking, smooth expression morph interpolation, and per-region elastic vertex
//! sculpting (convex 3D head relief, eyebrow lift/furrow, eyelid wink compression, cheek smile puff,
//! and elastic jaw/mouth stretch) with zero heap allocations per frame.

const GRID_X: usize = 33;
const GRID_Y: usize = 33;
const AVATAR_VERT_COUNT: usize = GRID_X * GRID_Y; // 1,089 vertices

// Exported contiguous buffers read directly by Three.js via Float32Array views on WASM memory
static mut AVATAR_POS: [f32; AVATAR_VERT_COUNT * 3] = [0.0; AVATAR_VERT_COUNT * 3];
static mut AVATAR_NORM: [f32; AVATAR_VERT_COUNT * 3] = [0.0; AVATAR_VERT_COUNT * 3];
static mut AVATAR_UV: [f32; AVATAR_VERT_COUNT * 2] = [0.0; AVATAR_VERT_COUNT * 2];

// State output header (16 f32 slots read by Three.js every frame):
// [0] pitch_rad
// [1] yaw_rad
// [2] roll_rad
// [3] offset_x
// [4] offset_y
// [5] scale_xy
// [6] frame_a_idx (integer stored as f32)
// [7] frame_b_idx (integer stored as f32)
// [8] morph_t (0.0..1.0 smooth cubic-hermite blend between frame_a and frame_b)
// [9] brow_lift (-1.0..1.0)
// [10] jaw_open (0.0..1.0)
// [11] smile_puff (0.0..1.0)
// [12] wink_asym (-1.0..1.0)
// [13] specular_shift_x
// [14] specular_shift_y
// [15] pulse_energy
static mut AVATAR_STATE: [f32; 16] = [0.0; 16];

// Internal spring-damper kinematic state (position + velocity)
struct Spring1D {
    val: f32,
    vel: f32,
}

impl Spring1D {
    const fn new(init: f32) -> Self {
        Self { val: init, vel: 0.0 }
    }

    #[inline(always)]
    fn step(&mut self, target: f32, stiffness: f32, damping: f32, dt: f32) -> f32 {
        let force = (target - self.val) * stiffness - self.vel * damping;
        self.vel += force * dt;
        self.val += self.vel * dt;
        self.val
    }
}

struct RigSprings {
    pitch: Spring1D,
    yaw: Spring1D,
    roll: Spring1D,
    pos_x: Spring1D,
    pos_y: Spring1D,
    scale: Spring1D,
    brow: Spring1D,
    jaw: Spring1D,
    smile: Spring1D,
    wink: Spring1D,
    squint: Spring1D,
    morph: Spring1D,
    initialized: bool,
}

static mut RIG: RigSprings = RigSprings {
    pitch: Spring1D::new(0.0),
    yaw: Spring1D::new(0.0),
    roll: Spring1D::new(0.0),
    pos_x: Spring1D::new(0.0),
    pos_y: Spring1D::new(0.0),
    scale: Spring1D::new(1.0),
    brow: Spring1D::new(0.0),
    jaw: Spring1D::new(0.0),
    smile: Spring1D::new(0.0),
    wink: Spring1D::new(0.0),
    squint: Spring1D::new(0.0),
    morph: Spring1D::new(0.0),
    initialized: false,
};

#[inline(always)]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline(always)]
fn gaussian2d(dx: f32, dy: f32, sx: f32, sy: f32) -> f32 {
    let nx = dx / sx;
    let ny = dy / sy;
    (-(nx * nx + ny * ny)).exp()
}

#[no_mangle]
pub extern "C" fn avatar_get_grid_x() -> usize {
    GRID_X
}

#[no_mangle]
pub extern "C" fn avatar_get_grid_y() -> usize {
    GRID_Y
}

#[no_mangle]
pub extern "C" fn avatar_get_pos_ptr() -> *const f32 {
    core::ptr::addr_of!(AVATAR_POS) as *const f32
}

#[no_mangle]
pub extern "C" fn avatar_get_norm_ptr() -> *const f32 {
    core::ptr::addr_of!(AVATAR_NORM) as *const f32
}

#[no_mangle]
pub extern "C" fn avatar_get_uv_ptr() -> *const f32 {
    core::ptr::addr_of!(AVATAR_UV) as *const f32
}

#[no_mangle]
pub extern "C" fn avatar_get_state_ptr() -> *const f32 {
    core::ptr::addr_of!(AVATAR_STATE) as *const f32
}

#[no_mangle]
pub extern "C" fn avatar_reset() {
    unsafe {
        RIG = RigSprings {
            pitch: Spring1D::new(0.0),
            yaw: Spring1D::new(0.0),
            roll: Spring1D::new(0.0),
            pos_x: Spring1D::new(0.0),
            pos_y: Spring1D::new(0.0),
            scale: Spring1D::new(1.0),
            brow: Spring1D::new(0.0),
            jaw: Spring1D::new(0.0),
            smile: Spring1D::new(0.0),
            wink: Spring1D::new(0.0),
            squint: Spring1D::new(0.0),
            morph: Spring1D::new(0.0),
            initialized: true,
        };
        init_uvs();
    }
}

unsafe fn init_uvs() {
    for iy in 0..GRID_Y {
        let v = (iy as f32) / ((GRID_Y - 1) as f32);
        for ix in 0..GRID_X {
            let u = (ix as f32) / ((GRID_X - 1) as f32);
            let idx = (iy * GRID_X + ix) * 2;
            AVATAR_UV[idx] = u;
            AVATAR_UV[idx + 1] = v;
        }
    }
}

/// Evaluates choreographed target pose + facial muscle targets for each preset & normalized cycle phase [0, 1).
/// preset_id:
///   0 = idle / static subtle alive gaze
///   1 = wink_smile
///   2 = blink_chill
///   3 = talk_sing
///   4 = surprised_laugh
///   5 = love_struck
///   6 = cool_vibe
///   7 = mood_swing
///   8 = custom
struct RigTargets {
    pitch: f32,
    yaw: f32,
    roll: f32,
    pos_x: f32,
    pos_y: f32,
    scale: f32,
    brow: f32,
    jaw: f32,
    smile: f32,
    wink: f32,
    squint: f32,
    frame_a: usize,
    frame_b: usize,
    morph_t: f32,
}

#[inline(always)]
fn eval_sequence_phase(
    phase: f32,
    frame_count: usize,
    blend_window: f32,
) -> (usize, usize, f32) {
    let n = if frame_count < 2 { 1 } else { frame_count };
    if n == 1 {
        return (0, 0, 0.0);
    }
    let scaled = phase * (n as f32);
    let idx_a = (scaled.floor() as usize) % n;
    let idx_b = (idx_a + 1) % n;
    let local = scaled - scaled.floor();
    // Hold crisp expression, then glide smoothly across the final `blend_window` of each beat
    let start_blend = (1.0 - blend_window).clamp(0.25, 0.88);
    let morph = smoothstep(start_blend, 1.0, local);
    (idx_a, idx_b, morph)
}

fn evaluate_preset_targets(
    preset_id: u32,
    time: f32,
    speed: f32,
    frame_count: usize,
    pointer_x: f32,
    pointer_y: f32,
) -> RigTargets {
    let sp = speed.clamp(0.4, 2.5);
    let t = time * sp;

    // Organic irrational-harmonic micro-motion (gives Memoji-like continuous living presence)
    let breath = (t * 1.45).sin() * 0.014 + (t * 0.67).cos() * 0.008;
    let drift_yaw = (t * 0.83).sin() * 0.075 + (t * 1.37).cos() * 0.032;
    let drift_pitch = (t * 0.91).cos() * 0.045 + (t * 1.71).sin() * 0.018;
    let drift_roll = (t * 0.61).sin() * 0.036;

    // Gentle magnetic head-turn toward user cursor (Apple Memoji face-follow feel)
    let gaze_yaw = pointer_x.clamp(-1.0, 1.0) * 0.22;
    let gaze_pitch = -pointer_y.clamp(-1.0, 1.0) * 0.16;
    let gaze_roll = -pointer_x.clamp(-1.0, 1.0) * 0.055;

    let mut pitch = drift_pitch + gaze_pitch;
    let mut yaw = drift_yaw + gaze_yaw;
    let mut roll = drift_roll + gaze_roll;
    let pos_x = pointer_x.clamp(-1.0, 1.0) * 0.018 + (t * 0.72).sin() * 0.008;
    let mut pos_y = breath;
    let mut scale = 1.0 + breath * 0.25;

    let mut brow = 0.0_f32;
    let mut jaw = 0.0_f32;
    let mut smile = 0.12_f32;
    let mut wink = 0.0_f32;
    let mut squint = 0.0_f32;

    let cycle_sec = match preset_id {
        1 => 3.2, // wink_smile
        2 => 3.6, // blink_chill
        3 => 2.1, // talk_sing
        4 => 3.4, // surprised_laugh
        5 => 3.0, // love_struck
        6 => 3.3, // cool_vibe
        7 => 3.8, // mood_swing
        8 => 3.0, // custom
        _ => 4.0, // idle
    };

    let phase = ((t / cycle_sec) % 1.0 + 1.0) % 1.0;

    let (frame_a, frame_b, morph_t) = match preset_id {
        // 0: Idle alive gaze (single frame)
        0 => (0, 0, 0.0),

        // 1: Wink & Smile — warm glance -> cheeky tilt + wink -> joyful beam
        1 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.34);
            let wink_beat = smoothstep(0.28, 0.42, phase) * (1.0 - smoothstep(0.58, 0.72, phase));
            let beam_beat = smoothstep(0.64, 0.78, phase) * (1.0 - smoothstep(0.92, 1.0, phase));
            roll += wink_beat * -0.14 + beam_beat * 0.06;
            yaw += wink_beat * 0.11 - beam_beat * 0.06;
            pitch += wink_beat * -0.05 + beam_beat * -0.07;
            wink = wink_beat * 0.95;
            smile = 0.28 + wink_beat * 0.48 + beam_beat * 0.62;
            brow = wink_beat * 0.35 + beam_beat * 0.45;
            scale += beam_beat * 0.028;
            (a, b, m)
        }

        // 2: Natural Blink — calm living gaze with crisp natural blinks & subtle side glance
        2 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.22);
            let blink1 = smoothstep(0.22, 0.27, phase) * (1.0 - smoothstep(0.29, 0.35, phase));
            let glance = smoothstep(0.45, 0.58, phase) * (1.0 - smoothstep(0.76, 0.88, phase));
            let blink2 = smoothstep(0.76, 0.81, phase) * (1.0 - smoothstep(0.83, 0.89, phase));
            let blink_amt = blink1.max(blink2);
            yaw += glance * 0.16;
            pitch += blink_amt * 0.045;
            squint = blink_amt * 0.92;
            brow = glance * 0.24 - blink_amt * 0.15;
            smile = 0.22 + glance * 0.25;
            (a, b, m)
        }

        // 3: Talk & Vibe — lively rhythmic lip-sync jaw elasticity + expressive conversational head gestures
        3 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.42);
            let syllable = ((t * 6.2).sin() * 0.5 + 0.5).powf(1.3);
            let emphasis = (t * 2.4).sin() * 0.5 + 0.5;
            jaw = 0.18 + syllable * 0.72;
            brow = emphasis * 0.52;
            smile = 0.32 + emphasis * 0.35;
            pitch += (t * 3.1).sin() * 0.075 - syllable * 0.03;
            yaw += (t * 1.9).cos() * 0.11;
            roll += (t * 1.55).sin() * 0.075;
            pos_y += syllable * 0.012;
            scale += syllable * 0.016;
            (a, b, m)
        }

        // 4: Shock -> LOL — calm -> head recoils back + eyes/brows pop wide + jaw drops -> bursts laughing!
        4 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.30);
            let shock = smoothstep(0.28, 0.40, phase) * (1.0 - smoothstep(0.58, 0.68, phase));
            let lol = smoothstep(0.64, 0.76, phase) * (1.0 - smoothstep(0.94, 1.0, phase));
            let laugh_chuckle = ((t * 11.0).sin() * 0.5 + 0.5) * lol;
            pitch += shock * -0.14 + lol * 0.08 - laugh_chuckle * 0.05;
            yaw += shock * -0.08 + lol * 0.09;
            roll += shock * 0.06 + lol * -0.10;
            brow = shock * 0.95 + lol * 0.35;
            jaw = shock * 0.88 + lol * (0.45 + laugh_chuckle * 0.42);
            smile = lol * 0.92;
            squint = lol * 0.68;
            pos_y += shock * 0.02 + laugh_chuckle * 0.018;
            scale += shock * 0.048 + lol * 0.032;
            (a, b, m)
        }

        // 5: Heart-Eyes / Starstruck — dreamy tilt forward, swoon & radiant puff
        5 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.38);
            let swoon = smoothstep(0.26, 0.44, phase) * (1.0 - smoothstep(0.84, 0.98, phase));
            let pulse = ((t * 5.2).sin() * 0.5 + 0.5) * swoon;
            roll += (t * 2.1).sin() * 0.11 * swoon;
            pitch += -0.08 * swoon;
            yaw += (t * 1.4).cos() * 0.10 * swoon;
            brow = 0.25 + swoon * 0.55;
            smile = 0.35 + swoon * 0.62;
            jaw = pulse * 0.32;
            scale += swoon * 0.038 + pulse * 0.022;
            (a, b, m)
        }

        // 6: Cool & Sassy — confident chin-up side-angle, asymmetrical brow raise & smooth wink
        6 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.34);
            let smirk = smoothstep(0.0, 0.25, phase) * (1.0 - smoothstep(0.35, 0.5, phase));
            let sassy = smoothstep(0.34, 0.48, phase) * (1.0 - smoothstep(0.66, 0.78, phase));
            yaw += -0.14 * smirk + 0.16 * sassy;
            pitch += -0.07 * smirk + 0.04 * sassy;
            roll += 0.09 * smirk - 0.11 * sassy;
            wink = sassy * 0.85;
            brow = 0.38 * smirk + 0.45 * sassy;
            smile = 0.42 + 0.36 * sassy;
            (a, b, m)
        }

        // 7: Mood Swing — expressive 4-beat dynamic rollercoaster (happy -> shock -> fierce -> wacky)
        7 => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.32);
            let b1 = smoothstep(0.0, 0.12, phase) * (1.0 - smoothstep(0.20, 0.28, phase));
            let b2 = smoothstep(0.24, 0.34, phase) * (1.0 - smoothstep(0.45, 0.53, phase));
            let b3 = smoothstep(0.50, 0.60, phase) * (1.0 - smoothstep(0.70, 0.78, phase));
            let b4 = smoothstep(0.74, 0.84, phase) * (1.0 - smoothstep(0.95, 1.0, phase));
            pitch += -0.05 * b1 - 0.13 * b2 + 0.12 * b3 - 0.06 * b4;
            yaw += 0.10 * b1 - 0.10 * b2 + 0.06 * b3 - 0.14 * b4;
            roll += -0.08 * b1 + 0.09 * b2 - 0.05 * b3 + 0.13 * b4;
            brow = 0.5 * b1 + 0.95 * b2 - 0.85 * b3 + 0.55 * b4;
            jaw = 0.35 * b1 + 0.88 * b2 + 0.15 * b3 + 0.55 * b4;
            smile = 0.85 * b1 + 0.75 * b4;
            wink = 0.8 * b4;
            scale += 0.03 * b2 + 0.025 * b4;
            (a, b, m)
        }

        // 8: Custom user-choreographed frames — smooth organic Memoji presence + graceful frame morphing
        _ => {
            let (a, b, m) = eval_sequence_phase(phase, frame_count, 0.36);
            let beat = (phase * (frame_count.max(2) as f32) * core::f32::consts::TAU).sin() * 0.5 + 0.5;
            pitch += (t * 1.6).sin() * 0.06;
            yaw += (t * 1.15).cos() * 0.12;
            roll += (t * 0.95).sin() * 0.07;
            brow = beat * 0.38;
            jaw = beat * 0.28;
            smile = 0.25 + beat * 0.35;
            scale += beat * 0.018;
            (a, b, m)
        }
    };

    RigTargets {
        pitch,
        yaw,
        roll,
        pos_x,
        pos_y,
        scale,
        brow,
        jaw,
        smile,
        wink,
        squint,
        frame_a,
        frame_b,
        morph_t,
    }
}

/// Steps the Rust critically-damped spring rig and updates the 33x33 3D sculpted head-relief
/// vertex buffer (`AVATAR_POS`), normals (`AVATAR_NORM`), and rig state (`AVATAR_STATE`).
#[no_mangle]
pub extern "C" fn avatar_step(
    time: f32,
    dt: f32,
    preset_id: u32,
    speed: f32,
    frame_count: u32,
    pointer_x: f32,
    pointer_y: f32,
) {
    let clamped_dt = dt.clamp(0.001, 0.04);
    unsafe {
        let rig = &mut *core::ptr::addr_of_mut!(RIG);
        if !rig.initialized {
            avatar_reset();
        }

        let target = evaluate_preset_targets(
            preset_id,
            time,
            speed,
            (frame_count as usize).max(1),
            pointer_x,
            pointer_y,
        );

        // Critically-damped spring integration: crisp yet silky with zero robotic snap
        let pitch = rig.pitch.step(target.pitch, 42.0, 9.8, clamped_dt);
        let yaw = rig.yaw.step(target.yaw, 40.0, 9.4, clamped_dt);
        let roll = rig.roll.step(target.roll, 38.0, 9.2, clamped_dt);
        let pos_x = rig.pos_x.step(target.pos_x, 36.0, 9.0, clamped_dt);
        let pos_y = rig.pos_y.step(target.pos_y, 44.0, 10.0, clamped_dt);
        let scale = rig.scale.step(target.scale, 52.0, 11.2, clamped_dt);

        let brow = rig.brow.step(target.brow, 64.0, 12.2, clamped_dt);
        let jaw = rig.jaw.step(target.jaw, 72.0, 12.8, clamped_dt);
        let smile = rig.smile.step(target.smile, 58.0, 11.8, clamped_dt);
        let wink = rig.wink.step(target.wink, 82.0, 13.5, clamped_dt);
        let squint = rig.squint.step(target.squint, 90.0, 14.2, clamped_dt);

        // Morph value tracks smoothly inside current segment (direct smoothstep avoids wrap-around overshoot)
        let morph_t = target.morph_t.clamp(0.0, 1.0);
        rig.morph.val = morph_t;

        // Write header state for Three.js group transform & GLSL uniforms
        AVATAR_STATE[0] = pitch;
        AVATAR_STATE[1] = yaw;
        AVATAR_STATE[2] = roll;
        AVATAR_STATE[3] = pos_x;
        AVATAR_STATE[4] = pos_y;
        AVATAR_STATE[5] = scale;
        AVATAR_STATE[6] = target.frame_a as f32;
        AVATAR_STATE[7] = target.frame_b as f32;
        AVATAR_STATE[8] = morph_t;
        AVATAR_STATE[9] = brow;
        AVATAR_STATE[10] = jaw;
        AVATAR_STATE[11] = smile;
        AVATAR_STATE[12] = wink;
        AVATAR_STATE[13] = yaw * 1.45;
        AVATAR_STATE[14] = -pitch * 1.35;
        AVATAR_STATE[15] = (jaw.abs() + brow.abs() + wink.abs()).clamp(0.0, 1.5);

        // Compute sculpted 3D convex head-relief vertex positions with elastic facial muscle sculpting
        for iy in 0..GRID_Y {
            let v = (iy as f32) / ((GRID_Y - 1) as f32); // 0 bottom .. 1 top
            let ny = v * 2.0 - 1.0; // -1 .. +1
            for ix in 0..GRID_X {
                let u = (ix as f32) / ((GRID_X - 1) as f32); // 0 left .. 1 right
                let nx = u * 2.0 - 1.0; // -1 .. +1

                // Soft convex ellipsoidal head relief dome (gives true 3D Memoji curvature under rotation)
                let rx = nx * 1.08;
                let ry = (ny - 0.04) * 1.02;
                let r_sq = rx * rx + ry * ry;
                let dome = (1.0 - r_sq).max(0.0).powf(0.68) * 0.28;

                // Subtle nose-bridge / center-face forward relief so turning left/right has vivid 3D depth
                let face_core = gaussian2d(nx, ny - 0.02, 0.42, 0.50) * 0.11;

                // Region masks for elastic facial muscle sculpting
                let brow_mask = gaussian2d(nx, ny - 0.30, 0.46, 0.22);
                let left_eye_mask = gaussian2d(nx + 0.20, ny - 0.14, 0.20, 0.14);
                let right_eye_mask = gaussian2d(nx - 0.20, ny - 0.14, 0.20, 0.14);
                let cheek_l_mask = gaussian2d(nx + 0.26, ny + 0.08, 0.24, 0.20);
                let cheek_r_mask = gaussian2d(nx - 0.26, ny + 0.08, 0.24, 0.20);
                let jaw_mask = gaussian2d(nx, ny + 0.26, 0.36, 0.24);

                // Keep outer canvas edges softly anchored so borders never tear or clip harshly
                let edge_pin = smoothstep(0.0, 0.14, u)
                    * smoothstep(0.0, 0.14, 1.0 - u)
                    * smoothstep(0.0, 0.14, v)
                    * smoothstep(0.0, 0.14, 1.0 - v);

                let mut dx = 0.0_f32;
                let mut dy = 0.0_f32;
                let mut dz = dome + face_core;

                // Eyebrow lift / furrow
                dy += brow * brow_mask * 0.042;
                dz += brow.max(0.0) * brow_mask * 0.025;

                // Cheek smile puff + subtle outward stretch
                let cheek_sum = cheek_l_mask + cheek_r_mask;
                dx += nx * smile * cheek_sum * 0.028;
                dy += smile * cheek_sum * 0.024;
                dz += smile * cheek_sum * 0.042;

                // Cheeky wink asymmetry (left cheek lifts & eye gently squeezes)
                dy += wink * left_eye_mask * -0.026 + wink * cheek_l_mask * 0.032;
                dz += wink * cheek_l_mask * 0.035;

                // Natural blink / laugh eye squint
                let both_eyes = left_eye_mask + right_eye_mask;
                dy += squint * both_eyes * -0.018;

                // Elastic jaw drop / talk / shock / laugh
                dy -= jaw * jaw_mask * 0.048;
                dx -= nx * jaw * jaw_mask * 0.016;
                dz += jaw * jaw_mask * 0.034;

                let idx = (iy * GRID_X + ix) * 3;
                AVATAR_POS[idx] = nx + dx * edge_pin;
                AVATAR_POS[idx + 1] = ny + dy * edge_pin;
                AVATAR_POS[idx + 2] = dz * edge_pin;
            }
        }

        // Recompute smooth 3D surface normals via central finite differences for glossy Memoji studio lighting
        for iy in 0..GRID_Y {
            let y0 = if iy > 0 { iy - 1 } else { 0 };
            let y1 = if iy + 1 < GRID_Y { iy + 1 } else { GRID_Y - 1 };
            for ix in 0..GRID_X {
                let x0 = if ix > 0 { ix - 1 } else { 0 };
                let x1 = if ix + 1 < GRID_X { ix + 1 } else { GRID_X - 1 };

                let il = (iy * GRID_X + x0) * 3;
                let ir = (iy * GRID_X + x1) * 3;
                let id = (y0 * GRID_X + ix) * 3;
                let iu = (y1 * GRID_X + ix) * 3;

                let tx = AVATAR_POS[ir] - AVATAR_POS[il];
                let ty = AVATAR_POS[ir + 1] - AVATAR_POS[il + 1];
                let tz = AVATAR_POS[ir + 2] - AVATAR_POS[il + 2];

                let bx = AVATAR_POS[iu] - AVATAR_POS[id];
                let by = AVATAR_POS[iu + 1] - AVATAR_POS[id + 1];
                let bz = AVATAR_POS[iu + 2] - AVATAR_POS[id + 2];

                // Normal = tangent_x × tangent_y
                let nx = ty * bz - tz * by;
                let ny = tz * bx - tx * bz;
                let nz = tx * by - ty * bx;
                let len = (nx * nx + ny * ny + nz * nz).sqrt().max(0.0001);

                let idx = (iy * GRID_X + ix) * 3;
                AVATAR_NORM[idx] = nx / len;
                AVATAR_NORM[idx + 1] = ny / len;
                AVATAR_NORM[idx + 2] = nz / len;
            }
        }
    }
}
