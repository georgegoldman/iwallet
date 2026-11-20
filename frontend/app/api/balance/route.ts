import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { NextResponse } from 'next/server';
import { normalizeBackendOrigin } from '../../lib/backendUrl';

const SUI_TESTNET_GRAPHQL = 'https://graphql.testnet.sui.io/graphql';
const BACKEND_URL =
  normalizeBackendOrigin(process.env.INTERNAL_BACKEND_URL) ||
  normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL) ||
  'http://localhost:3001';
const IWALLET_PACKAGE_ID = (
  process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID ||
  process.env.IWALLET_PACKAGE_ID ||
  ''
).toLowerCase();
const IWALLET_STRUCT_PACKAGE_ID = (
  process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID ||
  process.env.IWALLET_STRUCT_PACKAGE_ID ||
  IWALLET_PACKAGE_ID
).toLowerCase();

function isVerifiedIIdentityV2Type(objectType?: string | null): boolean {
  if (!objectType) return false;
  const lower = objectType.toLowerCase();
  if (IWALLET_PACKAGE_ID && lower === `${IWALLET_PACKAGE_ID}::prototype::iidentityv2`) {
    return true;
  }
  if (
    IWALLET_STRUCT_PACKAGE_ID &&
    lower === `${IWALLET_STRUCT_PACKAGE_ID}::prototype::iidentityv2`
  ) {
    return true;
  }
  return lower.endsWith('::prototype::iidentityv2');
}

interface ParsedActivePolicy {
  budgetCapMist: string;
  budgetCapSui: number;
  amountSpentMist: string;
  amountSpentSui: number;
  remainingMist: string;
  allowRecipients: string[];
  expirationMs: number;
  isExpired: boolean;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get('address')?.trim();

  if (!address) {
    return NextResponse.json({ error: 'Missing wallet address' }, { status: 400 });
  }

  // 1. Always verify `object(address)` and `address.balance` directly on Sui Testnet GraphQL
  //    so `IIdentityV2` verification and live chain balances work even when the backend is offline.
  try {
    const gqlRes = await fetch(SUI_TESTNET_GRAPHQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query($addr: SuiAddress!) {
          object(address: $addr) {
            address
            version
            asMoveObject {
              contents {
                type {
                  repr
                }
                json
              }
            }
          }
          address(address: $addr) {
            balance(coinType: "0x2::sui::SUI") {
              totalBalance
            }
          }
        }`,
        variables: { addr: address },
      }),
      cache: 'no-store',
    });

    const gqlJson = await gqlRes.json();
    const moveObj = gqlJson?.data?.object;
    const objectType: string | null = moveObj?.asMoveObject?.contents?.type?.repr || null;
    const version: number | null =
      typeof moveObj?.version === 'number' ? moveObj.version : null;
    const onChainVerified = isVerifiedIIdentityV2Type(objectType);
    const contentsJson = (moveObj?.asMoveObject?.contents?.json || {}) as Record<string, any>;

    let agentName: string | null = null;
    let owner: string | null = null;
    let identityHashHex: string | null = null;
    let activePolicy: ParsedActivePolicy | null = null;
    let stagedBagId = '';
    let stagedBagSize = 0;

    if (onChainVerified) {
      agentName = typeof contentsJson.name === 'string' ? contentsJson.name : null;
      owner = typeof contentsJson.owner === 'string' ? contentsJson.owner : null;
      if (typeof contentsJson.identity_hash === 'string' && contentsJson.identity_hash) {
        identityHashHex = '0x' + Buffer.from(contentsJson.identity_hash, 'base64').toString('hex');
      } else if (Array.isArray(contentsJson.identity_hash)) {
        identityHashHex = '0x' + Buffer.from(contentsJson.identity_hash).toString('hex');
      }

      const rawBagId =
        contentsJson.staged_balances?.id?.id ||
        contentsJson.staged_balances?.fields?.id?.id ||
        contentsJson.staged_balances?.id ||
        '';
      if (typeof rawBagId === 'string' && rawBagId.startsWith('0x')) {
        stagedBagId = rawBagId;
      }
      stagedBagSize = Number(
        contentsJson.staged_balances?.size ??
          contentsJson.staged_balances?.fields?.size ??
          0
      );

      const p = contentsJson.active_policy?.fields || contentsJson.active_policy;
      if (p && p.budget_cap !== undefined) {
        const cap = BigInt(p.budget_cap || 0);
        const spent = BigInt(p.amount_spent || 0);
        const expMs = Number(p.expiration_ms || 0);
        activePolicy = {
          budgetCapMist: cap.toString(),
          budgetCapSui: Number(cap) / 1e9,
          amountSpentMist: spent.toString(),
          amountSpentSui: Number(spent) / 1e9,
          remainingMist: (cap > spent ? cap - spent : 0n).toString(),
          allowRecipients: Array.isArray(p.allow_recipients) ? p.allow_recipients : [],
          expirationMs: expMs,
          isExpired: expMs > 0 && Date.now() > expMs,
        };
      }
    }

    const receivingMist = BigInt(gqlJson?.data?.address?.balance?.totalBalance || '0');
    let stagedMist = 0n;

    // If `staged_balances` Bag is non-empty, read staged SUI balance from GraphQL dynamicFields
    if (onChainVerified && stagedBagId && stagedBagSize > 0) {
      try {
        const bagRes = await fetch(SUI_TESTNET_GRAPHQL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: `query($bagAddr: SuiAddress!) {
              address(address: $bagAddr) {
                dynamicFields(first: 25) {
                  nodes {
                    name {
                      json
                    }
                    value {
                      ... on MoveValue {
                        type {
                          repr
                        }
                        json
                      }
                    }
                  }
                }
              }
            }`,
            variables: { bagAddr: stagedBagId },
          }),
          cache: 'no-store',
        });
        const bagJson = await bagRes.json();
        const nodes = bagJson?.data?.address?.dynamicFields?.nodes || [];
        for (const node of nodes) {
          const keyName = String(node?.name?.json ?? '').trim().toLowerCase();
          const valType = String(node?.value?.type?.repr ?? '').trim().toLowerCase();
          const normKey = keyName.replace(/^(?:0x)?0*/, '0x');
          const isSuiEntry =
            normKey === '0x2::sui::sui' ||
            keyName.endsWith('::sui::sui') ||
            valType.includes('0x2::sui::sui') ||
            valType.includes('0002::sui::sui');
          if (isSuiEntry) {
            const rawVal =
              node?.value?.json?.value ??
              node?.value?.json?.fields?.value ??
              node?.value?.json ??
              '0';
            stagedMist += BigInt(String(rawVal || '0'));
          }
        }
      } catch {
        // Fallback to backend gRPC staged read below if available
      }
    }

    // Optional cross-check with backend gRPC when backend is online
    try {
      const backendRes = await fetch(
        `${BACKEND_URL}/api/wallet-balance?address=${encodeURIComponent(address)}`,
        { cache: 'no-store', signal: AbortSignal.timeout(2500) }
      );
      if (backendRes.ok) {
        const bData = await backendRes.json();
        if (bData?.stagedMist !== undefined && BigInt(bData.stagedMist) > stagedMist) {
          stagedMist = BigInt(bData.stagedMist);
        }
      }
    } catch {
      // Backend offline — GraphQL chain verification & balance remain authoritative
    }

    const totalMist = stagedMist + receivingMist;
    const suiBalance = Number(totalMist) / 1_000_000_000;
    const formattedSui = suiBalance.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });

    return NextResponse.json({
      address: moveObj?.address || address,
      onChainVerified,
      objectType,
      version,
      agentName,
      owner,
      identityHashHex,
      activePolicy,
      stagedMist: stagedMist.toString(),
      receivingMist: receivingMist.toString(),
      mist: totalMist.toString(),
      sui: suiBalance,
      formattedSui,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
