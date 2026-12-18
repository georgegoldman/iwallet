'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import ThemeBootScreen from './ThemeBootScreen';

export type StudioInitialView = 'hub' | 'voice' | 'chat' | 'settings';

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
  if (initialView === 'settings') {
    return <DynamicSettingsStudio initialView="settings" />;
  }
  return (
    <DynamicTransactStudio
      initialView={initialView}
      initialConversationId={initialConversationId}
    />
  );
}
