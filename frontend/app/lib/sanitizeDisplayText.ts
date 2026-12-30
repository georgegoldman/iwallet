const FRONTEND_INTERNAL_ERROR_LEAK_RE =
  /(?:GAS_STATION_LOW_SUI|GAS_STATION_UNAVAILABLE|InsufficientGas|insufficient\s+MIST\s+for\s+gas|Transaction resolution failed|PGRST205|Could not find the table\s+'[^']+'\s+in the schema cache|MCP error -\d+|iwallet-[a-z0-9-]+-mcp|faucet\.sui\.io|deploymentMode\s*=|"_mcp"\s*:|"errorCode"\s*:|"ok"\s*:\s*false)/i;

function friendlyMessageForLeakedTool(toolOrText: string): string {
  const lower = toolOrText.toLowerCase();
  if (lower.includes('launch_nft_collection') || lower.includes('nft collection')) {
    return 'There was a problem trying to create your NFT collection. Please try again in a moment.';
  }
  if (lower.includes('mint_nft') || lower.includes('minting')) {
    return 'There was a problem trying to mint your NFT. Please try again in a moment.';
  }
  if (lower.includes('nft') || lower.includes('kiosk')) {
    return 'There was a problem completing that NFT action. Please try again in a moment.';
  }
  if (lower.includes('launch_and_tunnel')) {
    return 'There was a problem launching your token. Please try again in a moment.';
  }
  return 'There was a problem completing your request. Please try again in a moment.';
}

function formatCleanAmount(amountHuman?: unknown, asset?: unknown): string {
  const amt = String(amountHuman ?? '').trim();
  const sym = String(asset ?? '').trim().toUpperCase();
  if (!amt && !sym) return '';
  if (!amt) return sym;
  if (!sym) return amt;
  if (amt.toUpperCase().endsWith(sym)) return amt;
  return `${amt} ${sym}`;
}

function formatShortRecipient(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.endsWith('.sui')) {
    const label = clean.split('.')[0];
    return clean.includes('.iwallet.sui') && label ? `@${label}` : clean;
  }
  if (/^0x[a-f0-9]{12,}$/i.test(clean)) {
    return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
  }
  return clean;
}

export interface PendingIntentConversationalUi {
  cardTitle: string;
  preparingLabel: string;
  preparedDoneLabel: string;
  submittingLabel: string;
  bannerLabel: string;
  completedReply: (rawResult?: Record<string, any>) => string;
}

/**
 * Produces warm, conversational progress & completion strings for any pending intent
 * so users never see internal action slugs (`nft_gas_share`) or ZK/cryptographic jargon.
 */
export function describePendingZkIntentUi(
  intent: Record<string, any> | null | undefined
): PendingIntentConversationalUi {
  const action = String(intent?.action || '').trim().toLowerCase();
  const payload =
    intent?.actionPayload && typeof intent.actionPayload === 'object'
      ? (intent.actionPayload as Record<string, any>)
      : {};
  const method = String(payload.method || '').trim();
  const input =
    payload.input && typeof payload.input === 'object'
      ? (payload.input as Record<string, any>)
      : {};

  if (action === 'nft_gas_share') {
    const itemName = String(input.name || payload.collectionName || '').trim();
    if (method === 'launchCollection') {
      const named = itemName ? `"${itemName}" ` : '';
      return {
        cardTitle: itemName ? `Create ${itemName} Collection` : 'Create NFT Collection',
        preparingLabel: `Getting your ${named}NFT collection ready…`,
        preparedDoneLabel: 'Collection details ready',
        submittingLabel: `Publishing your ${named}NFT collection…`,
        bannerLabel: `Creating your ${named}NFT collection…`,
        completedReply: (rawResult) => {
          const finalName = String(rawResult?.collection?.name || itemName || '').trim();
          return finalName
            ? `All set — your "${finalName}" NFT collection is live!`
            : 'All set — your NFT collection is live!';
        },
      };
    }
    if (method === 'mintNft') {
      const named = itemName ? `"${itemName}"` : 'your NFT';
      return {
        cardTitle: itemName ? `Mint ${itemName}` : 'Mint NFT',
        preparingLabel: `Getting ${named} ready…`,
        preparedDoneLabel: 'Artwork & details ready',
        submittingLabel: `Minting ${named}…`,
        bannerLabel: `Minting ${named}…`,
        completedReply: () =>
          itemName ? `All set — "${itemName}" has been minted!` : 'All set — your NFT has been minted!',
      };
    }
    if (method === 'listNftInKiosk') {
      return {
        cardTitle: 'List NFT for Sale',
        preparingLabel: 'Getting your listing ready…',
        preparedDoneLabel: 'Listing details ready',
        submittingLabel: 'Putting your NFT up for sale…',
        bannerLabel: 'Listing your NFT for sale…',
        completedReply: () => 'All set — your NFT is now listed for sale!',
      };
    }
    if (method === 'delistNftFromKiosk') {
      return {
        cardTitle: 'Remove NFT Listing',
        preparingLabel: 'Updating your listing…',
        preparedDoneLabel: 'Ready to update',
        submittingLabel: 'Taking your NFT off the market…',
        bannerLabel: 'Removing your NFT listing…',
        completedReply: () => "All set — I've taken your NFT off the market.",
      };
    }
    if (method === 'purchaseNftFromKiosk') {
      return {
        cardTitle: 'Buy NFT',
        preparingLabel: 'Getting your NFT purchase ready…',
        preparedDoneLabel: 'Purchase details ready',
        submittingLabel: 'Completing your NFT purchase…',
        bannerLabel: 'Buying your NFT…',
        completedReply: () => 'All set — that NFT is now yours!',
      };
    }
    if (method === 'withdrawProfits') {
      return {
        cardTitle: 'Withdraw NFT Earnings',
        preparingLabel: 'Preparing your earnings withdrawal…',
        preparedDoneLabel: 'Ready to transfer',
        submittingLabel: 'Moving your earnings to your wallet…',
        bannerLabel: 'Moving your NFT earnings to your wallet…',
        completedReply: () => "All set — I've moved your NFT sales earnings to your wallet.",
      };
    }
    if (method === 'transferNft') {
      return {
        cardTitle: 'Send NFT',
        preparingLabel: 'Getting your NFT transfer ready…',
        preparedDoneLabel: 'Transfer details ready',
        submittingLabel: 'Sending your NFT over…',
        bannerLabel: 'Sending your NFT…',
        completedReply: () => 'All set — your NFT has been sent!',
      };
    }
    if (method === 'burnNft') {
      return {
        cardTitle: 'Remove NFT',
        preparingLabel: 'Getting things ready…',
        preparedDoneLabel: 'Ready',
        submittingLabel: 'Removing that NFT…',
        bannerLabel: 'Removing that NFT…',
        completedReply: () => 'Done — that NFT has been removed.',
      };
    }
    return {
      cardTitle: 'Update NFT',
      preparingLabel: 'Getting your NFT update ready…',
      preparedDoneLabel: 'Update details ready',
      submittingLabel: 'Saving your NFT changes…',
      bannerLabel: 'Updating your NFT…',
      completedReply: () => 'All set — your NFT has been updated!',
    };
  }

  if (action === 'send_asset') {
    const cleanAmt = formatCleanAmount(intent?.amountHuman, intent?.asset);
    const dest = formatShortRecipient(
      intent?.suinsRecipient || payload.recipientSuinsName || intent?.recipient
    );
    const toClause = dest ? ` to ${dest}` : '';
    return {
      cardTitle: cleanAmt ? `Send ${cleanAmt}` : 'Send Funds',
      preparingLabel: cleanAmt
        ? `Getting ${cleanAmt} ready to send${toClause}…`
        : 'Getting your transfer ready…',
      preparedDoneLabel: 'Transfer details ready',
      submittingLabel: cleanAmt ? `Sending ${cleanAmt}${toClause}…` : 'Sending your transfer…',
      bannerLabel: cleanAmt ? `Sending ${cleanAmt}${toClause}…` : 'Sending your transfer…',
      completedReply: (rawResult) => {
        const finalAmt = String(rawResult?.amountFormatted || cleanAmt || '').trim();
        return finalAmt
          ? `Done — sent ${finalAmt}${toClause}.`
          : `Done — your transfer${toClause} went through.`;
      },
    };
  }

  if (action === 'deepbook_swap') {
    const fromSym = String(payload.fromAsset || intent?.asset || 'SUI').trim().toUpperCase();
    const toSym = String(payload.toAsset || 'USDC').trim().toUpperCase();
    const inAmt = formatCleanAmount(payload.amount ?? intent?.amountHuman, fromSym);
    const pairLabel = inAmt ? `${inAmt} → ${toSym}` : `${fromSym} → ${toSym}`;
    return {
      cardTitle: `Swap ${pairLabel}`,
      preparingLabel: `Setting up your ${pairLabel} swap…`,
      preparedDoneLabel: 'Swap details ready',
      submittingLabel: `Swapping ${pairLabel}…`,
      bannerLabel: `Swapping ${pairLabel}…`,
      completedReply: (rawResult) => {
        const actualFrom = String(rawResult?.fromAsset || fromSym).toUpperCase();
        const actualTo = String(rawResult?.toAsset || toSym).toUpperCase();
        const actualIn = rawResult?.inputAmount ?? payload.amount ?? intent?.amountHuman ?? '';
        const inFormatted = formatCleanAmount(actualIn, actualFrom);
        const estOut = rawResult?.estimatedOutput;
        return estOut
          ? `Done — swapped ${inFormatted} for ~${estOut} ${actualTo}.`
          : `Done — swapped ${inFormatted} for ${actualTo}.`;
      },
    };
  }

  if (action === 'deepbook_limit_order') {
    const side = String(payload.side || 'BUY').trim().toUpperCase();
    const poolKey = String(payload.poolKey || '').trim();
    return {
      cardTitle: `${side === 'SELL' ? 'Sell' : 'Buy'} Limit Order`,
      preparingLabel: `Setting up your ${side.toLowerCase()} limit order…`,
      preparedDoneLabel: 'Order details ready',
      submittingLabel: `Placing your ${side.toLowerCase()} limit order…`,
      bannerLabel: `Placing your ${side.toLowerCase()} limit order…`,
      completedReply: (rawResult) => {
        const pKey = String(rawResult?.poolKey || poolKey || '').trim();
        const qty = rawResult?.quantity ?? payload.quantity ?? formatCleanAmount(intent?.amountHuman, intent?.asset);
        const price = rawResult?.price ?? payload.price ?? 'limit';
        return pKey
          ? `Done — placed your ${side.toLowerCase()} limit order on ${pKey} (${qty} @ ${price}).`
          : `Done — your ${side.toLowerCase()} limit order is placed.`;
      },
    };
  }

  if (action === 'launch_and_tunnel') {
    const rawSym = String(payload.tokenSymbol || '').trim().replace(/^\$/, '').toUpperCase();
    const label = rawSym ? `$${rawSym}` : 'your new token';
    return {
      cardTitle: rawSym ? `Launch $${rawSym}` : 'Launch Token',
      preparingLabel: `Getting ${label} ready to launch…`,
      preparedDoneLabel: 'Launch details ready',
      submittingLabel: `Launching ${label}…`,
      bannerLabel: `Launching ${label}…`,
      completedReply: () => `All set — ${label} is live!`,
    };
  }

  if (action === 'buy_from_curve' || action === 'sell_to_curve') {
    const isSell = action === 'sell_to_curve';
    const rawSym = String(payload.tokenSymbol || '').trim().replace(/^\$/, '').toUpperCase();
    const symLabel = rawSym ? `$${rawSym}` : 'your tokens';
    return {
      cardTitle: isSell ? `Sell ${symLabel}` : `Buy ${symLabel}`,
      preparingLabel: `Getting your ${isSell ? 'sale' : 'purchase'} ready…`,
      preparedDoneLabel: 'Trade details ready',
      submittingLabel: `${isSell ? 'Selling' : 'Buying'} ${symLabel}…`,
      bannerLabel: `${isSell ? 'Selling' : 'Buying'} ${symLabel}…`,
      completedReply: () =>
        isSell ? `Done — sold ${symLabel}!` : `Done — bought ${symLabel}!`,
    };
  }

  if (action === 'purchase_kiosk_nft') {
    return {
      cardTitle: 'Buy NFT',
      preparingLabel: 'Getting your NFT purchase ready…',
      preparedDoneLabel: 'Purchase details ready',
      submittingLabel: 'Completing your NFT purchase…',
      bannerLabel: 'Buying your NFT…',
      completedReply: () => 'All set — that NFT is now yours!',
    };
  }

  if (action === 'mint_paid_nft') {
    return {
      cardTitle: 'Mint NFT',
      preparingLabel: 'Getting your NFT ready…',
      preparedDoneLabel: 'Mint details ready',
      submittingLabel: 'Minting your NFT…',
      bannerLabel: 'Minting your NFT…',
      completedReply: () => 'All set — your NFT has been minted!',
    };
  }

  if (action === 'prediction_buy_shares') {
    return {
      cardTitle: 'Place Prediction',
      preparingLabel: 'Setting up your prediction…',
      preparedDoneLabel: 'Details ready',
      submittingLabel: 'Placing your prediction…',
      bannerLabel: 'Placing your prediction…',
      completedReply: () => 'All set — your prediction is in!',
    };
  }

  if (action === 'atomic_ptb_bundle') {
    const legs = Array.isArray(intent?.legsSummary)
      ? intent.legsSummary
      : Array.isArray(payload.legsSummary)
        ? payload.legsSummary
        : [];
    const count = legs.length || 2;
    return {
      cardTitle: `${count}-Step Request`,
      preparingLabel: `Getting all ${count} steps ready…`,
      preparedDoneLabel: `All ${count} steps ready`,
      submittingLabel: 'Finishing everything together…',
      bannerLabel: `Finishing all ${count} steps for you…`,
      completedReply: (rawResult) => {
        if (typeof rawResult?.summary === 'string' && rawResult.summary.trim()) {
          return sanitizeAgentDisplayText(rawResult.summary.trim());
        }
        if (typeof intent?.bundleSummary === 'string' && intent.bundleSummary.trim()) {
          return sanitizeAgentDisplayText(intent.bundleSummary.trim());
        }
        return `All set — completed all ${count} steps for you!`;
      },
    };
  }

  const fallbackAmt = formatCleanAmount(intent?.amountHuman, intent?.asset);
  return {
    cardTitle: fallbackAmt ? `Complete Request (${fallbackAmt})` : 'Complete Request',
    preparingLabel: 'Getting things ready…',
    preparedDoneLabel: 'Ready to finish',
    submittingLabel: 'Finishing up your request…',
    bannerLabel: 'Finishing up for you…',
    completedReply: () => 'All set — your request is complete!',
  };
}

function scrubConversationalDisplayJargon(text: string): string {
  let out = text;

  if (
    /^(?:i'm\s+|i\s+am\s+)?generating\s+(?:your\s+|a\s+)?(?:bn254\s+)?(?:groth16\s+)?(?:zk[- ]?(?:snark\s+)?)?proof\b/i.test(
      out
    )
  ) {
    if (/nft[_ ]gas[_ ]share/i.test(out) || /nft\s+collection/i.test(out)) {
      return "I'm getting your NFT ready right now — hang tight!";
    }
    const sendMatch = out.match(
      /transfer\s+of\s+(.+?)\s+to\s+(.+?)(?:\s+on\s+sui|\s+on-chain|\s+now|\.{1,3}|$)/i
    );
    if (sendMatch) {
      return `I'm sending ${sendMatch[1].trim()} to ${sendMatch[2].trim()} right now — just a moment.`;
    }
    const swapMatch = out.match(
      /swap(?:\s+of\s+(.+?))?(?:\s+on\s+deepbook|\s+on\s+sui|\s+on-chain|\s+now|\.{1,3}|$)/i
    );
    if (swapMatch && /swap/i.test(out)) {
      return swapMatch[1]
        ? `I'm swapping ${swapMatch[1].trim()} right now — just a moment.`
        : "I'm handling your swap right now — just a moment.";
    }
    return "I'm working on that for you right now — just a moment.";
  }

  if (/^executed\s+nft[_ ]gas[_ ]share\b/i.test(out)) {
    return 'All set — your NFT update is complete!';
  }
  const execSendMatch = out.match(/^executed\s+send[_ ]asset\s*\(([^)]+)\)/i);
  if (execSendMatch) {
    return `Done — sent ${execSendMatch[1].trim()}.`;
  }

  out = out
    .replace(
      /(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\s*[:=]?\s*[a-z_-]+?(?=emotion_(?:user|model)|[\s\].,!?;:]|$)/gi,
      ' '
    )
    .replace(/(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\b\s*[:=]?/gi, ' ')
    .replace(
      /\s+(?:autonomously\s+)?via\s+(?:your\s+)?(?:device\s+)?(?:bn254\s+)?(?:groth16\s+)?(?:zero[- ]knowledge|zk(?:[- ]snark)?)\s+(?:proofs?|keys?)(?=[.!,;:]|$)/gi,
      ''
    )
    .replace(/\bnft[_ ]gas[_ ]share\b/gi, 'NFT update')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^\s+/, '')
    .trim();

  return out;
}

/**
 * Defense-in-depth display sanitizer ensuring raw MCP JSON error envelopes or Sui/DB/RPC
 * internals (including already-persisted legacy history rows) NEVER render on screen.
 */
export function sanitizeAgentDisplayText(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace && firstBrace <= 48) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed.ok === false ||
          typeof parsed.errorCode === 'string' ||
          (parsed._mcp && (parsed.ok === false || typeof parsed.error === 'string')))
      ) {
        const toolHint = String(parsed._mcp?.tool || parsed.error || trimmed);
        return friendlyMessageForLeakedTool(toolHint);
      }
    } catch {
      // Not valid JSON; fall through to regex check
    }
  }

  if (FRONTEND_INTERNAL_ERROR_LEAK_RE.test(trimmed)) {
    return friendlyMessageForLeakedTool(trimmed);
  }

  return scrubConversationalDisplayJargon(trimmed);
}
