'use client';

import React, { Suspense, use } from 'react';
import { useSearchParams } from 'next/navigation';
import PublicPayView from '../../components/PublicPayView';

function PayHandleInner({ handle }: { handle: string }) {
  const sp = useSearchParams();
  const rawMode = sp.get('mode');
  const prefillMode = rawMode === 'fiat' || rawMode === 'crypto' ? rawMode : undefined;
  return (
    <PublicPayView
      rawHandle={handle}
      prefillAmount={sp.get('amount') || undefined}
      prefillAsset={sp.get('asset') || undefined}
      prefillChain={sp.get('chain') || undefined}
      prefillMode={prefillMode}
      prefillOrigin={sp.get('origin') || undefined}
      prefillMemo={sp.get('memo') || undefined}
      prefillTitle={sp.get('title') || undefined}
    />
  );
}

export default function PayHandlePage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle } = use(params);
  return (
    <Suspense fallback={null}>
      <PayHandleInner handle={handle} />
    </Suspense>
  );
}
