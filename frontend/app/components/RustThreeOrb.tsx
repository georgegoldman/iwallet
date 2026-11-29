'use client';

import React from 'react';
import LandingEnergyMorph from './LandingEnergyMorph';
import VoiceBarcodeWave from './VoiceBarcodeWave';

export interface RustThreeOrbProps {
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  audioLevel?: number;
  audioLevelRef?: React.RefObject<number>;
  size?: number;
  compact?: boolean;
  paused?: boolean;
  /** When true, keeps the 3D sphere continuously visible & animated across all voice states. */
  keepSphereVisible?: boolean;
  onClick?: () => void;
}

export default function RustThreeOrb({
  aiState,
  audioLevel = 0,
  audioLevelRef,
  size = 240,
  compact = false,
  paused = false,
  keepSphereVisible = false,
  onClick,
}: RustThreeOrbProps) {
  const isVoiceWave = !keepSphereVisible && (aiState === 'listening' || aiState === 'speaking');
  const displaySize = compact ? Math.round(size * 0.68) : size;
  const scale = compact ? 0.68 : 1;

  return (
    <div
      style={{
        width: displaySize,
        height: displaySize,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        flexShrink: 0,
        transition: 'width 0.2s ease, height 0.2s ease',
      }}
    >
      <div
        style={{
          display: isVoiceWave ? 'none' : 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: `scale(${scale})`,
          transformOrigin: 'center center',
          transition: 'transform 0.2s ease',
        }}
      >
        <LandingEnergyMorph
          size={size}
          aiState={aiState}
          audioLevel={audioLevel}
          audioLevelRef={audioLevelRef}
          paused={isVoiceWave || paused}
          onClick={onClick}
        />
      </div>

      {isVoiceWave && (
        <div
          onClick={onClick}
          style={{
            width: displaySize,
            height: displaySize,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: onClick ? 'pointer' : 'default',
            position: 'relative',
          }}
        >
          <VoiceBarcodeWave
            mode={aiState}
            width={Math.round(displaySize * 1.05)}
            height={Math.round(displaySize * 0.52)}
          />
        </div>
      )}
    </div>
  );
}
