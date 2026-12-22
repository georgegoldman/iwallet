'use client';

import React from 'react';
import { useStudioTheme } from '../providers';
import type {
  ChainNetworksState,
  SolanaClusterId,
  StellarNetworkId,
  SuiNetworkId,
} from '../lib/workspaceState';
import { getStellarExplorerBaseUrlClient } from '../utils/constants';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

export const SUI_NETWORK_OPTIONS: ReadonlyArray<{
  id: SuiNetworkId;
  label: string;
  rpcHost: string;
  explorerHost: string;
  isMainnet: boolean;
}> = [
  {
    id: 'devnet',
    label: 'Devnet',
    rpcHost: 'fullnode.devnet.sui.io',
    explorerHost: 'suiscan.xyz/devnet',
    isMainnet: false,
  },
  {
    id: 'testnet',
    label: 'Testnet',
    rpcHost: 'fullnode.testnet.sui.io',
    explorerHost: 'suiscan.xyz/testnet',
    isMainnet: false,
  },
  {
    id: 'mainnet',
    label: 'Mainnet',
    rpcHost: 'fullnode.mainnet.sui.io',
    explorerHost: 'suiscan.xyz/mainnet',
    isMainnet: true,
  },
] as const;

export const SOLANA_CLUSTER_OPTIONS: ReadonlyArray<{
  id: SolanaClusterId;
  label: string;
  rpcHost: string;
  explorerHost: string;
  isMainnet: boolean;
}> = [
  {
    id: 'devnet',
    label: 'Devnet',
    rpcHost: 'api.devnet.solana.com',
    explorerHost: 'explorer.solana.com/?cluster=devnet',
    isMainnet: false,
  },
  {
    id: 'testnet',
    label: 'Testnet',
    rpcHost: 'api.testnet.solana.com',
    explorerHost: 'explorer.solana.com/?cluster=testnet',
    isMainnet: false,
  },
  {
    id: 'mainnet-beta',
    label: 'Mainnet',
    rpcHost: 'api.mainnet-beta.solana.com',
    explorerHost: 'explorer.solana.com',
    isMainnet: true,
  },
] as const;

export const STELLAR_NETWORK_OPTIONS: ReadonlyArray<{
  id: StellarNetworkId;
  label: string;
  isMainnet: boolean;
}> = [
  {
    id: 'testnet',
    label: 'Testnet',
    isMainnet: false,
  },
  {
    id: 'mainnet',
    label: 'Mainnet',
    isMainnet: true,
  },
] as const;

export function formatSuiNetworkLabel(net: SuiNetworkId): string {
  return SUI_NETWORK_OPTIONS.find((o) => o.id === net)?.label ?? 'Testnet';
}

export function formatSolanaClusterLabel(cluster: SolanaClusterId): string {
  return SOLANA_CLUSTER_OPTIONS.find((o) => o.id === cluster)?.label ?? 'Devnet';
}

export function formatStellarNetworkLabel(network: StellarNetworkId): string {
  return STELLAR_NETWORK_OPTIONS.find((o) => o.id === network)?.label ?? 'Testnet';
}

export interface SuiEnvironmentDeploymentMeta {
  network: SuiNetworkId;
  envSuffix: 'DEVNET' | 'TESTNET' | 'MAINNET';
  rpcUrl: string;
  explorerBaseUrl: string;
  iwalletPackageId: string | null;
  iwalletStructPackageId: string | null;
  launchpadPackageId: string | null;
  suinsParentNftId: string | null;
  sealConfigured: boolean;
  configured: boolean;
  missingEnvKeys: string[];
}

export interface SolanaEnvironmentDeploymentMeta {
  cluster: SolanaClusterId;
  envSuffix: 'DEVNET' | 'TESTNET' | 'MAINNET';
  rpcUrl: string;
  explorerBaseUrl: string;
  explorerClusterQuery: string;
  vaultProgramId: string | null;
  ptbRouterProgramId: string | null;
  usdcMint: string;
  vaultConfigured: boolean;
  ptbRouterConfigured: boolean;
  configured: boolean;
  missingEnvKeys: string[];
}

export interface StellarEnvironmentDeploymentMeta {
  network: StellarNetworkId;
  envSuffix: 'DEVNET' | 'TESTNET' | 'MAINNET';
  rpcUrl: string;
  horizonUrl: string;
  explorerBaseUrl: string;
  networkPassphrase: string;
  factoryContractId: string | null;
  vaultWasmHash: string | null;
  nativeSacId: string;
  usdcSacId: string;
  configured: boolean;
  missingEnvKeys: string[];
}

export interface ChainDeploymentsMetadata {
  sui: Record<SuiNetworkId, SuiEnvironmentDeploymentMeta>;
  solana: Record<SolanaClusterId, SolanaEnvironmentDeploymentMeta>;
  stellar?: Record<StellarNetworkId, StellarEnvironmentDeploymentMeta>;
}

function shortId(id: string | null | undefined): string {
  if (!id) return '';
  if (id.length <= 14) return id;
  return `${id.slice(0, 6)}…${id.slice(-4)}`;
}

export interface ChainNetworkSwitcherCardProps {
  chainNetworks: ChainNetworksState;
  deployments?: ChainDeploymentsMetadata | null;
  savingChain: 'sui' | 'solana' | 'stellar' | null;
  statusMessage?: string | null;
  isMobile?: boolean;
  onSelectSuiNetwork: (next: SuiNetworkId) => void;
  onSelectSolanaCluster: (next: SolanaClusterId) => void;
  onSelectStellarNetwork?: (next: StellarNetworkId) => void;
}

/**
 * Slush-style per-chain network switcher card (`Devnet` / `Testnet` / `Mainnet` for both Sui & Solana).
 * Persists directly to `user_records.preferences_json.chainNetworks` so reloads stay reconciled with DB,
 * and surfaces per-environment Package/Program ID readiness so deployments stay cleanly isolated.
 */
export default function ChainNetworkSwitcherCard({
  chainNetworks,
  deployments = null,
  savingChain,
  statusMessage,
  isMobile = false,
  onSelectSuiNetwork,
  onSelectSolanaCluster,
  onSelectStellarNetwork,
}: ChainNetworkSwitcherCardProps) {
  const { theme: studioTheme } = useStudioTheme();
  const isDark = studioTheme.isDark;

  const suiMeta =
    SUI_NETWORK_OPTIONS.find((o) => o.id === chainNetworks.sui) ?? SUI_NETWORK_OPTIONS[1]!;
  const solMeta =
    SOLANA_CLUSTER_OPTIONS.find((o) => o.id === chainNetworks.solana) ?? SOLANA_CLUSTER_OPTIONS[0]!;
  const stellarMeta =
    STELLAR_NETWORK_OPTIONS.find((o) => o.id === (chainNetworks.stellar || 'testnet')) ??
    STELLAR_NETWORK_OPTIONS[0]!;

  const activeSuiDeploy = deployments?.sui?.[chainNetworks.sui] ?? null;
  const activeSolDeploy = deployments?.solana?.[chainNetworks.solana] ?? null;
  const activeStellarDeploy =
    deployments?.stellar?.[chainNetworks.stellar || 'testnet'] ?? null;

  const rows = [
    {
      chain: 'sui' as const,
      title: 'Sui Network',
      subtitle: `${suiMeta.rpcHost} · ${suiMeta.explorerHost}`,
      activeId: chainNetworks.sui,
      activeLabel: suiMeta.label,
      isMainnet: suiMeta.isMainnet,
      icon: <SuiLogo size={18} variant="brand" />,
      options: SUI_NETWORK_OPTIONS.map((o) => ({
        id: o.id,
        label: o.label,
        isMainnet: o.isMainnet,
        configured: deployments ? Boolean(deployments.sui?.[o.id]?.configured) : null,
      })),
      onSelect: (id: string) => onSelectSuiNetwork(id as SuiNetworkId),
      deploymentSummary: activeSuiDeploy ? (
        activeSuiDeploy.configured && activeSuiDeploy.iwalletPackageId ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
            <a
              href={`${activeSuiDeploy.explorerBaseUrl}/object/${activeSuiDeploy.iwalletPackageId}`}
              target="_blank"
              rel="noreferrer"
              title={activeSuiDeploy.iwalletPackageId}
              style={{
                fontSize: 10.5,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                padding: '2px 7px',
                borderRadius: 6,
                background: isDark ? 'rgba(16, 185, 129, 0.12)' : '#ecfdf5',
                border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.28)' : '#a7f3d0'}`,
                color: isDark ? '#6ee7b7' : '#047857',
                textDecoration: 'none',
              }}
            >
              Package {shortId(activeSuiDeploy.iwalletPackageId)} ↗
            </a>
            {activeSuiDeploy.sealConfigured && (
              <span
                style={{
                  fontSize: 10.5,
                  padding: '2px 7px',
                  borderRadius: 6,
                  background: isDark ? 'rgba(56, 189, 248, 0.12)' : '#f0f9ff',
                  border: `1px solid ${isDark ? 'rgba(56, 189, 248, 0.28)' : '#bae6fd'}`,
                  color: isDark ? '#7dd3fc' : '#0369a1',
                }}
              >
                Seal active
              </span>
            )}
          </div>
        ) : (
          <div
            style={{
              fontSize: 11.5,
              color: studioTheme.textMuted,
              marginTop: 4,
              lineHeight: 1.4,
            }}
          >
            Sui {suiMeta.label} is not available yet.
          </div>
        )
      ) : null,
    },
    {
      chain: 'solana' as const,
      title: 'Solana Network',
      subtitle: `${solMeta.rpcHost} · ${solMeta.explorerHost}`,
      activeId: chainNetworks.solana,
      activeLabel: solMeta.label,
      isMainnet: solMeta.isMainnet,
      icon: <SolanaLogo width={18} />,
      options: SOLANA_CLUSTER_OPTIONS.map((o) => ({
        id: o.id,
        label: o.label,
        isMainnet: o.isMainnet,
        configured: deployments ? Boolean(deployments.solana?.[o.id]?.configured) : null,
      })),
      onSelect: (id: string) => onSelectSolanaCluster(id as SolanaClusterId),
      deploymentSummary: activeSolDeploy ? (
        activeSolDeploy.vaultConfigured || activeSolDeploy.ptbRouterConfigured ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
            {activeSolDeploy.vaultProgramId && (
              <a
                href={`https://explorer.solana.com/address/${activeSolDeploy.vaultProgramId}${activeSolDeploy.explorerClusterQuery}`}
                target="_blank"
                rel="noreferrer"
                title={activeSolDeploy.vaultProgramId}
                style={{
                  fontSize: 10.5,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  padding: '2px 7px',
                  borderRadius: 6,
                  background: isDark ? 'rgba(16, 185, 129, 0.12)' : '#ecfdf5',
                  border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.28)' : '#a7f3d0'}`,
                  color: isDark ? '#6ee7b7' : '#047857',
                  textDecoration: 'none',
                }}
              >
                Vault {shortId(activeSolDeploy.vaultProgramId)} ↗
              </a>
            )}
            {activeSolDeploy.ptbRouterProgramId && (
              <a
                href={`https://explorer.solana.com/address/${activeSolDeploy.ptbRouterProgramId}${activeSolDeploy.explorerClusterQuery}`}
                target="_blank"
                rel="noreferrer"
                title={activeSolDeploy.ptbRouterProgramId}
                style={{
                  fontSize: 10.5,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  padding: '2px 7px',
                  borderRadius: 6,
                  background: isDark ? 'rgba(16, 185, 129, 0.12)' : '#ecfdf5',
                  border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.28)' : '#a7f3d0'}`,
                  color: isDark ? '#6ee7b7' : '#047857',
                  textDecoration: 'none',
                }}
              >
                PTB {shortId(activeSolDeploy.ptbRouterProgramId)} ↗
              </a>
            )}
          </div>
        ) : (
          <div
            style={{
              fontSize: 11.5,
              color: studioTheme.textMuted,
              marginTop: 4,
              lineHeight: 1.4,
            }}
          >
            Solana {solMeta.label} is not available yet.
          </div>
        )
      ) : null,
    },
    ...(onSelectStellarNetwork
      ? [
          {
            chain: 'stellar' as const,
            title: 'Stellar Network',
            subtitle: [
              activeStellarDeploy?.rpcUrl?.replace(/^https?:\/\//i, ''),
              (
                activeStellarDeploy?.explorerBaseUrl ||
                getStellarExplorerBaseUrlClient(stellarMeta.id)
              )?.replace(/^https?:\/\//i, ''),
            ]
              .filter(Boolean)
              .join(' · ') || `Stellar ${stellarMeta.label}`,
            activeId: chainNetworks.stellar || 'testnet',
            activeLabel: stellarMeta.label,
            isMainnet: stellarMeta.isMainnet,
            icon: <StellarLogo size={18} variant={isDark ? 'brand' : 'dark'} />,
            options: STELLAR_NETWORK_OPTIONS.map((o) => ({
              id: o.id,
              label: o.label,
              isMainnet: o.isMainnet,
              configured: deployments?.stellar
                ? Boolean(deployments.stellar?.[o.id]?.configured)
                : null,
            })),
            onSelect: (id: string) => onSelectStellarNetwork(id as StellarNetworkId),
            deploymentSummary: activeStellarDeploy ? (
              activeStellarDeploy.configured && activeStellarDeploy.factoryContractId ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                    marginTop: 4,
                  }}
                >
                  <a
                    href={`${activeStellarDeploy.explorerBaseUrl}/contract/${activeStellarDeploy.factoryContractId}`}
                    target="_blank"
                    rel="noreferrer"
                    title={activeStellarDeploy.factoryContractId}
                    style={{
                      fontSize: 10.5,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: isDark ? 'rgba(16, 185, 129, 0.12)' : '#ecfdf5',
                      border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.28)' : '#a7f3d0'}`,
                      color: isDark ? '#6ee7b7' : '#047857',
                      textDecoration: 'none',
                    }}
                  >
                    Factory {shortId(activeStellarDeploy.factoryContractId)} ↗
                  </a>
                  <span
                    style={{
                      fontSize: 10.5,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: isDark ? 'rgba(56, 189, 248, 0.12)' : '#f0f9ff',
                      border: `1px solid ${isDark ? 'rgba(56, 189, 248, 0.28)' : '#bae6fd'}`,
                      color: isDark ? '#7dd3fc' : '#0369a1',
                    }}
                  >
                    BN254 Groth16
                  </span>
                </div>
              ) : (
                <div
                  style={{
                    fontSize: 11.5,
                    color: studioTheme.textMuted,
                    marginTop: 4,
                    lineHeight: 1.4,
                  }}
                >
                  Stellar {stellarMeta.label} is not available yet.
                </div>
              )
            ) : null,
          },
        ]
      : []),
  ] as const;

  return (
    <section
      aria-label="Chain networks and migration"
      style={{
        background: isDark ? '#111114' : '#ffffff',
        border: `1px solid ${isDark ? '#24242b' : '#e5e7eb'}`,
        borderRadius: 16,
        padding: isMobile ? 18 : 24,
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          paddingBottom: 14,
          borderBottom: `1px solid ${isDark ? '#222229' : '#eceef2'}`,
        }}
      >
        <div>
          <div
            style={{
              fontSize: 15.5,
              fontWeight: 650,
              letterSpacing: '-0.01em',
              color: studioTheme.textPrimary,
            }}
          >
            Networks &amp; Chain Migration
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: studioTheme.textMuted,
              marginTop: 2,
            }}
          >
            Switch each chain independently between Devnet, Testnet, and Mainnet—saved to your account.
          </div>
        </div>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            fontWeight: 550,
            padding: '4px 10px',
            borderRadius: 999,
            background: isDark ? '#18181f' : '#f8f9fb',
            border: `1px solid ${isDark ? '#272730' : '#e5e7eb'}`,
            color: studioTheme.textSecondary,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: savingChain ? '#f59e0b' : '#10b981',
            }}
          />
          <span>{savingChain ? 'Syncing…' : 'Synced'}</span>
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {rows.map((row) => {
          const isSavingThis = savingChain === row.chain;
          return (
            <div
              key={row.chain}
              style={{
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                justifyContent: 'space-between',
                alignItems: isMobile ? 'stretch' : 'center',
                gap: 12,
                padding: '13px 14px',
                borderRadius: 12,
                background: isDark ? '#0e0e11' : '#f9fafb',
                border: `1px solid ${isDark ? '#23232b' : '#e5e7eb'}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    background: isDark ? '#18181f' : '#ffffff',
                    border: `1px solid ${isDark ? '#282832' : '#e5e7eb'}`,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {row.icon}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 650,
                        color: studioTheme.textPrimary,
                      }}
                    >
                      {row.title}
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: row.isMainnet
                          ? isDark
                            ? 'rgba(245, 158, 11, 0.14)'
                            : '#fef3c7'
                          : isDark
                            ? 'rgba(16, 185, 129, 0.14)'
                            : '#ecfdf5',
                        color: row.isMainnet
                          ? isDark
                            ? '#fbbf24'
                            : '#b45309'
                          : isDark
                            ? '#34d399'
                            : '#047857',
                        border: `1px solid ${
                          row.isMainnet
                            ? isDark
                              ? 'rgba(245, 158, 11, 0.35)'
                              : '#fde68a'
                            : isDark
                              ? 'rgba(16, 185, 129, 0.3)'
                              : '#a7f3d0'
                        }`,
                      }}
                    >
                      <span
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: '50%',
                          background: row.isMainnet ? '#f59e0b' : '#10b981',
                        }}
                      />
                      <span>{row.isMainnet ? 'Mainnet · Real Funds' : row.activeLabel}</span>
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: 11.5,
                      color: studioTheme.textMuted,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row.subtitle}
                  </span>
                  {row.deploymentSummary}
                </div>
              </div>

              {/* Slush-style 3-way segmented pill switcher */}
              <div
                role="radiogroup"
                aria-label={`${row.title} selector`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${row.options.length}, minmax(74px, 1fr))`,
                  gap: 3,
                  padding: 3,
                  borderRadius: 10,
                  background: isDark ? '#17171c' : '#eceef2',
                  border: `1px solid ${isDark ? '#26262f' : '#e2e5eb'}`,
                  flexShrink: 0,
                  opacity: isSavingThis ? 0.72 : 1,
                }}
              >
                {row.options.map((opt) => {
                  const active = row.activeId === opt.id;
                  const unavailable = opt.configured === false && !active;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-disabled={unavailable}
                      disabled={isSavingThis}
                      title={
                        unavailable
                          ? `${row.chain === 'sui' ? 'Sui' : row.chain === 'solana' ? 'Solana' : 'Stellar'} ${opt.label} is not available yet`
                          : opt.label
                      }
                      onClick={() => {
                        if (!active) row.onSelect(opt.id);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: 'none',
                        background: active
                          ? isDark
                            ? '#272731'
                            : '#ffffff'
                          : 'transparent',
                        color: active
                          ? opt.isMainnet
                            ? isDark
                              ? '#fbbf24'
                              : '#b45309'
                            : studioTheme.textPrimary
                          : studioTheme.textSecondary,
                        opacity: unavailable ? 0.48 : 1,
                        fontSize: 12,
                        fontWeight: active ? 650 : 500,
                        cursor: isSavingThis ? 'wait' : unavailable ? 'not-allowed' : 'pointer',
                        boxShadow: active
                          ? isDark
                            ? '0 1px 2px rgba(0, 0, 0, 0.4)'
                            : '0 1px 2px rgba(15, 23, 42, 0.08)'
                          : 'none',
                        transition: 'background-color 0.14s ease, color 0.14s ease, opacity 0.14s ease',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {opt.configured === true && (
                        <span
                          aria-hidden="true"
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: '50%',
                            background: '#10b981',
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {statusMessage && (
        <div
          style={{
            fontSize: 12,
            color: studioTheme.textSecondary,
            paddingTop: 2,
          }}
        >
          {statusMessage}
        </div>
      )}
    </section>
  );
}

/**
 * Compact inline Slush-style `Devnet | Testnet | Mainnet` switcher for the active chain
 * inside Settings -> Balances & Limits so users can migrate/inspect networks without leaving the vault view.
 */
export function CompactChainNetworkPill({
  chain,
  suiNetwork,
  solanaCluster,
  stellarNetwork = 'testnet',
  deployments,
  saving,
  onSelectSuiNetwork,
  onSelectSolanaCluster,
  onSelectStellarNetwork,
}: {
  chain: 'sui' | 'solana' | 'stellar';
  suiNetwork: SuiNetworkId;
  solanaCluster: SolanaClusterId;
  stellarNetwork?: StellarNetworkId;
  deployments?: ChainDeploymentsMetadata | null;
  saving?: boolean;
  onSelectSuiNetwork: (next: SuiNetworkId) => void;
  onSelectSolanaCluster: (next: SolanaClusterId) => void;
  onSelectStellarNetwork?: (next: StellarNetworkId) => void;
}) {
  const { theme: studioTheme } = useStudioTheme();
  const isDark = studioTheme.isDark;
  const options =
    chain === 'sui'
      ? SUI_NETWORK_OPTIONS
      : chain === 'solana'
        ? SOLANA_CLUSTER_OPTIONS
        : STELLAR_NETWORK_OPTIONS;
  const activeId =
    chain === 'sui' ? suiNetwork : chain === 'solana' ? solanaCluster : stellarNetwork;
  const chainLabel = chain === 'sui' ? 'Sui' : chain === 'solana' ? 'Solana' : 'Stellar';

  return (
    <div
      role="radiogroup"
      aria-label={`${chainLabel} active network`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 3,
        borderRadius: 10,
        background: isDark ? 'rgba(255, 255, 255, 0.05)' : '#eceef2',
        border: `1px solid ${isDark ? 'rgba(255, 255, 255, 0.09)' : '#e2e5eb'}`,
        opacity: saving ? 0.72 : 1,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          paddingLeft: 5,
          paddingRight: 4,
        }}
      >
        {chain === 'sui' ? (
          <SuiLogo size={13} variant="brand" />
        ) : chain === 'solana' ? (
          <SolanaLogo width={13} variant="gradient" />
        ) : (
          <StellarLogo size={13} variant={isDark ? 'brand' : 'dark'} />
        )}
      </span>
      {options.map((opt) => {
        const active = activeId === opt.id;
        const isConfigured =
          deployments == null
            ? true
            : chain === 'sui'
              ? Boolean(deployments.sui?.[opt.id as SuiNetworkId]?.configured)
              : chain === 'solana'
                ? Boolean(deployments.solana?.[opt.id as SolanaClusterId]?.configured)
                : deployments.stellar
                  ? Boolean(deployments.stellar?.[opt.id as StellarNetworkId]?.configured)
                  : opt.id === 'testnet';
        const unavailable = !isConfigured && !active;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-disabled={unavailable}
            disabled={saving}
            title={unavailable ? `${chainLabel} ${opt.label} is not available yet` : opt.label}
            onClick={() => {
              if (active) return;
              if (chain === 'sui') onSelectSuiNetwork(opt.id as SuiNetworkId);
              else if (chain === 'solana') onSelectSolanaCluster(opt.id as SolanaClusterId);
              else onSelectStellarNetwork?.(opt.id as StellarNetworkId);
            }}
            style={{
              padding: '4px 9px',
              borderRadius: 7,
              border: 'none',
              background: active
                ? isDark
                  ? '#272731'
                  : '#ffffff'
                : 'transparent',
              color: active
                ? opt.isMainnet
                  ? isDark
                    ? '#fbbf24'
                    : '#b45309'
                  : isDark
                    ? '#f4f4f5'
                    : '#111827'
                : isDark
                  ? '#94a3b8'
                  : '#64748b',
              opacity: unavailable ? 0.45 : 1,
              fontSize: 11.5,
              fontWeight: active ? 650 : 500,
              cursor: saving ? 'wait' : unavailable ? 'not-allowed' : 'pointer',
              transition: 'background-color 0.14s ease, color 0.14s ease, opacity 0.14s ease',
              whiteSpace: 'nowrap',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
