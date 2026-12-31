import type React from 'react';

/**
 * Shared mobile-first numeric input props that reliably trigger the native 3x4
 * phone/decimal keypad (`UIKeyboardTypeDecimalPad` on iOS Safari/Chrome and
 * numeric pad on Android) instead of the full QWERTY/symbols keyboard.
 *
 * Note: `type="text"` is intentional — `type="number"` overrides `inputMode` on
 * iOS WebKit and opens the full symbol/text keyboard.
 */
export const DECIMAL_AMOUNT_INPUT_PROPS = {
  type: 'text' as const,
  inputMode: 'decimal' as const,
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
  enterKeyHint: 'done' as const,
};

/**
 * Native 3x4 phone digit keypad (`UIKeyboardTypeNumberPad` on iOS, digits only).
 */
export const INTEGER_AMOUNT_INPUT_PROPS = {
  type: 'text' as const,
  inputMode: 'numeric' as const,
  pattern: '[0-9]*',
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
  enterKeyHint: 'done' as const,
};

/**
 * Strips every non-numeric character from an amount input while allowing at most
 * one decimal point (converting locale commas like `1,5` into `1.5`).
 */
export function sanitizeDecimalAmountInput(raw: string): string {
  const cleaned = raw.replace(/,/g, '.').replace(/[^0-9.]/g, '');
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) return cleaned;
  return cleaned.slice(0, dotIdx + 1) + cleaned.slice(dotIdx + 1).replace(/\./g, '');
}

/**
 * Strips every non-digit character for whole-number inputs.
 */
export function sanitizeIntegerInput(raw: string): string {
  return raw.replace(/\D+/g, '');
}

/**
 * Prevents typing letters or symbols (including `e`, `E`, `+`, `-`) on hardware
 * keyboards while keeping navigation, clipboard shortcuts, digits, and a single
 * decimal point working naturally.
 */
export function blockNonDecimalKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key;
  if (key.length > 1) return; // Backspace, Delete, Arrow*, Tab, Enter, Home, End
  if (key >= '0' && key <= '9') return;
  if (key === '.' || key === ',') {
    const val = e.currentTarget.value || '';
    if (!val.includes('.')) return;
  }
  e.preventDefault();
}

export function blockNonIntegerKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key;
  if (key.length > 1) return;
  if (key >= '0' && key <= '9') return;
  e.preventDefault();
}

/**
 * Rounds a cross-chain deposit or remaining shortfall amount UP to at most 3
 * decimal places (`>= 0.01`, e.g. 0.525414 -> 0.526, 0.472873 -> 0.473) so
 * payers never mistype 6-decimal dust and fees/charges are always covered.
 * For tiny high-price fractions (`< 0.01`, e.g. BTC/ETH), keeps 3 significant
 * digits rounded UP so small payments aren't inflated.
 */
export function ceilCleanDepositAmount(rawAmount: number | string, maxDecimals = 6): string {
  const num = typeof rawAmount === 'number' ? rawAmount : Number(String(rawAmount || '').trim());
  if (!Number.isFinite(num) || num <= 0) return '0';
  const decCap = Math.max(0, Math.min(8, Math.trunc(maxDecimals)));
  let decimals = Math.min(3, decCap);
  if (num < 0.01) {
    const exp = Math.floor(Math.log10(num));
    decimals = Math.min(decCap, Math.max(3, 2 - exp));
  }
  const factor = 10 ** decimals;
  const ceiled = Math.ceil(num * factor - 1e-9) / factor;
  return ceiled.toFixed(decimals).replace(/\.?0+$/, '');
}
