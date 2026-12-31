import React from 'react';
import DocLandingView from './DocLandingView';

export const metadata = {
  title: 'iWallet Docs — Architecture, MemWal AI Memory, Cross-Chain Vaults & Security',
  description:
    'Complete guide and system architecture for iWallet across Sui Mainnet, Stellar Mainnet V2, NEAR Intents, Naira rails, Passkey-gated ZK security, and MemWal encrypted AI memory.',
};

export default function DocumentationPage() {
  return <DocLandingView isHome={false} />;
}
