'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function TransactRedirectPage() {
  const router = useRouter();

  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
    router.replace(`/${hash}`);
  }, [router]);

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#080503',
      }}
    />
  );
}
