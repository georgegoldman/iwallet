export interface ToolExecutionStep {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

export interface ExecutionReceipt {
  type:
    | 'LAUNCH'
    | 'BUY'
    | 'SELL'
    | 'CLOSE'
    | 'GRADUATE'
    | 'POLICY'
    | 'VALIDATION'
    | 'TRANSFER'
    | 'RECEIVE'
    | 'OTHER';
  title: string;
  subtitle: string;
  status: 'CONFIRMED' | 'FAILED';
  timestamp: string;
  summarySteps: string[];
  metrics: Array<{ label: string; value: string }>;
  transactions: Array<{ label: string; digest: string; suiscanUrl: string }>;
  objects: Array<{ label: string; id: string; suiscanUrl?: string }>;
}

/**
 * Strips long 0x... addresses, base58 digests, and URLs so TTS never reads out gibberish hashes
 */
export function sanitizeForSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, 'on Suiscan')
    .replace(
      /\b(?:your\s+)?(?:iwallet|vault|deposit)\s+address\s+is\s*:?\s*0x[a-fA-F0-9]{8,}\.?/gi,
      ''
    )
    .replace(/0x[a-fA-F0-9]{8,}(?:::\w+::\w+)?/g, '')
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{42,45}\b/g, '')
    .replace(/\b(?:[A-Z]-){2,}[A-Z]\b/g, (match) => match.split('-').join(', '))
    .replace(/[*_`#[\]()]/g, '')
    .replace(/:\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Automatically builds a structured, human-readable On-Chain Execution Receipt from a tool step
 */
export function buildReceiptFromStep(step: ToolExecutionStep): ExecutionReceipt | null {
  let parsed: Record<string, any> | null = null;
  try {
    parsed = JSON.parse(step.result);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const now = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const args = step.args || {};

  if (step.tool === 'launch_and_tunnel' && (parsed.publishDigest || parsed.tunnelDigest)) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    const name = String(args.tokenName || `${symbol} Token`);
    const seedSui = Number(args.fundingAmountSui || 0.1);
    return {
      type: 'LAUNCH',
      title: `Token Launch & Bonding Curve Receipt — $${symbol}`,
      subtitle: `${name} deployed & live on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Compiled dynamic Move coin module ($${symbol}) & verified OTW bytecode`,
        `Published coin on Sui Testnet & burned UpgradeCap to 0x0 (un-ruggable)`,
        `Atomically validated ${seedSui} SUI spend against on-chain AgentPolicy Seal`,
        `Opened BondingCurveTunnel (x·y=k) & permanently locked TreasuryCap`,
        `Saved Tunnel ID, CoinType & initial reserve telemetry to SQLite`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol} (${name})` },
        { label: 'Initial Seed', value: `${seedSui} SUI` },
        { label: 'Curve Supply', value: '1,000,000' },
        { label: 'Guardrail', value: 'Seal Verified ✓' },
      ],
      transactions: [
        ...(parsed.publishDigest
          ? [
              {
                label: 'Publish Coin Tx',
                digest: String(parsed.publishDigest),
                suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.publishDigest}`,
              },
            ]
          : []),
        ...(parsed.tunnelDigest
          ? [
              {
                label: 'Open Tunnel Tx',
                digest: String(parsed.tunnelDigest),
                suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.tunnelDigest}`,
              },
            ]
          : []),
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
        ...(parsed.coinType
          ? [
              {
                label: 'Coin Type',
                id: String(parsed.coinType),
              },
            ]
          : []),
        ...(parsed.treasuryCapId
          ? [
              {
                label: 'TreasuryCap (Locked)',
                id: String(parsed.treasuryCapId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.treasuryCapId}`,
              },
            ]
          : []),
        ...(parsed.policyObjectId
          ? [
              {
                label: 'AgentPolicy Seal',
                id: String(parsed.policyObjectId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.policyObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'buy_from_curve' && parsed.digest) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    const suiSpent = (
      Number(parsed.suiSpentMist || args.suiAmountMist || 50_000_000) / 1_000_000_000
    ).toFixed(4);
    return {
      type: 'BUY',
      title: `Bonding Curve Buy Receipt — $${symbol}`,
      subtitle: `Constant-product (x·y=k) swap executed on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Validated ${suiSpent} SUI spend against on-chain AgentPolicy Seal`,
        `Executed buy_from_curve on BondingCurveTunnel`,
        `Transferred bought $${symbol} Coin object to wallet & indexed trade in SQLite`,
      ],
      metrics: [
        { label: 'Action', value: `BUY $${symbol}` },
        { label: 'SUI Spent', value: `${suiSpent} SUI` },
        { label: 'Pricing', value: 'x · y = k Curve' },
      ],
      transactions: [
        {
          label: 'Curve Buy Tx',
          digest: String(parsed.digest),
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
        ...(parsed.boughtTokenCoinId
          ? [
              {
                label: `Bought $${symbol} Coin ID`,
                id: String(parsed.boughtTokenCoinId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.boughtTokenCoinId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'sell_to_curve' && parsed.digest) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'SELL',
      title: `Bonding Curve Sell Receipt — $${symbol}`,
      subtitle: `Tokens sold back to BondingCurveTunnel for SUI`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Returned $${symbol} Coin object into BondingCurveTunnel reserves`,
        `Calculated SUI payout via constant-product curve (x·y=k)`,
        `Transferred SUI payout to wallet & updated SQLite telemetry`,
      ],
      metrics: [
        { label: 'Action', value: `SELL $${symbol}` },
        { label: 'Settlement', value: 'Instant SUI Payout' },
      ],
      transactions: [
        {
          label: 'Curve Sell Tx',
          digest: String(parsed.digest),
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'close_tunnel' && (parsed.closeDigest || parsed.digest)) {
    const digest = String(parsed.closeDigest || parsed.digest);
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'CLOSE',
      title: `Tunnel Settlement & Closure Receipt — $${symbol}`,
      subtitle: `State channel closed & storage rebate reclaimed`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Unpacked shared BondingCurveTunnel by value on-chain`,
        `Settled remaining SUI & $${symbol} token balances to wallet`,
        `Deleted tunnel object & reclaimed Sui storage rebate`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol}` },
        { label: 'Tunnel Status', value: 'CLOSED & SETTLED' },
      ],
      transactions: [
        {
          label: 'Close Tunnel Tx',
          digest,
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'Closed Tunnel ID',
                id: String(parsed.tunnelObjectId),
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'create_risk_policy' && parsed.digest) {
    const capSui = (
      Number(parsed.maxExposureMist || args.maxExposureMist || 500_000_000) / 1_000_000_000
    ).toFixed(2);
    return {
      type: 'POLICY',
      title: `On-Chain Risk Policy (User Seal) Receipt`,
      subtitle: `Agent spending guardrail minted & shared on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Minted new AgentPolicy guardrail bound to agent Ed25519 public key`,
        `Capped maximum cumulative SUI exposure at ${capSui} SUI`,
        `Shared AgentPolicy object on-chain & synced Policy ID to SQLite`,
      ],
      metrics: [
        { label: 'Max Risk Cap', value: `${capSui} SUI` },
        { label: 'Enforcement', value: 'Move VM Atomic Abort' },
      ],
      transactions: [
        {
          label: 'Create Policy Tx',
          digest: String(parsed.digest),
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.policyObjectId
          ? [
              {
                label: 'AgentPolicy Object ID',
                id: String(parsed.policyObjectId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.policyObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'graduate_tunnel_to_vault' ||
      step.tool === 'initiate_graduation' ||
      step.tool === 'execute_graduation') &&
    parsed.digest
  ) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'GRADUATE',
      title: `Cetus DEX Graduation Receipt — $${symbol}`,
      subtitle: `Bonding curve graduated to Cetus CLMM liquidity pool`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Unpacked graduated BondingCurveTunnel reserves`,
        `Spawned Cetus CLMM Pool & locked liquidity in GraduationVault`,
        `Updated SQLite graduation status`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol}` },
        { label: 'DEX Target', value: 'Cetus CLMM' },
      ],
      transactions: [
        {
          label: 'Graduation Tx',
          digest: String(parsed.digest),
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.graduationVaultId
          ? [
              {
                label: 'GraduationVault ID',
                id: String(parsed.graduationVaultId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.graduationVaultId}`,
              },
            ]
          : []),
        ...(parsed.cetusPoolId
          ? [
              {
                label: 'Cetus CLMM Pool ID',
                id: String(parsed.cetusPoolId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.cetusPoolId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'send_asset' && parsed.digest) {
    const assetSym = String(parsed.assetSymbol || args.asset || 'SUI').toUpperCase();
    const amtFmt = String(parsed.amountFormatted || `${args.amount || ''} ${assetSym}`);
    const recip = String(parsed.recipientAddress || args.recipientAddress || '');
    const recipSuins = String(
      parsed.recipientSuinsName || args.recipientSuinsName || ''
    ).trim();
    const recipLabel = recipSuins ? `@${recipSuins.split('.')[0]} (${recipSuins})` : '';
    const identityId = String(parsed.identityId || parsed.senderAddress || '');
    return {
      type: 'TRANSFER',
      title: `iWallet ZK-SNARK Transfer Receipt — ${amtFmt}`,
      subtitle: recipSuins
        ? `Groth16 Proof Verified (withdraw_with_proof_v2) → ${recipSuins} (${recip.slice(0, 8)}…${recip.slice(-4)})`
        : `Groth16 Proof Verified (withdraw_with_proof_v2) → ${recip.slice(0, 8)}…${recip.slice(-4)}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Computed Poseidon identity witness & Keccak256 intent commitment (nonce #${parsed.nonceUsed ?? 0})`,
        `Generated 128-byte BN254 Groth16 Zero-Knowledge Proof over iwallet.wasm & iwallet_final.zkey`,
        `Verified ZK proof & active_policy allowlist on-chain via prototype::withdraw_with_proof_v2<${assetSym}>`,
        `Delivered ${amtFmt} from IIdentityV2 Vault to ${recipSuins || recip} & logged transfer`,
      ],
      metrics: [
        { label: 'Direction', value: 'ZK WITHDRAW ↗' },
        { label: 'Asset', value: `$${assetSym}` },
        { label: 'Amount', value: amtFmt },
        ...(recipSuins ? [{ label: 'Recipient', value: recipSuins }] : []),
        { label: 'ZK Proof', value: 'BN254 Groth16 ✓' },
      ],
      transactions: [
        {
          label: 'iWallet ZK Withdraw Tx',
          digest: String(parsed.digest),
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(identityId
          ? [
              {
                label: `iWallet IIdentityV2 Vault (${parsed.agent || parsed.agentName || 'iWallet'})`,
                id: identityId,
                suiscanUrl: `https://suiscan.xyz/testnet/object/${identityId}`,
              },
            ]
          : []),
        ...(recip
          ? [
              {
                label: recipLabel ? `Recipient Wallet (${recipLabel})` : 'Recipient Wallet',
                id: recip,
                suiscanUrl: `https://suiscan.xyz/testnet/account/${recip}`,
              },
            ]
          : []),
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment (LE)',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
        ...(parsed.intentHashHex
          ? [
              {
                label: 'Intent Hash Commitment (LE)',
                id: String(parsed.intentHashHex),
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'stage_received_assets' && Array.isArray(parsed.stagedCoins)) {
    const stagedList = parsed.stagedCoins as Array<Record<string, any>>;
    const nonePending = parsed.status === 'no_pending_coins' || stagedList.length === 0;
    const txDigest = parsed.digest ? String(parsed.digest) : '';
    const moveCallLabel = parsed.action === 'receive_funds_v2' ? 'receive_funds_v2' : 'receive_coin_v2';
    return {
      type: 'RECEIVE',
      title: nonePending ? `iWallet Stage Check — Already Staged` : `iWallet Vault Stage Receipt`,
      subtitle: nonePending
        ? String(parsed.message || 'All vault balances are already staged in staged_balances')
        : `Claimed ${stagedList.length} incoming asset(s) into IIdentityV2 staged_balances`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: nonePending
        ? [
            `Scanned Transfer-to-Object coins & Sui Address Balances on IIdentityV2 Vault`,
            `No pending un-staged deposits found — assets are already ready in staged_balances`,
          ]
        : [
            `Scanned Transfer-to-Object Coin<T> objects & Sui Address Balances on IIdentityV2 Vault`,
            `Executed prototype::${moveCallLabel}<T> to stage incoming funds into staged_balances`,
            ...stagedList.map((c) => `Staged ${c.amountFormatted || `${c.balanceRaw} ${c.symbol || ''}`} ✓`),
          ],
      metrics: [
        { label: 'Assets Staged', value: `${stagedList.length}` },
        { label: 'Move Call', value: nonePending ? 'No Pending Coins' : `${moveCallLabel} ✓` },
      ],
      transactions: txDigest
        ? [
            {
              label: `Stage ${stagedList.map((c) => c.amountFormatted || c.symbol).join(', ')}`,
              digest: txDigest,
              suiscanUrl: `https://suiscan.xyz/testnet/tx/${txDigest}`,
            },
          ]
        : [],
      objects: [
        ...(parsed.identityId
          ? [
              {
                label: 'iWallet IIdentityV2 Vault',
                id: String(parsed.identityId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.identityId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'get_agent_wallet_assets' && parsed.sui) {
    const relayerSuiFmt = String(parsed.relayerFormattedSui || '0 SUI');

    if (parsed.hasIWallet === false || (!parsed.identityId && !parsed.agentAddress)) {
      return {
        type: 'RECEIVE',
        title: `iWallet Status — No Unique iWallet Yet`,
        subtitle: `Say "Authorize my iWallet" to provision your personal IIdentityV2 ZK vault`,
        status: 'CONFIRMED',
        timestamp: now,
        summarySteps: [
          `Checked on-chain iWallet registry: No unique IIdentityV2 vault exists yet for your connected wallet`,
          `Say "Authorize my iWallet" whenever you want the agent to create your IIdentityV2 shared vault`,
        ],
        metrics: [
          { label: 'Unique iWallet', value: 'Not Created Yet' },
          { label: 'Suggested Name', value: String(parsed.suggestedAgentName || 'iwallet_user') },
          { label: 'Relayer Gas', value: relayerSuiFmt },
        ],
        transactions: [],
        objects: [],
      };
    }

    const heldTokens = Array.isArray(parsed.tokens) ? parsed.tokens : [];
    const vaultId = String(parsed.identityId || parsed.iwalletAddress || parsed.agentAddress);
    const botSuiFmt = String(parsed.sui.formattedBalance || '0 SUI');
    const suinsLabel = parsed.suinsName ? ` • SuiNS: ${parsed.suinsName}` : '';
    return {
      type: 'RECEIVE',
      title: `iWallet IIdentityV2 Vault Address, SuiNS & Balances`,
      subtitle: `Shared IIdentityV2 Address: ${vaultId}${suinsLabel}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Inspected your unique iWallet IIdentityV2 shared object (${parsed.agentName}) on Sui Testnet`,
        `iWallet Address (IIdentityV2): ${vaultId}`,
        ...(parsed.suinsName
          ? [
              `Connected SuiNS Domain: ${parsed.suinsName}${parsed.suinsSubname && parsed.suinsSubname !== parsed.suinsName ? ` (${parsed.suinsSubname})` : ''} → ${vaultId}`,
            ]
          : []),
        `Verified iWallet staged_balances Bag: SUI (${botSuiFmt}), USDC (${parsed.usdc?.formattedBalance || '0 USDC'}) & ${heldTokens.length} custom token(s)`,
      ],
      metrics: [
        { label: 'iWallet SUI', value: botSuiFmt },
        { label: 'iWallet USDC', value: String(parsed.usdc?.formattedBalance || '0 USDC') },
        ...(parsed.suinsName ? [{ label: 'SuiNS Name', value: String(parsed.suinsName) }] : []),
        { label: 'Custom Tokens', value: `${heldTokens.length} Held` },
        { label: 'Policy Cap', value: `${parsed.activePolicy?.budgetCapSui ?? 0.5} SUI` },
      ],
      transactions: [],
      objects: [
        ...(parsed.suinsName
          ? [
              {
                label: `iWallet SuiNS Domain (Send Funds Here to Fund iWallet)`,
                id: String(parsed.suinsName),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${vaultId}`,
              },
            ]
          : []),
        {
          label: `iWallet IIdentityV2 Address (${parsed.agentName})`,
          id: vaultId,
          suiscanUrl: `https://suiscan.xyz/testnet/object/${vaultId}`,
        },
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
        ...heldTokens.map((t: any) => ({
          label: `$${t.symbol} Balance: ${t.balanceFormatted}`,
          id: String(t.coinObjectIds?.[0] || t.coinType),
          suiscanUrl: t.coinObjectIds?.[0]
            ? `https://suiscan.xyz/testnet/object/${t.coinObjectIds[0]}`
            : undefined,
        })),
      ],
    };
  }

  if (step.tool === 'register_iwallet_suins' && parsed.identityId) {
    const suinsName = String(parsed.suinsName || '');
    const suinsSubname = String(parsed.suinsSubname || '');
    const identityId = String(parsed.identityId || parsed.iwalletAddress || '');
    return {
      type: 'RECEIVE',
      title: `iWallet SuiNS Connection Receipt — ${suinsName}`,
      subtitle: `${suinsName} → ${identityId}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Registered & linked SuiNS domain "${suinsName}"${suinsSubname && suinsSubname !== suinsName ? ` and subname "${suinsSubname}"` : ''} on Sui Testnet`,
        `Bound SuiNS targetAddress directly to your iWallet IIdentityV2 shared object (${identityId})`,
        `You can now fund your iWallet simply by sending SUI, USDC, or any token to "${suinsName}"`,
      ],
      metrics: [
        { label: 'SuiNS Domain', value: suinsName },
        ...(suinsSubname && suinsSubname !== suinsName
          ? [{ label: 'SuiNS Subname', value: suinsSubname }]
          : []),
        { label: 'Target Vault', value: 'IIdentityV2 ✓' },
      ],
      transactions: parsed.digest
        ? [
            {
              label: 'SuiNS Register & Link Tx',
              digest: String(parsed.digest),
              suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.digest}`,
            },
          ]
        : [],
      objects: [
        {
          label: 'Connected SuiNS Domain (Fund iWallet via SuiNS)',
          id: suinsName,
          suiscanUrl: `https://suiscan.xyz/testnet/object/${identityId}`,
        },
        ...(suinsSubname && suinsSubname !== suinsName
          ? [
              {
                label: 'Connected SuiNS Subname',
                id: suinsSubname,
              },
            ]
          : []),
        {
          label: `Target iWallet IIdentityV2 Shared Object (${parsed.agentName})`,
          id: identityId,
          suiscanUrl: `https://suiscan.xyz/testnet/object/${identityId}`,
        },
        ...(parsed.nftId
          ? [
              {
                label: 'SuinsRegistration NFT Object ID',
                id: String(parsed.nftId),
                suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.nftId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'resolve_suins_name' && parsed.name) {
    const targetAddr = String(parsed.targetAddress || 'Not Resolved');
    return {
      type: 'RECEIVE',
      title: `SuiNS Resolution — ${parsed.name}`,
      subtitle: parsed.found
        ? `Resolves to ${targetAddr}${parsed.isIWalletVault ? ' (iWallet IIdentityV2 Vault)' : ''}`
        : `Domain "${parsed.name}" is not registered on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Queried SuiNS Registry on Sui Testnet for "${parsed.name}"`,
        parsed.found
          ? `Resolved targetAddress → ${targetAddr}`
          : `No active SuiNS record found for "${parsed.name}"`,
        ...(parsed.isIWalletVault
          ? [
              `Verified target is an on-chain iWallet IIdentityV2 shared vault (${parsed.agentName || 'iWallet'})`,
            ]
          : []),
      ],
      metrics: [
        { label: 'SuiNS Name', value: String(parsed.name) },
        { label: 'Status', value: parsed.found ? 'RESOLVED ✓' : 'AVAILABLE' },
        {
          label: 'Vault Type',
          value: parsed.isIWalletVault ? 'IIdentityV2 ✓' : 'Standard Address',
        },
      ],
      transactions: [],
      objects: [
        {
          label: 'SuiNS Domain',
          id: String(parsed.name),
        },
        ...(parsed.targetAddress
          ? [
              {
                label: parsed.isIWalletVault
                  ? `Target iWallet IIdentityV2 Vault (${parsed.agentName || 'iWallet'})`
                  : 'Target Sui Address',
                id: targetAddr,
                suiscanUrl: parsed.isIWalletVault
                  ? `https://suiscan.xyz/testnet/object/${targetAddr}`
                  : `https://suiscan.xyz/testnet/account/${targetAddr}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'request_deposit_to_iwallet' && parsed.identityId) {
    const assetSym = String(parsed.asset || args.asset || 'SUI').toUpperCase();
    const amt = String(parsed.amount || args.amount || '0.1');
    return {
      type: 'RECEIVE',
      title: `iWallet Ambient Receive — ${amt} $${assetSym}`,
      subtitle: `Routing ${amt} $${assetSym} into your unique Bot IIdentityV2 Vault (${parsed.suinsName || parsed.agentName})`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Resolved your unique bot iWallet IIdentityV2 vault (${parsed.suinsName ? `${parsed.suinsName} → ` : ''}${parsed.identityId})`,
        `Prepared deposit of ${amt} $${assetSym} into IIdentityV2 staged_balances Bag (prototype::deposit_coin_v2)`,
        `Approve in Slush Wallet (or send directly to "${parsed.suinsName || parsed.identityId}")`,
      ],
      metrics: [
        { label: 'Direction', value: 'AMBIENT RECEIVE ↙' },
        ...(parsed.suinsName ? [{ label: 'SuiNS Name', value: String(parsed.suinsName) }] : []),
        { label: 'Bot Vault', value: String(parsed.agentName || 'bot') },
        { label: 'Amount', value: `${amt} $${assetSym}` },
      ],
      transactions: [],
      objects: [
        ...(parsed.suinsName
          ? [
              {
                label: 'Your iWallet SuiNS Name (Send Funds Here)',
                id: String(parsed.suinsName),
              },
            ]
          : []),
        {
          label: `Your Bot IIdentityV2 Vault Deposit ID (${parsed.agentName})`,
          id: String(parsed.identityId),
          suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.identityId}`,
        },
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment (LE)',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'create_agent_iwallet' && parsed.identityId) {
    const capSui = (Number(parsed.budgetCapMist || 500_000_000) / 1_000_000_000).toFixed(2);
    return {
      type: 'POLICY',
      title: `Unique Bot iWallet IIdentityV2 Receipt — ${parsed.suinsName || parsed.agentName}`,
      subtitle: `Dedicated Groth16 ZK Vault & SuiNS (${parsed.suinsName || parsed.agentName}) provisioned on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        parsed.custodyMode === 'agent-seal'
          ? `Threshold-encrypted Poseidon spend credential via Mysten Seal (autonomous MCP proving)`
          : parsed.custodyMode === 'user-machine'
          ? `Poseidon spend secret generated on user machine; public identity_hash verified on-chain`
          : `Generated unique Poseidon witness w = Poseidon(zk_secret, salt) & identity_hash = Poseidon(w)`,
        parsed.custodyMode === 'agent-seal'
          ? `Passkey owner retains exclusive guardrail control (spending caps, allowlist, sweeps)`
          : parsed.custodyMode === 'user-machine'
          ? `Zero secrets or ciphertexts stored on backend server / DB`
          : `Encrypted bot credentials cleanly with user-local custody`,
        `Minted & shared dedicated IIdentityV2 vault via prototype::create_iidentity_for_owner_v2`,
        ...(parsed.suinsName
          ? [
              `Connected SuiNS domain "${parsed.suinsName}" pointing targetAddress → ${parsed.identityId}`,
            ]
          : []),
        `Attached ${capSui} SUI spending policy & allowlist on-chain`,
      ],
      metrics: [
        { label: 'Bot Account', value: String(parsed.agentName) },
        ...(parsed.suinsName ? [{ label: 'SuiNS Name', value: String(parsed.suinsName) }] : []),
        { label: 'Policy Cap', value: `${capSui} SUI` },
        { label: 'ZK Identity', value: 'Unique Poseidon ✓' },
      ],
      transactions: [
        ...(parsed.createDigest
          ? [
              {
                label: 'Create IIdentityV2 Tx',
                digest: String(parsed.createDigest),
                suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.createDigest}`,
              },
            ]
          : []),
        ...(parsed.policyDigest
          ? [
              {
                label: 'Set Policy V2 Tx',
                digest: String(parsed.policyDigest),
                suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.policyDigest}`,
              },
            ]
          : []),
        ...(parsed.suinsDigest
          ? [
              {
                label: 'Connect SuiNS Tx',
                digest: String(parsed.suinsDigest),
                suiscanUrl: `https://suiscan.xyz/testnet/tx/${parsed.suinsDigest}`,
              },
            ]
          : []),
      ],
      objects: [
        ...(parsed.suinsName
          ? [
              {
                label: 'Connected iWallet SuiNS Domain',
                id: String(parsed.suinsName),
              },
            ]
          : []),
        {
          label: `Bot IIdentityV2 Vault (${parsed.agentName})`,
          id: String(parsed.identityId),
          suiscanUrl: `https://suiscan.xyz/testnet/object/${parsed.identityId}`,
        },
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment (LE)',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
        ...(parsed.userAddress
          ? [
              {
                label: 'Owner User Wallet',
                id: String(parsed.userAddress),
                suiscanUrl: `https://suiscan.xyz/testnet/account/${parsed.userAddress}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'get_iwallet_onchain_history' && Array.isArray(parsed.transactions)) {
    const txs = parsed.transactions as Array<Record<string, any>>;
    const vaultId = String(parsed.identityId || '');
    const suinsLabel = parsed.suinsName ? `${parsed.suinsName} • ` : '';
    return {
      type: 'OTHER',
      title: `On-Chain iWallet History (${txs.length} Tx)`,
      subtitle: `${suinsLabel}Sui Testnet GraphQL audit for ${vaultId ? `${vaultId.slice(0, 8)}...${vaultId.slice(-4)}` : 'IIdentityV2'}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: txs.slice(0, 8).map((t) => String(t.summary || `${t.protocol}: ${t.action}`)),
      metrics: [
        { label: 'Transactions', value: `${txs.length} Found` },
        { label: 'Fetched', value: String(parsed.totalFetched ?? txs.length) },
        { label: 'Has More', value: parsed.hasMoreOnChain ? 'Yes' : 'Complete ✓' },
      ],
      transactions: txs.slice(0, 20).map((t) => ({
        label: String(t.summary || `${t.protocol}:${t.action}`),
        digest: String(t.digest || ''),
        suiscanUrl: String(t.suiscanUrl || `https://suiscan.xyz/testnet/tx/${t.digest}`),
      })),
      objects: vaultId
        ? [
            {
              label: `iWallet IIdentityV2 Vault`,
              id: vaultId,
              suiscanUrl: `https://suiscan.xyz/testnet/object/${vaultId}`,
            },
          ]
        : [],
    };
  }

  if (step.tool === 'remember_user_fact' && parsed.saved && parsed.fact) {
    const fact = parsed.fact as Record<string, any>;
    const sem = parsed.semanticMemory as Record<string, any> | null;
    const scope = (parsed.scope as Record<string, any>) || {};
    const agentId = String(scope.agentIdentityId || fact.agentIdentityId || '');
    const userKey = String(scope.userKey || fact.userKey || '');
    return {
      type: 'OTHER',
      title: `Agent Memory Logged — ${fact.factKey}`,
      subtitle: `Saved strictly to this Agent → User SQL Fact & pgvector store`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Logged SQL fact [${fact.category}] ${fact.factKey} = ${fact.factValue} in Supabase agent_user_facts`,
        sem
          ? `Embedded 1536d vector [${sem.memoryType}] in Supabase agent_semantic_memories (HNSW indexed)`
          : `Pinned deterministic SQL fact for automatic pre-turn recall`,
        `Verified strict tenancy lock (${agentId.slice(0, 10)}... => ${userKey.slice(0, 12)}...)`,
      ],
      metrics: [
        { label: 'Fact Key', value: String(fact.factKey) },
        { label: 'Value', value: String(fact.factValue).slice(0, 48) },
        { label: 'SQL Table', value: 'agent_user_facts ✓' },
        { label: 'pgvector', value: sem ? '1536d Embedded ✓' : 'SQL Fact Only' },
      ],
      transactions: [],
      objects: agentId.startsWith('0x')
        ? [
            {
              label: 'Bound Agent IIdentityV2 Vault',
              id: agentId,
              suiscanUrl: `https://suiscan.xyz/testnet/object/${agentId}`,
            },
          ]
        : [],
    };
  }

  if (
    step.tool === 'recall_agent_memory' &&
    (Array.isArray(parsed.facts) || Array.isArray(parsed.semanticMemories))
  ) {
    const facts = (parsed.facts as Array<Record<string, any>>) || [];
    const sems = (parsed.semanticMemories as Array<Record<string, any>>) || [];
    const scope = (parsed.scope as Record<string, any>) || {};
    const agentId = String(scope.agentIdentityId || '');
    return {
      type: 'OTHER',
      title: `Agent Memory Recall (${facts.length} SQL • ${sems.length} Vector)`,
      subtitle: `Hybrid Supabase SQL + pgvector HNSW search for "${String(args.query || '')}"`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        ...facts.slice(0, 4).map((f) => `SQL Fact: ${f.factKey} = ${f.factValue}`),
        ...sems
          .slice(0, 4)
          .map(
            (m) =>
              `Vector (${m.similarity !== undefined ? `${Math.round(Number(m.similarity) * 100)}%` : m.memoryType}): ${m.content}`
          ),
        ...(facts.length === 0 && sems.length === 0
          ? ['No matching facts or semantic memories stored yet for this Agent → User scope']
          : []),
      ],
      metrics: [
        { label: 'SQL Facts', value: String(facts.length) },
        { label: 'Vector Hits', value: String(sems.length) },
        { label: 'Isolation', value: 'Agent → User ✓' },
      ],
      transactions: [],
      objects: agentId.startsWith('0x')
        ? [
            {
              label: 'Bound Agent IIdentityV2 Vault',
              id: agentId,
              suiscanUrl: `https://suiscan.xyz/testnet/object/${agentId}`,
            },
          ]
        : [],
    };
  }

  if (step.tool === 'forget_user_memory' && parsed.ok) {
    const df = Number(parsed.deletedFacts ?? 0);
    const ds = Number(parsed.deletedSemantic ?? 0);
    return {
      type: 'OTHER',
      title: `Agent Memory Updated — Forgot ${df + ds} Item(s)`,
      subtitle: `Removed from this Agent → User Supabase store`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Deleted ${df} SQL fact(s) from agent_user_facts`,
        `Deleted ${ds} vector embedding(s) from agent_semantic_memories`,
      ],
      metrics: [
        { label: 'Deleted Facts', value: String(df) },
        { label: 'Deleted Vectors', value: String(ds) },
      ],
      transactions: [],
      objects: [],
    };
  }

  return null;
}
