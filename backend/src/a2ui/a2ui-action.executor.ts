import { normalizePublicProjectUrl } from '../nft/nft-template-compiler.js';
import { sanitizeSelectedNftArtwork } from '../agent/agent.service.js';
import type { A2UIActionEnvelope } from './a2ui.types.js';

export interface MappedMcpToolCall {
  toolName:
    | 'mint_nft'
    | 'launch_nft_collection'
    | 'update_nft_collection'
    | 'purchase_kiosk_nft'
    | 'reveal_nft_collection'
    | 'execute_spot_swap'
    | 'place_deepbook_limit_order'
    | 'start_autopilot_session'
    | 'run_autopilot_scan'
    | 'pause_autopilot_to_yield'
    | 'recall_autopilot_session'
    | 'place_polymarket_bet'
    | 'naira_onramp_create'
    | 'stage_received_assets';
  toolArgs: Record<string, unknown>;
  userSummary: string;
}

function asTrimmedString(val: unknown, maxLen = 200): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function asBoundedNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function extractArtworkToolArgs(rawArtwork: unknown): Record<string, unknown> {
  const sanitized = sanitizeSelectedNftArtwork(rawArtwork);
  if (!sanitized) return {};

  if (sanitized.mode === 'upload' && sanitized.customImageUrls?.length) {
    return {
      customImageUrls: sanitized.customImageUrls,
    };
  }

  return {
    ...(sanitized.dicebearStyle ? { dicebearStyle: sanitized.dicebearStyle } : {}),
    ...(sanitized.dicebearSeedPrefix ? { dicebearSeedPrefix: sanitized.dicebearSeedPrefix } : {}),
    ...(sanitized.dicebearEditionSeeds?.length
      ? { dicebearEditionSeeds: sanitized.dicebearEditionSeeds }
      : {}),
    ...(sanitized.dicebearPaletteId ? { dicebearPaletteId: sanitized.dicebearPaletteId } : {}),
    ...(sanitized.dicebearBackground ? { dicebearBackground: sanitized.dicebearBackground } : {}),
    ...(sanitized.dicebearFormat ? { dicebearFormat: sanitized.dicebearFormat } : {}),
    ...(sanitized.dicebearAnimated !== undefined ? { dicebearAnimated: sanitized.dicebearAnimated } : {}),
    ...(sanitized.expressionPreset ? { expressionPreset: sanitized.expressionPreset } : {}),
    ...(sanitized.expressionMotion ? { expressionMotion: sanitized.expressionMotion } : {}),
    ...(typeof sanitized.expressionSpeed === 'number'
      ? { expressionSpeed: sanitized.expressionSpeed }
      : {}),
    ...(sanitized.expressionCustomFrames?.length
      ? { expressionCustomFrames: sanitized.expressionCustomFrames }
      : {}),
  };
}

/**
 * Deterministically maps a validated A2UI v1.0 `renderer_to_agent` action envelope directly
 * to a canonical iWallet MCP tool call — zero LLM prompt re-parsing, zero dropped parameters.
 */
export function mapA2UIActionToMcpTool(envelope: A2UIActionEnvelope): MappedMcpToolCall | null {
  const ctx = envelope.context || {};
  const form =
    ctx.form && typeof ctx.form === 'object' && !Array.isArray(ctx.form)
      ? (ctx.form as Record<string, unknown>)
      : ctx;
  const artwork = ctx.artwork;

  switch (envelope.actionName) {
    case 'nft.mint': {
      const name = asTrimmedString(form.name, 96);
      const description = asTrimmedString(form.description, 400);
      const tier = asTrimmedString(form.tier, 48) || 'Standard';
      const quantity = Math.floor(asBoundedNumber(form.quantity, 1, 10, 1));
      const recipientAddress = asTrimmedString(form.recipientAddress, 120);
      const inviteCode = asTrimmedString(form.inviteCode, 120);
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef, 120);
      const lockInKiosk = Boolean(form.lockInKiosk);
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = normalizePublicProjectUrl(rawUrl);
      if (rawUrl && !projectUrl) {
        throw new Error(
          'Please enter a valid public project or organization website URL (e.g. https://yourproject.xyz) or leave it blank.'
        );
      }
      const artArgs = extractArtworkToolArgs(artwork);
      const rawArtObj = artwork && typeof artwork === 'object' ? (artwork as Record<string, unknown>) : null;
      if (rawArtObj?.mode === 'upload' && !artArgs.customImageUrls) {
        throw new Error(
          'Please upload an image or add a direct image URL in the My Picture / URL tab before minting.'
        );
      }

      const toolArgs: Record<string, unknown> = {
        ...(collectionRef ? { collectionRef } : {}),
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
        ...(inviteCode ? { inviteCode } : {}),
        tier,
        quantity,
        ...(recipientAddress ? { recipientAddress } : { lockInKiosk }),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...artArgs,
      };

      const label = name ? `"${name}"` : `${quantity > 1 ? `${quantity} NFTs` : 'an NFT'}`;
      const toSuffix = recipientAddress ? ` to ${recipientAddress}` : '';
      const linkSuffix = projectUrl ? ` (${projectUrl})` : '';
      return {
        toolName: 'mint_nft',
        toolArgs,
        userSummary: `Mint ${quantity > 1 && name ? `${quantity}x ` : ''}${label}${toSuffix}${linkSuffix}`,
      };
    }

    case 'nft.launch_collection': {
      const name = asTrimmedString(form.name, 96);
      if (!name) {
        throw new Error('Please enter a Collection / Drop Name before launching.');
      }
      const symbol = asTrimmedString(form.symbol, 16).toUpperCase();
      const description = asTrimmedString(form.description, 400);
      const templateKind = asTrimmedString(form.templateKind, 32) || 'collectible_pfp';
      const mintAccess = asTrimmedString(form.mintAccess, 32);
      const allowlist = asTrimmedString(form.allowlist, 1000);
      const inviteCode = asTrimmedString(form.inviteCode, 120);
      const requiredCollectionRef = asTrimmedString(form.requiredCollectionRef, 160);
      const minSuiBalance = asBoundedNumber(form.minSuiBalance, 0, 1_000_000, 0);
      const maxPerWallet = Math.floor(asBoundedNumber(form.maxPerWallet, 0, 100_000, 0));
      const requireSuiNsHandle = Boolean(form.requireSuiNsHandle);
      const policySummary = asTrimmedString(form.policySummary, 280);
      const maxSupply = Math.floor(asBoundedNumber(form.maxSupply, 0, 1_000_000, 100));
      const mintPriceSui = asBoundedNumber(form.mintPriceSui, 0, 100_000, 0);
      const royaltyPct = asBoundedNumber(form.royaltyPct, 0, 25, 5);
      const isSoulbound = templateKind === 'soulbound_badge';
      const lockInKioskDefault = isSoulbound ? false : Boolean(form.lockInKioskDefault);
      const mutableMetadata = form.mutableMetadata !== false;
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = normalizePublicProjectUrl(rawUrl);
      if (rawUrl && !projectUrl) {
        throw new Error(
          'Please enter a valid public company, DAO, or project website URL (e.g. https://acme.xyz) or leave it blank.'
        );
      }
      const artArgs = extractArtworkToolArgs(artwork);
      const rawArtObj = artwork && typeof artwork === 'object' ? (artwork as Record<string, unknown>) : null;
      if (rawArtObj?.mode === 'upload' && !artArgs.customImageUrls) {
        throw new Error(
          'Please upload your collection image(s) or add a direct image URL before launching.'
        );
      }

      const toolArgs: Record<string, unknown> = {
        name,
        ...(symbol ? { symbol } : {}),
        ...(description ? { description } : {}),
        templateKind,
        ...(mintAccess ? { mintAccess } : {}),
        ...(allowlist ? { allowlist } : {}),
        ...(inviteCode ? { inviteCode } : {}),
        ...(requiredCollectionRef ? { requiredCollectionRef } : {}),
        ...(minSuiBalance > 0 ? { minSuiBalance } : {}),
        ...(maxPerWallet > 0 ? { maxPerWallet } : {}),
        ...(requireSuiNsHandle ? { requireSuiNsHandle: true } : {}),
        ...(policySummary ? { policySummary } : {}),
        maxSupply,
        mintPriceSui,
        royaltyPct: isSoulbound ? 0 : royaltyPct,
        lockInKioskDefault,
        mutableMetadata,
        ...(isSoulbound ? { transferable: false } : {}),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...artArgs,
      };

      const linkSuffix = projectUrl ? ` (${projectUrl})` : '';
      return {
        toolName: 'launch_nft_collection',
        toolArgs,
        userSummary: `Launch "${name}"${symbol ? ` ($${symbol})` : ''} NFT collection${linkSuffix}`,
      };
    }

    case 'nft.update_collection': {
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef, 120);
      if (!collectionRef) {
        throw new Error('Missing collectionRef for collection update.');
      }
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = rawUrl ? normalizePublicProjectUrl(rawUrl) : null;
      if (rawUrl && !projectUrl) {
        throw new Error('Please enter a valid public project website URL (e.g. https://acme.xyz).');
      }
      const mintAccess = asTrimmedString(form.mintAccess, 32);
      const allowlist = form.allowlist !== undefined ? asTrimmedString(form.allowlist, 1000) : undefined;
      const inviteCode = form.inviteCode !== undefined ? asTrimmedString(form.inviteCode, 120) : undefined;
      const requiredCollectionRef =
        form.requiredCollectionRef !== undefined
          ? asTrimmedString(form.requiredCollectionRef, 160)
          : undefined;
      const toolArgs: Record<string, unknown> = {
        collectionRef,
        ...(form.description !== undefined ? { description: asTrimmedString(form.description, 400) } : {}),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...(form.mintPaused !== undefined ? { mintPaused: Boolean(form.mintPaused) } : {}),
        ...(mintAccess ? { mintAccess } : {}),
        ...(allowlist !== undefined ? { allowlist } : {}),
        ...(inviteCode !== undefined ? { inviteCode } : {}),
        ...(form.clearInviteCode ? { clearInviteCode: true } : {}),
        ...(requiredCollectionRef !== undefined ? { requiredCollectionRef } : {}),
        ...(form.minSuiBalance !== undefined
          ? { minSuiBalance: asBoundedNumber(form.minSuiBalance, 0, 1_000_000, 0) }
          : {}),
        ...(form.maxPerWallet !== undefined
          ? { maxPerWallet: Math.floor(asBoundedNumber(form.maxPerWallet, 0, 100_000, 0)) }
          : {}),
        ...(form.requireSuiNsHandle !== undefined
          ? { requireSuiNsHandle: Boolean(form.requireSuiNsHandle) }
          : {}),
        ...(form.mintPriceSui !== undefined
          ? { mintPriceSui: asBoundedNumber(form.mintPriceSui, 0, 100_000, 0) }
          : {}),
        ...(form.royaltyPct !== undefined
          ? { royaltyPct: asBoundedNumber(form.royaltyPct, 0, 25, 5) }
          : {}),
      };
      return {
        toolName: 'update_nft_collection',
        toolArgs,
        userSummary: `Update NFT collection "${collectionRef}"${projectUrl ? ` website to ${projectUrl}` : ''}`,
      };
    }

    case 'nft.purchase_listing': {
      const nftRef = asTrimmedString(form.nftRef || form.nftId || ctx.nftRef || ctx.nftId, 160);
      if (!nftRef) {
        throw new Error('Missing nftRef for Kiosk NFT purchase.');
      }
      const nftName = asTrimmedString(form.nftName || ctx.nftName, 120) || nftRef;
      const sellerKioskId = asTrimmedString(
        form.sellerKioskId || ctx.sellerKioskId || form.kioskId || ctx.kioskId,
        160
      );
      const nftType = asTrimmedString(form.nftType || ctx.nftType, 260);
      const priceNum = Number(form.priceSui ?? ctx.priceSui);
      const priceSuffix = Number.isFinite(priceNum) && priceNum > 0 ? ` for ${priceNum} SUI` : '';
      return {
        toolName: 'purchase_kiosk_nft',
        toolArgs: {
          nftRef,
          lockInBuyerKiosk: form.lockInBuyerKiosk !== false,
          ...(sellerKioskId ? { sellerKioskId } : {}),
          ...(nftType ? { nftType } : {}),
          ...(Number.isFinite(priceNum) && priceNum > 0 ? { priceSui: priceNum } : {}),
        },
        userSummary: `Buy "${nftName}"${priceSuffix}`,
      };
    }

    case 'nft.instant_mint': {
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef || ctx.collectionId, 160);
      if (!collectionRef) {
        throw new Error('Missing collectionRef for instant drop mint.');
      }
      const collectionName = asTrimmedString(form.collectionName || ctx.collectionName, 120) || collectionRef;
      const quantity = Math.floor(asBoundedNumber(form.quantity ?? ctx.quantity, 1, 10, 1));
      const inviteCode = asTrimmedString(form.inviteCode ?? ctx.inviteCode, 120);
      const phaseId = asTrimmedString(form.phaseId ?? ctx.phaseId, 80);
      const lockInKiosk = form.lockInKiosk === true;
      return {
        toolName: 'mint_nft',
        toolArgs: {
          collectionRef,
          quantity,
          ...(inviteCode ? { inviteCode } : {}),
          ...(phaseId ? { phaseId } : {}),
          ...(lockInKiosk ? { lockInKiosk: true } : {}),
        },
        userSummary: `Mint ${quantity}x from "${collectionName}"`,
      };
    }

    case 'nft.reveal_collection': {
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef || ctx.collectionId, 160);
      if (!collectionRef) {
        throw new Error('Missing collectionRef for collection reveal.');
      }
      const collectionName = asTrimmedString(form.collectionName || ctx.collectionName, 120) || collectionRef;
      return {
        toolName: 'reveal_nft_collection',
        toolArgs: { collectionRef },
        userSummary: `Reveal mystery editions in "${collectionName}"`,
      };
    }

    case 'trade.execute_swap_plan': {
      const fromAsset = asTrimmedString(form.fromAsset || ctx.fromAsset, 32).toUpperCase();
      const toAsset = asTrimmedString(form.toAsset || ctx.toAsset, 32).toUpperCase();
      const amount = asBoundedNumber(form.amount ?? ctx.amount, 0.0001, 100_000, 0);
      const slippageBps = Math.floor(asBoundedNumber(form.slippageBps ?? ctx.slippageBps, 10, 500, 100));
      if (!fromAsset || !toAsset || amount <= 0) {
        throw new Error('Missing valid fromAsset, toAsset, or amount for guarded trade swap.');
      }
      return {
        toolName: 'execute_spot_swap',
        toolArgs: {
          fromAsset,
          toAsset,
          amount,
          slippageBps,
        },
        userSummary: `Execute guarded best-route swap: ${amount} ${fromAsset} → ${toAsset}`,
      };
    }

    case 'trade.place_limit_plan': {
      const baseAsset = asTrimmedString(form.baseAsset || ctx.baseAsset, 32).toUpperCase();
      const quoteAsset = asTrimmedString(form.quoteAsset || ctx.quoteAsset, 32).toUpperCase() || 'USDC';
      const price = asBoundedNumber(form.price ?? ctx.price, 0.000001, 1_000_000, 0);
      const quantity = asBoundedNumber(form.quantity ?? ctx.quantity, 0.0001, 1_000_000, 0);
      if (!baseAsset || price <= 0 || quantity <= 0) {
        throw new Error('Missing valid baseAsset, price, or quantity for guarded pullback limit order.');
      }
      return {
        toolName: 'place_deepbook_limit_order',
        toolArgs: {
          baseAsset,
          quoteAsset,
          side: 'BUY',
          price,
          quantity,
        },
        userSummary: `Place guarded DeepBook BUY limit: ${quantity} ${baseAsset} @ $${price}`,
      };
    }

    case 'autopilot.start': {
      const amountUsd = asBoundedNumber(form.amountUsd ?? ctx.amountUsd, 10, 1_000_000, 0);
      if (amountUsd < 10) {
        throw new Error('Please enter a stake amount of at least $10 USD.');
      }
      const dailyTargetUsd = asBoundedNumber(
        form.dailyTargetUsd ?? ctx.dailyTargetUsd,
        0.5,
        100_000,
        Math.max(1, Number((amountUsd * 0.02).toFixed(2)))
      );
      const rawTier = asTrimmedString(form.riskTier || ctx.riskTier, 24).toUpperCase();
      const riskTier =
        rawTier === 'CONSERVATIVE' || rawTier === 'MODERATE' || rawTier === 'AGGRESSIVE'
          ? rawTier
          : 'MODERATE';
      const rawProto = asTrimmedString(
        form.safeHarborProtocol || ctx.safeHarborProtocol,
        32
      ).toLowerCase();
      const allowedProtos = new Set([
        'steamm',
        'turbos',
        'momentum',
        'kriya',
        'flowx',
        'magma_ferra',
        'aftermath_lst',
      ]);
      const safeHarborProtocol = allowedProtos.has(rawProto) ? rawProto : undefined;
      const durationHours = Math.floor(
        asBoundedNumber(form.durationHours ?? ctx.durationHours, 1, 24 * 90, 24 * 14)
      );
      return {
        toolName: 'start_autopilot_session',
        toolArgs: {
          amountUsd,
          dailyTargetUsd,
          riskTier,
          ...(safeHarborProtocol ? { safeHarborProtocol } : {}),
          durationHours,
        },
        userSummary: `Stake $${amountUsd} into Autopilot (${riskTier} · Safe Harbor Yield + 24/7 Micro-Margin Monitor)`,
      };
    }

    case 'autopilot.scan_now': {
      const sessionId = asTrimmedString(form.sessionId || ctx.sessionId, 80);
      return {
        toolName: 'run_autopilot_scan',
        toolArgs: {
          ...(sessionId ? { sessionId } : {}),
        },
        userSummary: 'Run live Autopilot margin scan & Safe Harbor yield check',
      };
    }

    case 'autopilot.pause_to_yield': {
      const sessionId = asTrimmedString(form.sessionId || ctx.sessionId, 80);
      return {
        toolName: 'pause_autopilot_to_yield',
        toolArgs: {
          action: 'pause',
          ...(sessionId ? { sessionId } : {}),
        },
        userSummary: 'Pause directional trades and park 100% of Autopilot funds in Safe Harbor yield',
      };
    }

    case 'autopilot.resume': {
      const sessionId = asTrimmedString(form.sessionId || ctx.sessionId, 80);
      return {
        toolName: 'pause_autopilot_to_yield',
        toolArgs: {
          action: 'resume',
          ...(sessionId ? { sessionId } : {}),
        },
        userSummary: 'Resume Autopilot 24/7 micro-margin monitoring',
      };
    }

    case 'autopilot.recall': {
      const sessionId = asTrimmedString(form.sessionId || ctx.sessionId, 80);
      return {
        toolName: 'recall_autopilot_session',
        toolArgs: {
          ...(sessionId ? { sessionId } : {}),
        },
        userSummary: 'Recall 100% of Autopilot staked capital + earnings back to my IIdentityV2 vault',
      };
    }

    case 'prediction.place_bet': {
      const marketRef = asTrimmedString(
        form.marketRef || ctx.marketRef || ctx.marketId || ctx.slug || ctx.question,
        180
      );
      if (!marketRef) return null;
      const outcome = asTrimmedString(form.outcome || ctx.outcome || 'YES', 64) || 'YES';
      const amountUsd = asBoundedNumber(form.amountUsd ?? ctx.amountUsd, 1, 100_000, 10);
      const rawChain = asTrimmedString(form.fundingChain || ctx.fundingChain || 'auto', 16).toLowerCase();
      const fundingChain = rawChain === 'sui' || rawChain === 'stellar' ? rawChain : 'auto';
      const fundingAsset = asTrimmedString(form.fundingAsset || ctx.fundingAsset, 24);
      const polygonAddress = asTrimmedString(form.polygonAddress || ctx.polygonAddress, 64);
      return {
        toolName: 'place_polymarket_bet',
        toolArgs: {
          marketRef,
          outcome,
          amountUsd,
          fundingChain,
          ...(fundingAsset ? { fundingAsset } : {}),
          ...(polygonAddress ? { polygonAddress } : {}),
        },
        userSummary: `Place $${amountUsd} ${outcome} bet on "${marketRef}"`,
      };
    }

    case 'wallet.fund_with_naira': {
      const rawChain = asTrimmedString(form.destinationChain || ctx.destinationChain || 'sui', 16).toLowerCase();
      const destinationChain: 'sui' | 'stellar' = rawChain === 'stellar' ? 'stellar' : 'sui';
      const rawAsset = asTrimmedString(form.asset || ctx.asset || 'USDC', 16).toUpperCase();
      const asset = destinationChain === 'stellar' && rawAsset === 'XLM' ? 'XLM' : 'USDC';
      const rawAmount = Number(form.amountCrypto ?? ctx.amountCrypto ?? form.amount ?? ctx.amount);
      const amountCrypto =
        Number.isFinite(rawAmount) && rawAmount > 0
          ? Math.max(0.5, Math.min(100_000, Number(rawAmount.toFixed(4))))
          : asset === 'XLM'
            ? 10
            : 2;
      return {
        toolName: 'naira_onramp_create',
        toolArgs: {
          destinationChain,
          asset,
          amountCrypto,
        },
        userSummary: `Fund my ${destinationChain === 'stellar' ? 'Stellar' : 'Sui'} vault with ${amountCrypto} ${asset} via ₦ Naira bank transfer`,
      };
    }

    case 'wallet.stage_received_assets': {
      return {
        toolName: 'stage_received_assets',
        toolArgs: {},
        userSummary: 'Sync and stage received coins into my Sui vault',
      };
    }

    case 'nft.select_collection':
    case 'nft.inspect_drop':
    case 'nft.open_launch_studio':
    case 'perps.open_position':
    case 'market.ask_ai':
    case 'surface.dismiss':
      return null;
  }
}
