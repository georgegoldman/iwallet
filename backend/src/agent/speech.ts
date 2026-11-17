import { spawn } from 'node:child_process';
import { sanitizeForSpeech } from './receipts.js';

/**
 * Speak text aloud on the host Linux system using `spd-say` (non-blocking)
 */
export function speakSystemTts(text: string) {
  try {
    const cleanText = sanitizeForSpeech(text).slice(0, 500);
    if (!cleanText) return;
    const child = spawn('spd-say', ['--cancel', cleanText], {
      stdio: 'ignore',
      detached: true,
    });
    // Prevent unhandled 'error' event (ENOENT) on headless Linux containers without spd-say.
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore if spd-say is unavailable
  }
}
