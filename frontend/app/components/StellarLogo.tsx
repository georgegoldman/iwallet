'use client';

import React, { useState } from 'react';
import { useStudioTheme } from '../providers';

const STELLAR_OFFICIAL_ICON_URL =
  'https://cdn.jsdelivr.net/gh/0xa3k5/web3icons@main/packages/core/src/svgs/networks/background/stellar.svg';

export interface StellarLogoProps {
  /** Rendered diameter/width in px */
  size?: number;
  /**
   * "brand" (default) = official international circular Stellar network icon;
   * "dark" = monochrome Stellar #0F0F0F ink; "light" = pure #FFFFFF.
   */
  variant?: 'brand' | 'dark' | 'light';
}

/**
 * Official international Stellar network icon (`@web3icons/core` full-bleed circular SVG
 * for brand mode, with exact Stellar Development Foundation vector mark fallback and monochrome variants).
 */
export default function StellarLogo({ size = 18, variant = 'brand' }: StellarLogoProps) {
  const { theme } = useStudioTheme();
  const [imgFailed, setImgFailed] = useState(false);

  if (variant === 'brand' && !imgFailed) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          background: '#0F172A',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={STELLAR_OFFICIAL_ICON_URL}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      </span>
    );
  }

  const height = Math.round(size * (26 / 31.32));
  const fill =
    variant === 'dark'
      ? '#0F0F0F'
      : variant === 'light'
        ? '#FFFFFF'
        : theme.isDark
          ? '#FFFFFF'
          : '#0F0F0F';

  return (
    <svg
      width={size}
      height={height}
      viewBox="0 0 31.32 26"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <path
        fill={fill}
        fillRule="evenodd"
        clipRule="evenodd"
        d="M26.8975 3.39946L23.1266 5.28446L4.91708 14.3845C4.8555 13.9237 4.82452 13.4595 4.82433 12.9948C4.82682 11.1406 5.32299 9.31916 6.2637 7.71099C7.20441 6.10282 8.55702 4.76368 10.1875 3.82621C11.8181 2.88874 13.6699 2.38547 15.5597 2.36626C17.4494 2.34704 19.3115 2.81255 20.9615 3.71666L23.1199 2.63766L23.4419 2.47646C21.4646 1.06842 19.1291 0.224162 16.6934 0.0370048C14.2577 -0.150153 11.8166 0.327075 9.64006 1.41594C7.46349 2.50481 5.63616 4.16292 4.36001 6.20702C3.08386 8.25111 2.4086 10.6016 2.40885 12.9987C2.40885 13.3297 2.42166 13.6595 2.44728 13.988C2.48315 14.4531 2.37801 14.9183 2.14507 15.3249C1.91213 15.7316 1.5618 16.0616 1.13818 16.2734L0 16.8428V19.4987L3.35093 17.823L4.4361 17.2796L5.50538 16.7453L24.702 7.14866L26.8591 6.07096L31.3177 3.84146V1.18686L26.8975 3.39946ZM31.3177 6.49985L6.59585 18.8499L4.43875 19.9302L0 22.1493V24.8026L4.40828 22.5991L8.17922 20.7141L26.4073 11.6011C26.4689 12.0649 26.4999 12.5321 26.5 12.9999C26.4988 14.8562 26.0028 16.68 25.0612 18.2901C24.1195 19.9002 22.7651 21.2407 21.1322 22.1785C19.4993 23.1162 17.6448 23.6187 15.7529 23.6359C13.8609 23.6531 11.9973 23.1845 10.3469 22.2767L10.2144 22.3456L7.87448 23.5156C9.85128 24.9236 12.1864 25.7681 14.6217 25.9557C17.057 26.1434 19.4978 25.6668 21.6744 24.5786C23.851 23.4905 25.6786 21.8332 26.9553 19.7898C28.232 17.7465 28.9081 15.3966 28.9089 12.9999C28.9089 12.6658 28.8956 12.3317 28.8704 12.0015C28.8346 11.5365 28.9396 11.0715 29.1723 10.6649C29.405 10.2582 29.7549 9.92815 30.1782 9.71605L31.3177 9.14665V6.49985Z"
      />
    </svg>
  );
}
