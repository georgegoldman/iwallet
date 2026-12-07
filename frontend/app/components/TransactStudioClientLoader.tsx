'use client';

import React from 'react';
import dynamic from 'next/dynamic';

export type StudioInitialView = 'hub' | 'voice' | 'chat' | 'settings';

function StudioBootShell() {
  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#0a0a0a',
      }}
    >
      <style>{`
        @keyframes iwalletStudioSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>
      <div
        style={{
          width: 38,
          height: 38,
          borderRadius: '50%',
          border: '2px solid rgba(251, 52, 1, 0.16)',
          borderTopColor: '#fb3401',
          animation: 'iwalletStudioSpin 0.85s linear infinite',
        }}
      />
    </div>
  );
}

const DynamicTransactStudio = dynamic(() => import('./TransactStudio'), {
  ssr: false,
  loading: () => <StudioBootShell />,
});

export default function TransactStudioClientLoader({
  initialView = 'hub',
}: {
  initialView?: StudioInitialView;
}) {
  return <DynamicTransactStudio initialView={initialView} />;
}
