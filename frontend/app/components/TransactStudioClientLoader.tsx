'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import ThemeBootScreen from './ThemeBootScreen';

export type StudioInitialView = 'hub' | 'voice' | 'chat' | 'settings' | 'transactions';

const DynamicTransactStudio = dynamic(() => import('./TransactStudio'), {
  ssr: false,
  loading: () => <ThemeBootScreen variant="studio" />,
});

const DynamicSettingsStudio = dynamic(() => import('./TransactStudio'), {
  ssr: false,
  loading: () => <ThemeBootScreen variant="settings" />,
});

export default function TransactStudioClientLoader({
  initialView = 'hub',
  initialConversationId = null,
}: {
  initialView?: StudioInitialView;
  initialConversationId?: string | null;
}) {
  if (initialView === 'settings' || initialView === 'transactions') {
    return <DynamicSettingsStudio initialView={initialView} />;
  }
  return (
    <DynamicTransactStudio
      initialView={initialView}
      initialConversationId={initialConversationId}
    />
  );
}
