import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { NextResponse } from 'next/server';
import { normalizeBackendOrigin } from '../../lib/backendUrl';
import {
  NEXT_PUBLIC_SUI_NETWORK,
  getSuiFrontendEnvironmentConfig,
  normalizeSuiNetworkClient,
  type SuiNetworkId,
} from '../../utils/constants';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  Pragma: 'no-cache',
};

const BACKEND_URL =
  normalizeBackendOrigin(process.env.INTERNAL_BACKEND_URL) ||
  normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL) ||
  'http://localhost:3001';

function isVerifiedIIdentityV2Type(
  objectType: string | null | undefined,
  packageId: string,
  structPackageId: string
): boolean {
  if (!objectType) return false;
  const lower = objectType.toLowerCase();
  const pkg = packageId.toLowerCase();
  const structPkg = structPackageId.toLowerCase();
  if (pkg && (lower === `${pkg}::vault::vault` || lower === `${pkg}::prototype::iidentityv2`)) {
    return true;
  }
  if (
    structPkg &&
    (lower === `${structPkg}::vault::vault` || lower === `${structPkg}::prototype::iidentityv2`)
  ) {
    return true;
  }
  return lower.endsWith('::vault::vault') || lower.endsWith('::prototype::iidentityv2');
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

const GRAPHQL_TIMEOUT_MS = 5_500;
const inFlightBalanceByAddress = new Map<string, Promise<Record<string, unknown>>>();

async function resolveOnChainBalancePayload(
  address: string,
  network: SuiNetworkId
): Promise<Record<string, unknown>> {
  const suiEnv = getSuiFrontendEnvironmentConfig(network);
  const graphqlUrl = suiEnv.graphqlUrl;
  let moveObj: any = null;
  let gqlJson: any = null;

  try {
    const gqlRes = await fetch(graphqlUrl, {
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
      signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
    });
    if (gqlRes.ok) {
      gqlJson = await gqlRes.json();
      moveObj = gqlJson?.data?.object;
    }
  } catch {
    // Public Sui Testnet GraphQL timed out or was unreachable; backend fallback below remains available
  }

  const objectType: string | null = moveObj?.asMoveObject?.contents?.type?.repr || null;
  const version: number | null =
    typeof moveObj?.version === 'number' ? moveObj.version : null;
  let onChainVerified = isVerifiedIIdentityV2Type(
    objectType,
    suiEnv.iwalletPackageId,
    suiEnv.iwalletStructPackageId
  );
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

  let receivingMist = BigInt(gqlJson?.data?.address?.balance?.totalBalance || '0');
  let stagedMist = 0n;

  if (onChainVerified && stagedBagId && stagedBagSize > 0) {
    try {
      const bagRes = await fetch(graphqlUrl, {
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
        signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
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
      if (!gqlJson && bData?.receivingMist !== undefined) {
        receivingMist = BigInt(bData.receivingMist);
      }
      if (!gqlJson && bData?.onChainVerified) {
        onChainVerified = true;
      }
    }
  } catch {
    // Backend offline — GraphQL chain verification & balance remain authoritative
  }

  const totalMist = stagedMist + receivingMist;
  const suiBalance = Number(totalMist) / 1_000_000_000;
  const formattedSui = suiBalance.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });

  return {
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
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get('address')?.trim();
  const network = normalizeSuiNetworkClient(
    searchParams.get('network'),
    NEXT_PUBLIC_SUI_NETWORK
  );
  const force = searchParams.get('force') === '1';

  if (!address) {
    return NextResponse.json(
      { error: 'Missing wallet address' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const normalizedKey = `${network}:${address.toLowerCase()}`;

  // Zero balance caching: every request reads live Sui chain state (only coalescing simultaneous in-flight requests unless force=1)
  if (!force) {
    const inFlight = inFlightBalanceByAddress.get(normalizedKey);
    if (inFlight) {
      try {
        const sharedPayload = await inFlight;
        return NextResponse.json(sharedPayload, { headers: NO_STORE_HEADERS });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return NextResponse.json({ error: msg }, { status: 500, headers: NO_STORE_HEADERS });
      }
    }
  }

  const workPromise = resolveOnChainBalancePayload(address, network);
  inFlightBalanceByAddress.set(normalizedKey, workPromise);

  try {
    const payload = await workPromise;
    return NextResponse.json(payload, { headers: NO_STORE_HEADERS });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500, headers: NO_STORE_HEADERS });
  } finally {
    inFlightBalanceByAddress.delete(normalizedKey);
  }
}
