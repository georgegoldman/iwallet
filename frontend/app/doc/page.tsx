import React from 'react';
import DocLandingView from './DocLandingView';

export const metadata = {
  title: 'iWallet Docs — Cross-Chain Sends, Swaps, Risk Checks & Security',
  description:
    'Complete guide to using iWallet across Sui and Stellar: cross-chain sends, best-price swaps, live risk checks, Face ID spending limits, and recovery.',
};

export default function DocumentationPage() {
  return <DocLandingView isHome={false} />;
}
