'use client';

import React, { Suspense, use } from 'react';
import { useSearchParams } from 'next/navigation';
import PublicPayView from '../../components/PublicPayView';

function PayHandleInner({ handle }: { handle: string }) {
  const sp = useSearchParams();
  return (
    <PublicPayView
      rawHandle={handle}
      prefillAmount={sp.get('amount') || undefined}
      prefillAsset={sp.get('asset') || undefined}
      prefillChain={sp.get('chain') || undefined}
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
