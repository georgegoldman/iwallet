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
        background: '#080503',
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
          width: 44,
          height: 44,
          borderRadius: '50%',
          border: '2.5px solid rgba(255, 148, 41, 0.18)',
          borderTopColor: '#ff9429',
          animation: 'iwalletStudioSpin 0.9s linear infinite',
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
