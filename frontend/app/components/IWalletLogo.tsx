import React from 'react';

export const IWALLET_BRAND_ORANGE = '#fb3401';

/**
 * Canonical iWallet Vermilion Design System shade scale derived strictly from the logo (`#fb3401`).
 * Crisp, non-muddy vermilion steps paired with matte monochrome obsidian (#0a0a0a / #0e0e0e):
 * - P50  (#ffefe9): Clean light-tinted surface (e.g. Google OAuth CTA) & bright text on dark accents (17.7:1 vs #0a0a0a)
 * - P75  (#ffd6c7): Light-surface hover fill & soft badge text on dark surfaces (14.8:1 vs #0a0a0a)
 * - P100 (#ffa88c): Quiet kickers, metadata labels & subtle secondary accents on dark surfaces (10.6:1 vs #0a0a0a)
 * - P200 (#ff6d42): Hover links, active tab labels, step numbers & timers on dark surfaces (7.1:1 AAA vs #0a0a0a)
 * - P300 (#fb3401): Canonical logo mark, flat focal icon triggers, spinners, pulsing work dots & CTA hover
 * - P400 (#d42b00): Crisp flat primary filled buttons with white text (5.07:1 WCAG AA vs white)
 * - P500 (#9e2000): Pressed primary button state & deep vermilion emphasis (7.89:1 WCAG AAA vs white)
 * - P600 (#330a00): Subtle dark-mode hover surface for tinted controls
 * - P700 (#1c0600): Subtle dark-mode resting tinted surface
 */
export const IWALLET_BRAND_PALETTE = {
  P50: '#ffefe9',
  P75: '#ffd6c7',
  P100: '#ffa88c',
  P200: '#ff6d42',
  P300: '#fb3401',
  P400: '#d42b00',
  P500: '#9e2000',
  P600: '#330a00',
  P700: '#1c0600',
  surface: 'rgba(251, 52, 1, 0.1)',
  surfaceStrong: 'rgba(251, 52, 1, 0.18)',
  border: 'rgba(251, 52, 1, 0.3)',
  borderStrong: 'rgba(251, 52, 1, 0.5)',
  glow: 'rgba(251, 52, 1, 0.22)',
} as const;

const MARK_VIEWBOX = '0 0 200 102.4';
const MARK_ASPECT_RATIO = 200 / 102.4;

const MARK_BODY_PATH =
  'M90.98 81.18C93.92 78.23 96.06 74.15 98.13 70.53C101.93 63.88 105.68 57.16 109.93 50.79C112.93 46.28 116.76 40.89 122.98 41.85C127.94 42.62 129.62 47.9 129.82 52.25C130.29 62.66 127.77 73.56 129.66 83.8C129.85 83.7 130.12 83.82 130.29 83.7C132.17 82.4 133.65 79.88 135 78.08C138.78 73.02 141.92 67.25 144.47 61.47C145.4 59.38 147.53 56.07 147.79 53.89C148.01 52.08 146.2 49.6 145.71 47.84C144.72 44.32 145.23 40.03 146.9 36.77C150.26 30.2 159.44 28.54 162.67 36.16C164.45 40.38 162.41 45.09 162.05 49.31C167.55 53.88 175.6 53.55 181.32 49.52C183.43 48.04 185.29 45.48 187.66 44.46C191.21 42.94 195.5 44.95 195.96 48.97C196.48 53.52 191.93 56.69 188.7 59.04C178.32 66.6 169.3 66.88 157.79 61.89C155.2 65.57 153.48 70.34 151.43 74.42C148.45 80.36 144.95 86.22 140.46 91.13C137 94.9 132.69 98.89 127.13 98.37C120.74 97.78 118.29 93.89 117.2 88.04C115.63 79.67 117.26 70.84 117.06 62.43C114.46 65.2 112.64 69.46 110.8 72.84C107.41 79.03 103.81 85.26 99.44 90.82C95.89 95.34 91.21 99.32 85.03 98.21C80.11 97.33 78.5 92.93 77.55 88.63C75.99 81.61 77.92 73.87 78.9 66.88C79.18 64.92 79.9 62.88 79.94 60.89C79.95 60.62 79.67 60.4 79.65 60.13C70.42 72.2 63.77 87.15 50.26 95.38C43.76 99.33 34.6 99.93 29.74 93.15C27.62 90.21 26.91 86.16 26.54 82.64C26.12 78.6 27.02 73.08 27.95 69.11C28.24 67.86 28.73 66.52 28.87 65.25C28.9 64.99 28.64 64.76 28.65 64.5C24.49 68.96 18.49 76.11 12.93 78.66C9.43 80.26 4.78 78.51 4.08 74.47C3.14 69 9.79 66.18 13.09 63.06C19.74 56.79 25.02 49.64 30.2 42.15C31.68 40.01 32.81 37.61 34.33 35.49C36.71 32.18 40.59 29.6 44.79 30.98C46.18 31.44 47.21 32.48 47.97 33.69C50.35 37.5 48.84 41.23 47.83 45.2C45.47 54.42 42.02 63.4 40.75 72.88C40.27 76.5 39.32 80.64 41.17 83.94C41.9 84.13 42.32 84.42 43.14 84.32C47.09 83.8 52.67 76.64 55.22 73.72C59.2 69.17 62.56 63.91 65.82 58.84C69.78 52.68 74.04 46.69 77.91 40.46C80.84 35.74 84.49 29.21 91.03 29.82C97.08 30.38 98.01 37.09 97.04 41.86C95.27 50.54 93.64 59.27 92.21 68.01C91.51 72.27 90.28 77.01 90.98 81.18Z';

const MARK_DOT_PATH =
  'M57.09 11.01C57.03 15.34 53.82 20.02 49.68 21.43C44.66 23.15 40.09 20.13 40.18 14.81C40.26 10.2 43.74 5.71 48.21 4.37C53.15 2.9 57.16 5.93 57.09 11.01Z';

const SQUARE_VIEWBOX = '0 0 256 256';

const SQUARE_BODY_PATH =
  'M118.86 158.37C121.84 155.38 124 151.25 126.1 147.58C129.95 140.84 133.75 134.03 138.06 127.57C141.11 123.01 144.98 117.55 151.28 118.52C156.31 119.3 158.02 124.64 158.22 129.05C158.69 139.6 156.14 150.65 158.06 161.03C158.25 160.92 158.52 161.05 158.7 160.92C160.6 159.61 162.1 157.05 163.46 155.23C167.29 150.1 170.48 144.26 173.07 138.4C174 136.28 176.17 132.93 176.43 130.72C176.65 128.88 174.82 126.37 174.31 124.59C173.31 121.02 173.84 116.67 175.52 113.37C178.93 106.71 188.24 105.03 191.51 112.76C193.31 117.03 191.24 121.8 190.88 126.08C196.45 130.71 204.6 130.37 210.41 126.29C212.54 124.79 214.43 122.19 216.83 121.16C220.42 119.62 224.77 121.66 225.24 125.74C225.77 130.34 221.15 133.56 217.88 135.94C207.36 143.59 198.23 143.88 186.56 138.82C183.94 142.55 182.19 147.39 180.12 151.53C177.1 157.54 173.55 163.48 169 168.45C165.5 172.28 161.12 176.32 155.49 175.8C149.02 175.19 146.53 171.25 145.43 165.32C143.84 156.84 145.5 147.89 145.29 139.37C142.66 142.18 140.81 146.49 138.94 149.92C135.51 156.2 131.86 162.51 127.44 168.14C123.84 172.72 119.09 176.75 112.83 175.63C107.84 174.74 106.21 170.28 105.25 165.92C103.67 158.81 105.63 150.97 106.62 143.88C106.9 141.89 107.63 139.83 107.67 137.81C107.68 137.54 107.4 137.32 107.38 137.04C98.03 149.27 91.29 164.42 77.6 172.76C71.01 176.77 61.73 177.37 56.8 170.5C54.65 167.52 53.94 163.42 53.56 159.85C53.13 155.76 54.05 150.16 54.99 146.14C55.29 144.88 55.78 143.52 55.92 142.23C55.95 141.97 55.69 141.73 55.7 141.47C51.48 145.99 45.41 153.23 39.76 155.82C36.23 157.44 31.51 155.67 30.8 151.57C29.85 146.03 36.58 143.17 39.94 140.01C46.67 133.66 52.02 126.41 57.27 118.82C58.77 116.65 59.91 114.22 61.45 112.08C63.86 108.72 67.8 106.1 72.05 107.5C73.47 107.97 74.51 109.02 75.28 110.25C77.69 114.11 76.16 117.89 75.13 121.91C72.74 131.26 69.25 140.35 67.96 149.97C67.47 153.63 66.51 157.83 68.38 161.17C69.13 161.36 69.56 161.66 70.38 161.55C74.38 161.03 80.04 153.77 82.63 150.81C86.66 146.2 90.06 140.88 93.36 135.73C97.38 129.49 101.69 123.42 105.61 117.11C108.58 112.33 112.29 105.71 118.91 106.32C125.04 106.89 125.99 113.69 125 118.53C123.2 127.32 121.55 136.17 120.1 145.02C119.4 149.34 118.15 154.15 118.86 158.37Z';

const SQUARE_DOT_PATH =
  'M84.52 87.26C84.46 91.65 81.2 96.39 77.01 97.82C71.93 99.56 67.29 96.51 67.38 91.11C67.46 86.44 70.99 81.9 75.52 80.54C80.52 79.04 84.59 82.12 84.52 87.26Z';

export interface IWalletLogoProps {
  /** 'badge' renders the vermilion 'iw' inside a black circle/rounded-square; 'mark' renders only the transparent cursive glyph */
  variant?: 'badge' | 'mark';
  /** Container shape when variant='badge' */
  shape?: 'circle' | 'rounded';
  /** Pixel height for 'mark', or square width & height for 'badge' */
  size?: number;
  /** Foreground glyph fill color (defaults to '#fb3401') */
  color?: string;
  /** Accessible title; omitted marks the SVG aria-hidden (useful when paired with 'iWallet' text) */
  title?: string;
  style?: React.CSSProperties;
  className?: string;
}

export default function IWalletLogo({
  variant = 'badge',
  shape = 'circle',
  size = 28,
  color = IWALLET_BRAND_ORANGE,
  title,
  style,
  className,
}: IWalletLogoProps) {
  const accessibilityProps = title
    ? { role: 'img' as const, 'aria-label': title }
    : { 'aria-hidden': true as const };

  if (variant === 'mark') {
    const height = size;
    const width = Math.round(height * MARK_ASPECT_RATIO * 10) / 10;
    return (
      <svg
        width={width}
        height={height}
        viewBox={MARK_VIEWBOX}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        style={{ display: 'block', flexShrink: 0, ...style }}
        {...accessibilityProps}
      >
        {title ? <title>{title}</title> : null}
        <path fill={color} d={MARK_BODY_PATH} />
        <path fill={color} d={MARK_DOT_PATH} />
      </svg>
    );
  }

  const isCircle = shape === 'circle';
  return (
    <svg
      width={size}
      height={size}
      viewBox={SQUARE_VIEWBOX}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={{
        display: 'block',
        flexShrink: 0,
        borderRadius: isCircle ? '50%' : Math.max(6, Math.round(size * 0.22)),
        boxShadow: '0 2px 10px rgba(0, 0, 0, 0.35)',
        ...style,
      }}
      {...accessibilityProps}
    >
      {title ? <title>{title}</title> : null}
      {isCircle ? (
        <>
          <circle cx="128" cy="128" r="128" fill="#000000" />
          <circle
            cx="128"
            cy="128"
            r="123"
            stroke="rgba(255, 120, 74, 0.3)"
            strokeWidth="6"
          />
        </>
      ) : (
        <>
          <rect width="256" height="256" rx="56" fill="#000000" />
          <rect
            x="3"
            y="3"
            width="250"
            height="250"
            rx="53"
            stroke="rgba(255, 120, 74, 0.3)"
            strokeWidth="6"
          />
        </>
      )}
      <path fill={color} d={SQUARE_BODY_PATH} />
      <path fill={color} d={SQUARE_DOT_PATH} />
    </svg>
  );
}
