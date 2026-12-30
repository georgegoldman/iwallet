'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  buildCoinCalibrationScale,
  calibrationRatioToValue,
  clampBudgetIncrease,
  formatCalibrationTickLabel,
  valueToCalibrationRatio,
} from '../lib/budgetCalibration';

interface BudgetCalibrationFaderProps {
  value: number;
  unitLabel?: string;
  hasDedicatedPolicy?: boolean;
  currentCapSui: number;
  amountSpentSui: number;
  remainingSui: number;
  vaultSuiBalance: number;
  allowDecrease?: boolean;
  isExpired?: boolean;
  disabled?: boolean;
  onChange: (nextVal: number) => void;
}

const TOTAL_SEGMENTS = 28;

function formatCoinReadout(val: number): string {
  if (!Number.isFinite(val)) return '0.00';
  if (val >= 1000) return Math.round(val).toLocaleString('en-US');
  if (val >= 100 && Number.isInteger(val)) return val.toLocaleString('en-US');
  return val.toFixed(2);
}

export default function BudgetCalibrationFader({
  value,
  unitLabel = 'SUI',
  hasDedicatedPolicy = true,
  currentCapSui,
  amountSpentSui,
  remainingSui,
  vaultSuiBalance,
  allowDecrease = false,
  isExpired = false,
  disabled = false,
  onChange,
}: BudgetCalibrationFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const sym = (unitLabel || 'SUI').trim().toUpperCase();
  const isSui = sym === 'SUI';
  const isSol = sym === 'SOL';

  const scale = useMemo(
    () =>
      buildCoinCalibrationScale({
        symbol: sym,
        currentCap: currentCapSui,
        hasDedicatedPolicy,
        vaultBalance: vaultSuiBalance,
        allowDecrease,
      }),
    [sym, currentCapSui, hasDedicatedPolicy, vaultSuiBalance, allowDecrease]
  );

  const safeValue = useMemo(
    () => clampBudgetIncrease(value, scale.floorSui, scale.maxSui),
    [value, scale.floorSui, scale.maxSui]
  );

  const fillRatio = useMemo(
    () => valueToCalibrationRatio(safeValue, scale.ticks),
    [safeValue, scale.ticks]
  );

  const floorRatio = useMemo(
    () =>
      valueToCalibrationRatio(
        hasDedicatedPolicy && currentCapSui > 0 ? currentCapSui : scale.minSui,
        scale.ticks
      ),
    [hasDedicatedPolicy, currentCapSui, scale.minSui, scale.ticks]
  );

  const updateFromClientY = useCallback(
    (clientY: number) => {
      const el = trackRef.current;
      if (!el || disabled) return;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratioFromBottom = 1 - (clientY - rect.top) / rect.height;
      const nextVal = calibrationRatioToValue(ratioFromBottom, scale.ticks, scale.floorSui);
      onChange(nextVal);
    },
    [disabled, onChange, scale.floorSui, scale.ticks]
  );

  const stepAmount = isSol
    ? safeValue >= 5
      ? 0.5
      : safeValue >= 1
      ? 0.1
      : safeValue >= 0.1
      ? 0.05
      : 0.01
    : safeValue >= 10000
      ? 500
      : safeValue >= 1000
      ? 50
      : safeValue >= 100
      ? 10
      : safeValue >= 25
      ? 1
      : safeValue >= 5
      ? 0.5
      : 0.25;
  const deltaAboveCap = hasDedicatedPolicy ? Math.max(0, safeValue - currentCapSui) : safeValue;
  const maxEditableLimit = isSui ? 100_000 : isSol ? 10_000 : Math.max(10_000_000, scale.maxSui);

  const handleNudge = (delta: number) => {
    if (disabled) return;
    const next = clampBudgetIncrease(
      Number((safeValue + delta).toFixed(4)),
      scale.floorSui,
      maxEditableLimit
    );
    onChange(next);
  };

  const quickPresets = useMemo(() => {
    if (isSol) {
      const solCandidates = [
        0.02,
        0.05,
        0.1,
        0.25,
        0.5,
        1,
        ...(vaultSuiBalance > scale.floorSui
          ? [Number(Math.min(scale.maxSui, vaultSuiBalance).toFixed(2))]
          : []),
      ];
      return Array.from(new Set(solCandidates))
        .filter((v) => v >= scale.floorSui && v <= scale.maxSui)
        .slice(0, 5);
    }
    const isNonSui = !isSui;
    const deltas = isNonSui
      ? currentCapSui >= 1000
        ? [500, 1000, 5000]
        : [10, 50, 100]
      : [1, 5, 10];
    const candidates = hasDedicatedPolicy
      ? [
          ...deltas.map((d) => Number((currentCapSui + d).toFixed(2))),
          ...(vaultSuiBalance > scale.floorSui
            ? [Number(Math.min(scale.maxSui, vaultSuiBalance).toFixed(2))]
            : []),
        ]
      : [
          scale.ticks[Math.min(1, scale.ticks.length - 1)],
          scale.ticks[Math.min(2, scale.ticks.length - 1)],
          scale.ticks[Math.min(3, scale.ticks.length - 1)],
          ...(vaultSuiBalance > scale.floorSui
            ? [Number(Math.min(scale.maxSui, vaultSuiBalance).toFixed(2))]
            : []),
        ];
    return Array.from(new Set(candidates)).filter(
      (v) => v >= scale.floorSui && v <= scale.maxSui
    );
  }, [
    isSui,
    isSol,
    currentCapSui,
    hasDedicatedPolicy,
    scale.floorSui,
    scale.maxSui,
    scale.ticks,
    vaultSuiBalance,
  ]);

  return (
    <div
      style={{
        display: 'flex',
        gap: 16,
        alignItems: 'stretch',
        flexWrap: 'wrap',
      }}
    >
      {/* Left: Vertical Progressive Volume Bar + Adjacent Calibration Ruler */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          flex: '0 1 auto',
          margin: '0 auto',
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 16,
          padding: '14px 14px 14px 12px',
          userSelect: 'none',
        }}
      >
        {/* Interactive Vertical Volume Track */}
        <div
          ref={trackRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={`Spending budget limit calibration fader in ${sym}`}
          aria-orientation="vertical"
          aria-valuemin={scale.floorSui}
          aria-valuemax={scale.maxSui}
          aria-valuenow={safeValue}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
              e.preventDefault();
              handleNudge(stepAmount);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
              e.preventDefault();
              handleNudge(-stepAmount);
            } else if (e.key === 'PageUp') {
              e.preventDefault();
              handleNudge(stepAmount * 4);
            } else if (e.key === 'PageDown') {
              e.preventDefault();
              handleNudge(-stepAmount * 4);
            }
          }}
          onPointerDown={(e) => {
            if (disabled) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            updateFromClientY(e.clientY);
          }}
          onPointerMove={(e) => {
            if (!dragging || disabled) return;
            updateFromClientY(e.clientY);
          }}
          onPointerUp={(e) => {
            if (dragging) {
              setDragging(false);
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={() => setDragging(false)}
          style={{
            position: 'relative',
            width: 58,
            height: 224,
            borderRadius: 14,
            background: 'var(--hig-surface)',
            border: dragging
              ? '1.5px solid var(--hig-tint)'
              : '1px solid var(--hig-separator-opaque)',
            boxShadow: dragging
              ? '0 0 0 3px var(--hig-tint-soft), var(--hig-shadow-sm)'
              : 'inset 0 1px 3px rgba(0, 0, 0, 0.08)',
            padding: '6px 7px',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column-reverse',
            justifyContent: 'space-between',
            cursor: disabled ? 'not-allowed' : dragging ? 'grabbing' : 'ns-resize',
            touchAction: 'none',
            outline: 'none',
          }}
        >
          {/* Segmented Progressive LED Bars */}
          {Array.from({ length: TOTAL_SEGMENTS }, (_, idx) => {
            const segRatio = (idx + 0.5) / TOTAL_SEGMENTS;
            const isLit = segRatio <= fillRatio + 0.002;
            const isAboveCurrentCap = segRatio > floorRatio;
            const isHighZone = segRatio > 0.72;
            const litColor = isHighZone
              ? 'var(--hig-orange)'
              : isAboveCurrentCap
              ? 'var(--hig-tint)'
              : 'var(--hig-tint)';
            return (
              <div
                key={idx}
                style={{
                  width: '100%',
                  height: 4.5,
                  borderRadius: 2,
                  background: isLit ? litColor : 'var(--hig-fill-secondary)',
                  opacity: isLit ? (isAboveCurrentCap ? 1 : 0.72) : 1,
                  transition: dragging ? 'none' : 'background 0.14s ease, opacity 0.14s ease',
                  pointerEvents: 'none',
                }}
              />
            );
          })}

          {/* Baseline Floor Marker for Current On-Chain Cap */}
          {hasDedicatedPolicy && currentCapSui > 0 && (
            <div
              title={`Current on-chain cap: ${formatCoinReadout(currentCapSui)} ${sym}`}
              style={{
                position: 'absolute',
                left: -3,
                right: -3,
                bottom: `${Math.max(0, Math.min(100, floorRatio * 100))}%`,
                borderTop: '1.5px dashed var(--hig-tint)',
                pointerEvents: 'none',
              }}
            />
          )}

          {/* Draggable Volume Button Thumb */}
          <div
            style={{
              position: 'absolute',
              left: 3,
              right: 3,
              bottom: `calc(${Math.max(2, Math.min(98, fillRatio * 100))}% - 9px)`,
              height: 18,
              borderRadius: 9,
              background: 'var(--hig-surface)',
              border: '1.5px solid var(--hig-tint)',
              boxShadow: 'var(--hig-shadow-sm)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              transition: dragging ? 'none' : 'bottom 0.12s ease-out',
            }}
          >
            <span
              style={{
                width: 22,
                height: 2.5,
                borderRadius: 2,
                background: 'var(--hig-tint)',
              }}
            />
          </div>
        </div>

        {/* Calibrated Scale Ruler Next to Volume Bar */}
        <div
          style={{
            position: 'relative',
            width: 56,
            height: 224,
            fontSize: 10,
            fontFamily: 'var(--iw-font-mono)',
          }}
        >
          {/* Minor midpoint calibration dashes */}
          {scale.ticks.slice(0, -1).map((t, i) => {
            const midRatio = (i + 0.5) / (scale.ticks.length - 1);
            return (
              <div
                key={`minor-${t}`}
                style={{
                  position: 'absolute',
                  left: 0,
                  bottom: `${midRatio * 100}%`,
                  width: 5,
                  borderTop: '1px solid var(--hig-separator-opaque)',
                  pointerEvents: 'none',
                }}
              />
            );
          })}

          {/* Major clickable calibrated tick marks + labels */}
          {scale.ticks.map((tick, idx) => {
            const r = idx / (scale.ticks.length - 1);
            const isBelowFloor = tick < scale.floorSui;
            const isSelected = Math.abs(safeValue - tick) < 0.001;
            const isCurrentCap =
              hasDedicatedPolicy && currentCapSui > 0 && Math.abs(currentCapSui - tick) < 0.001;
            return (
              <button
                key={`tick-${tick}`}
                type="button"
                disabled={disabled || isBelowFloor}
                onClick={() => {
                  if (!disabled && !isBelowFloor) onChange(tick);
                }}
                title={
                  isBelowFloor
                    ? `Below current cap (${formatCoinReadout(currentCapSui)} ${sym})`
                    : `Set ${sym} budget limit to ${formatCoinReadout(tick)} ${sym}`
                }
                style={{
                  position: 'absolute',
                  left: 0,
                  bottom: `${r * 100}%`,
                  transform: 'translateY(50%)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  background: 'none',
                  border: 'none',
                  padding: '1px 0',
                  cursor: disabled || isBelowFloor ? 'default' : 'pointer',
                  color: isSelected
                    ? 'var(--hig-tint)'
                    : isCurrentCap
                    ? 'var(--hig-label)'
                    : isBelowFloor
                    ? 'var(--hig-label-tertiary)'
                    : 'var(--hig-label-secondary)',
                  opacity: isBelowFloor ? 0.45 : 1,
                  fontWeight: isSelected || isCurrentCap ? 700 : 500,
                  fontFamily: 'var(--iw-font-mono)',
                  fontSize: 10,
                }}
              >
                <span
                  style={{
                    width: isSelected ? 11 : 8,
                    height: 1.5,
                    background: isSelected
                      ? 'var(--hig-tint)'
                      : isCurrentCap
                      ? 'var(--hig-label)'
                      : isBelowFloor
                      ? 'var(--hig-separator)'
                      : 'var(--hig-separator-opaque)',
                    display: 'inline-block',
                  }}
                />
                <span>{formatCalibrationTickLabel(tick)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Live Calibration Readout, Fine Adjustment & Presets */}
      <div
        style={{
          flex: '1 1 210px',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 12,
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontSize: 10.5, color: 'var(--hig-label-secondary)', fontWeight: 600 }}>
              Target {sym} Limit
            </span>
            {hasDedicatedPolicy ? (
              deltaAboveCap > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    fontFamily: 'var(--iw-font-mono)',
                    fontWeight: 700,
                    color: 'var(--hig-green)',
                    background: 'var(--hig-green-soft)',
                    border: '1px solid var(--hig-green-border)',
                    borderRadius: 999,
                    padding: '1px 7px',
                  }}
                >
                  +{formatCoinReadout(deltaAboveCap)} {sym}
                </span>
              )
            ) : (
              <span
                style={{
                  fontSize: 9.5,
                  fontFamily: 'var(--iw-font-mono)',
                  fontWeight: 700,
                  color: 'var(--hig-tint)',
                  background: 'var(--hig-tint-soft)',
                  border: '1px solid var(--hig-tint-border)',
                  borderRadius: 999,
                  padding: '1px 7px',
                }}
              >
                New Dedicated Cap
              </span>
            )}
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--iw-font-mono)', color: 'var(--hig-label)', fontVariantNumeric: 'tabular-nums' }}>
            {formatCoinReadout(safeValue)} <span style={{ fontSize: 13, color: 'var(--hig-tint)' }}>{sym}</span>
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--hig-label-secondary)', lineHeight: 1.4 }}>
            {hasDedicatedPolicy ? (
              <>
                Current limit: <code>{formatCoinReadout(currentCapSui)} {sym}</code> • Used:{' '}
                <code>{formatCoinReadout(amountSpentSui)}</code> • Left:{' '}
                <code style={{ color: remainingSui <= 0.1 ? 'var(--hig-red)' : 'var(--hig-tint)' }}>
                  {formatCoinReadout(remainingSui)} {sym}
                </code>
                {isExpired ? ' (Expired)' : ''}
              </>
            ) : (
              <>Set a custom {sym} spending limit below.</>
            )}
          </div>
        </div>

        {/* Fine Calibration Controls (- / Exact Input / +) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            disabled={disabled || safeValue <= scale.floorSui}
            onClick={() => handleNudge(-stepAmount)}
            style={{
              width: 34,
              height: 36,
              borderRadius: 10,
              border: '1px solid var(--hig-separator)',
              background: 'var(--hig-surface-secondary)',
              color: 'var(--hig-label)',
              fontSize: 15,
              fontWeight: 600,
              cursor: disabled || safeValue <= scale.floorSui ? 'not-allowed' : 'pointer',
              opacity: disabled || safeValue <= scale.floorSui ? 0.45 : 1,
            }}
            title={`Decrease by ${stepAmount} ${sym} (min ${scale.floorSui} ${sym})`}
          >
            −
          </button>
          <div style={{ position: 'relative', flex: 1 }}>
            <input
              type="number"
              min={scale.floorSui}
              max={maxEditableLimit}
              step={safeValue >= 100 ? '1' : '0.1'}
              disabled={disabled}
              value={safeValue}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  onChange(clampBudgetIncrease(parsed, scale.floorSui, maxEditableLimit));
                }
              }}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-separator-opaque)',
                borderRadius: 10,
                padding: '7px 54px 7px 10px',
                color: 'var(--hig-label)',
                fontFamily: 'var(--iw-font-mono)',
                fontSize: 12.5,
                fontWeight: 700,
                outline: 'none',
              }}
            />
            <span
              style={{
                position: 'absolute',
                right: 9,
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: 10.5,
                color: 'var(--hig-label-secondary)',
                fontFamily: 'var(--iw-font-mono)',
                pointerEvents: 'none',
              }}
            >
              {sym}
            </span>
          </div>
          <button
            type="button"
            disabled={disabled || safeValue >= maxEditableLimit}
            onClick={() => handleNudge(stepAmount)}
            style={{
              width: 34,
              height: 36,
              borderRadius: 10,
              border: '1px solid var(--hig-separator)',
              background: 'var(--hig-surface-secondary)',
              color: 'var(--hig-label)',
              fontSize: 15,
              fontWeight: 600,
              cursor: disabled || safeValue >= maxEditableLimit ? 'not-allowed' : 'pointer',
              opacity: disabled || safeValue >= maxEditableLimit ? 0.45 : 1,
            }}
            title={`Increase by ${stepAmount} ${sym}`}
          >
            +
          </button>
        </div>

        {/* Quick Calibration Increase Presets */}
        {quickPresets.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {quickPresets.map((preset) => {
              const isVaultMatch =
                vaultSuiBalance > scale.floorSui &&
                Math.abs(preset - Number(Math.min(scale.maxSui, vaultSuiBalance).toFixed(2))) < 0.001;
              const isActive = Math.abs(safeValue - preset) < 0.001;
              return (
                <button
                  key={`preset-${preset}`}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(preset)}
                  style={{
                    background: isActive
                      ? 'var(--hig-green-soft)'
                      : 'var(--hig-fill-tertiary)',
                    border: isActive
                      ? '1px solid var(--hig-green-border)'
                      : '1px solid var(--hig-separator)',
                    color: isActive ? 'var(--hig-green)' : 'var(--hig-label)',
                    borderRadius: 8,
                    padding: '4px 9px',
                    fontSize: 10.5,
                    fontFamily: 'var(--iw-font-mono)',
                    fontWeight: 600,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isVaultMatch
                    ? `Vault (${formatCalibrationTickLabel(preset)} ${sym})`
                    : `${formatCalibrationTickLabel(preset)} ${sym}`}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ fontSize: 10.5, color: 'var(--hig-label-secondary)', lineHeight: 1.4 }}>
          Slide the bar up to set a{' '}
          <strong style={{ color: 'var(--hig-label)' }}>
            {formatCoinReadout(safeValue)} {sym}
          </strong>{' '}
          spending limit for your assistant.
        </div>
      </div>
    </div>
  );
}
