'use client';

import React, { useId } from 'react';

export interface SolanaLogoProps {
  /** Rendered width in px (aspect ratio is preserved at 397.7 : 311.7) */
  width?: number;
  /** "gradient" = official Solana #00FFA3 -> #DC1FFF gradient; "dark" = monochrome ink */
  variant?: 'gradient' | 'dark' | 'light';
}

/**
 * Official canonical Solana Foundation brand mark SVG (viewBox 0 0 397.7 311.7).
 */
export default function SolanaLogo({ width = 20, variant = 'gradient' }: SolanaLogoProps) {
  const uid = useId().replace(/:/g, '');
  const height = Math.round(width * (311.7 / 397.7));
  const monoFill = variant === 'light' ? '#ffffff' : '#0f1117';

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 397.7 311.7"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      {variant === 'gradient' && (
        <defs>
          <linearGradient
            id={`sol-g1-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="360.8791"
            y1="351.4553"
            x2="141.213"
            y2="-69.2936"
            gradientTransform="matrix(1 0 0 -1 0 314)"
          >
            <stop offset="0" stopColor="#00FFA3" />
            <stop offset="1" stopColor="#DC1FFF" />
          </linearGradient>
          <linearGradient
            id={`sol-g2-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="264.8291"
            y1="401.6014"
            x2="45.163"
            y2="-19.1475"
            gradientTransform="matrix(1 0 0 -1 0 314)"
          >
            <stop offset="0" stopColor="#00FFA3" />
            <stop offset="1" stopColor="#DC1FFF" />
          </linearGradient>
          <linearGradient
            id={`sol-g3-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="312.5484"
            y1="376.688"
            x2="92.8822"
            y2="-44.061"
            gradientTransform="matrix(1 0 0 -1 0 314)"
          >
            <stop offset="0" stopColor="#00FFA3" />
            <stop offset="1" stopColor="#DC1FFF" />
          </linearGradient>
        </defs>
      )}

      <path
        d="M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7z"
        fill={variant === 'gradient' ? `url(#sol-g1-${uid})` : monoFill}
      />
      <path
        d="M64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8z"
        fill={variant === 'gradient' ? `url(#sol-g2-${uid})` : monoFill}
      />
      <path
        d="M333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z"
        fill={variant === 'gradient' ? `url(#sol-g3-${uid})` : monoFill}
      />
    </svg>
  );
}
