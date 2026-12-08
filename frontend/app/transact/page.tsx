'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import ThemeBootScreen from '../components/ThemeBootScreen';

export default function TransactRedirectPage() {
  const router = useRouter();

  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
    router.replace(`/${hash}`);
  }, [router]);

  return <ThemeBootScreen />;
}
