/**
 * Pure local barge-in detector & 600ms pre-roll ring buffer (zero Web Audio dependency).
 * Allows the user to interrupt Gemini Live mid-sentence even while Speaker Echo Shield is on,
 * by comparing mic RMS against the expected speaker echo envelope learned adaptively per room.
 */

export const BARGE_IN_ABS_FLOOR = 0.035;
export const BARGE_IN_RATIO = 2.2;
export const BARGE_IN_MARGIN = 0.015;
export const BARGE_IN_CONSECUTIVE_FRAMES = 3;
export const BARGE_IN_COUPLING_MIN = 0.15;
export const BARGE_IN_COUPLING_MAX = 1.6;
export const BARGE_IN_COUPLING_INITIAL = 0.55;
export const BARGE_IN_COUPLING_ALPHA = 0.08;
export const BARGE_IN_PREROLL_MAX_FRAMES = 6; // 6 x ~100ms = 600ms pre-roll

export interface PlaybackEnvelopeChunk {
  startMs: number;
  endMs: number;
  rms: number;
}

/**
 * Tracks scheduled AI 24kHz audio chunks and estimates playback loudness at any wall-clock instant.
 */
export class PlaybackEnvelope {
  private readonly chunks: PlaybackEnvelopeChunk[] = [];
  private readonly maxChunks = 64;

  recordChunk(startMs: number, endMs: number, rms: number): void {
    const safeRms = Math.max(0, Number.isFinite(rms) ? rms : 0);
    const safeEnd = Math.max(startMs, endMs);
    this.chunks.push({ startMs, endMs: safeEnd, rms: safeRms });
    if (this.chunks.length > this.maxChunks) {
      this.chunks.shift();
    }
  }

  /**
   * Returns the max RMS of any chunk active at `atMs - hardwareLatencyMs` (with a small 80ms reverb tail).
   */
  expectedPlaybackRms(atMs: number, hardwareLatencyMs = 0): number {
    const acousticMs = atMs - Math.max(0, hardwareLatencyMs);
    let maxRms = 0;
    for (let i = this.chunks.length - 1; i >= 0; i -= 1) {
      const c = this.chunks[i]!;
      if (acousticMs >= c.startMs - 30 && acousticMs <= c.endMs + 120) {
        if (c.rms > maxRms) maxRms = c.rms;
      }
    }
    return maxRms;
  }

  pruneBefore(cutoffMs: number): void {
    while (this.chunks.length > 0 && this.chunks[0]!.endMs + 500 < cutoffMs) {
      this.chunks.shift();
    }
  }

  clear(): void {
    this.chunks.length = 0;
  }
}

/**
 * Fixed-capacity ring buffer storing the last N suppressed mic PCM frames (base64 strings)
 * so the user's opening words ("no wait…") are delivered right after a barge-in triggers.
 */
export class PreRollBuffer {
  private readonly frames: string[] = [];
  private readonly maxFrames: number;

  constructor(maxFrames = BARGE_IN_PREROLL_MAX_FRAMES) {
    this.maxFrames = Math.max(1, maxFrames);
  }

  push(base64Pcm: string): void {
    if (!base64Pcm) return;
    this.frames.push(base64Pcm);
    if (this.frames.length > this.maxFrames) {
      this.frames.shift();
    }
  }

  drain(): string[] {
    const out = [...this.frames];
    this.frames.length = 0;
    return out;
  }

  clear(): void {
    this.frames.length = 0;
  }

  get length(): number {
    return this.frames.length;
  }
}

export interface BargeInFrameInput {
  nowMs: number;
  micRms: number;
  hardwareLatencyMs?: number;
}

export interface BargeInFrameResult {
  trigger: boolean;
  consecutiveHits: number;
  expectedEcho: number;
  threshold: number;
  echoCoupling: number;
}

export interface BargeInDetectorOptions {
  absFloor?: number;
  ratio?: number;
  margin?: number;
  consecutiveFrames?: number;
  couplingInitial?: number;
  couplingMin?: number;
  couplingMax?: number;
  couplingAlpha?: number;
}

/**
 * Adaptive local barge-in detector.
 * Learns room speaker-to-mic coupling during non-speech playback frames and fires
 * when `micRms` exceeds `max(absFloor, expectedEcho * ratio + margin)` for N consecutive frames.
 */
export class LocalBargeInDetector {
  readonly envelope: PlaybackEnvelope;
  readonly preRoll: PreRollBuffer;

  private readonly absFloor: number;
  private readonly ratio: number;
  private readonly margin: number;
  private readonly consecutiveFrames: number;
  private readonly couplingMin: number;
  private readonly couplingMax: number;
  private readonly couplingAlpha: number;
  private echoCoupling: number;
  private consecutiveHits = 0;

  constructor(opts: BargeInDetectorOptions = {}) {
    this.envelope = new PlaybackEnvelope();
    this.preRoll = new PreRollBuffer();
    this.absFloor = opts.absFloor ?? BARGE_IN_ABS_FLOOR;
    this.ratio = opts.ratio ?? BARGE_IN_RATIO;
    this.margin = opts.margin ?? BARGE_IN_MARGIN;
    this.consecutiveFrames = opts.consecutiveFrames ?? BARGE_IN_CONSECUTIVE_FRAMES;
    this.couplingMin = opts.couplingMin ?? BARGE_IN_COUPLING_MIN;
    this.couplingMax = opts.couplingMax ?? BARGE_IN_COUPLING_MAX;
    this.couplingAlpha = opts.couplingAlpha ?? BARGE_IN_COUPLING_ALPHA;
    this.echoCoupling = opts.couplingInitial ?? BARGE_IN_COUPLING_INITIAL;
  }

  get currentCoupling(): number {
    return this.echoCoupling;
  }

  resetStreak(): void {
    this.consecutiveHits = 0;
  }

  resetAll(): void {
    this.consecutiveHits = 0;
    this.envelope.clear();
    this.preRoll.clear();
  }

  evaluateFrame(input: BargeInFrameInput): BargeInFrameResult {
    const micRms = Math.max(0, Number.isFinite(input.micRms) ? input.micRms : 0);
    const playbackRms = this.envelope.expectedPlaybackRms(
      input.nowMs,
      input.hardwareLatencyMs ?? 0
    );
    const expectedEcho = playbackRms * this.echoCoupling;
    const threshold = Math.max(this.absFloor, expectedEcho * this.ratio + this.margin);

    if (micRms >= this.absFloor && micRms >= expectedEcho * this.ratio + this.margin) {
      this.consecutiveHits += 1;
      const trigger = this.consecutiveHits >= this.consecutiveFrames;
      if (trigger) {
        this.consecutiveHits = 0;
      }
      return {
        trigger,
        consecutiveHits: this.consecutiveHits,
        expectedEcho,
        threshold,
        echoCoupling: this.echoCoupling,
      };
    }

    this.consecutiveHits = 0;

    // Slow EMA adaptation of room speaker->mic coupling on clean echo-only playback frames
    if (playbackRms >= 0.015 && micRms > 0.001) {
      const sample = Math.min(
        this.couplingMax,
        Math.max(this.couplingMin, micRms / playbackRms)
      );
      this.echoCoupling =
        this.echoCoupling * (1 - this.couplingAlpha) + sample * this.couplingAlpha;
    }

    return {
      trigger: false,
      consecutiveHits: 0,
      expectedEcho,
      threshold,
      echoCoupling: this.echoCoupling,
    };
  }
}
