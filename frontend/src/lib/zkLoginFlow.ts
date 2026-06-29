// src/lib/zkLoginFlow.ts
import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from "@mysten/sui/jsonRpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import {
  generateNonce,
  generateRandomness,
  getZkLoginSignature,
  getExtendedEphemeralPublicKey,
} from "@mysten/sui/zklogin";
import { Transaction } from "@mysten/sui/transactions";
import { toBase64, fromBase64 } from "@mysten/sui/utils";

const suiClient = new SuiJsonRpcClient({
  url: getJsonRpcFullnodeUrl("testnet"),
  network: "testnet",
});

let ephemeralKeyPair: Ed25519Keypair | null = null;

export async function startZkLoginFlow() {
  ephemeralKeyPair = new Ed25519Keypair();

  const ephemeralPublicKey = getExtendedEphemeralPublicKey(
    ephemeralKeyPair.getPublicKey(),
  );

  const randomness = generateRandomness();

  const { epoch } = await suiClient.getLatestSuiSystemState();
  const maxEpoch = Number(epoch) + 2;

  const nonce = generateNonce(
    ephemeralKeyPair.getPublicKey(),
    maxEpoch,
    randomness,
  );

  // Store ephemeral private key BEFORE redirect (page will reload)
  sessionStorage.setItem(
    "zklogin_ephemeralPrivateKey",
    ephemeralKeyPair.getSecretKey(),
  );
  sessionStorage.setItem("zklogin_randomness", randomness);
  sessionStorage.setItem("zklogin_maxEpoch", String(maxEpoch));
  sessionStorage.setItem("zklogin_ephemeralPublicKey", ephemeralPublicKey);

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error("NEXT_PUBLIC_CLIENT_ID not set");

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `http://localhost:3000/auth/callback`,
    response_type: "id_token",
    scope: "openid email",
    nonce: nonce,
  });

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  console.log("Full OAuth URL:", authUrl);
  window.location.href = authUrl;
}

export async function handleOAuthCallback() {
  const hash = window.location.hash.slice(1);
  const urlParams = new URLSearchParams(hash);
  const jwt = urlParams.get("id_token");
  if (!jwt) throw new Error("No id_token in OAuth callback");

  const randomness = sessionStorage.getItem("zklogin_randomness")!;
  const maxEpoch = Number(sessionStorage.getItem("zklogin_maxEpoch"));
  const ephemeralPublicKey = sessionStorage.getItem(
    "zklogin_ephemeralPublicKey",
  )!;

  // Reconstruct ephemeral keypair from stored private key
  const privateKeyBase64 = sessionStorage.getItem(
    "zklogin_ephemeralPrivateKey",
  );
  if (!privateKeyBase64) throw new Error("Ephemeral key not found in session");
  ephemeralKeyPair = Ed25519Keypair.fromSecretKey(privateKeyBase64);

  // Clean up session storage (keep private key for transaction signing)
  sessionStorage.removeItem("zklogin_randomness");
  sessionStorage.removeItem("zklogin_maxEpoch");
  sessionStorage.removeItem("zklogin_ephemeralPublicKey");

  return { jwt, randomness, maxEpoch, ephemeralKeyPair, ephemeralPublicKey };
}

const ADDRESS_KEY = "zklogin_address";

const SESSION_KEYS = [
  "zklogin_jwt",
  "zklogin_ephemeralPrivateKey",
  "zklogin_randomness",
  "zklogin_maxEpoch",
  "zklogin_ephemeralPublicKey",
];

export function zkLoginConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);
}

export function getZkLoginAddress(): string | null {
  if (typeof window === "undefined") return null;
  const val = localStorage.getItem(ADDRESS_KEY);
  if (!val || val === "null" || val === "undefined") return null;
  return val;
}

export function clearZkLoginSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(ADDRESS_KEY);
  SESSION_KEYS.forEach((k) => sessionStorage.removeItem(k));
}

const ENOKI_KEY = process.env.NEXT_PUBLIC_ENOKI_API_KEY!; // public key (enoki_public_…)
// console.log(`enoki api key ${ENOKI_KEY}`);
export async function executeZkLoginTx(tx: Transaction) {
  // 1. Pull the session you stored after OAuth
  const jwt = sessionStorage.getItem("zklogin_jwt")!;
  const maxEpoch = Number(sessionStorage.getItem("zklogin_maxEpoch"));
  const randomness = sessionStorage.getItem("zklogin_randomness")!;
  const extEphemeralPubKey = sessionStorage.getItem(
    "zklogin_ephemeralPublicKey",
  )!;
  const privKey = sessionStorage.getItem("zklogin_ephemeralPrivateKey")!;
  const ephemeralKeyPair = Ed25519Keypair.fromSecretKey(privKey);

  // 2. Get the Enoki-derived address (must match the proof's salt — don't use salt=0)
  const addrRes = await fetch("https://api.enoki.mystenlabs.com/v1/zklogin", {
    headers: { Authorization: `Bearer ${ENOKI_KEY}`, "zklogin-jwt": jwt },
  });
  const { data: addrData } = await addrRes.json();
  const address = addrData.address;

  // 3. Get the ZK proof
  const zkpRes = await fetch(
    "https://api.enoki.mystenlabs.com/v1/zklogin/zkp",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENOKI_KEY}`,
        "zklogin-jwt": jwt,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        network: "testnet",
        ephemeralPublicKey: extEphemeralPubKey,
        maxEpoch,
        randomness,
      }),
    },
  );
  const { data: proof } = await zkpRes.json();

  // 4. Set sender, sign the tx bytes with the EPHEMERAL key
  tx.setSender(address);
  const { bytes, signature: userSignature } = await (
    ephemeralKeyPair as any
  ).tx.sign({
    client: suiClient,
    signer: ephemeralKeyPair,
  });

  // 5. Wrap the ephemeral signature + proof into a zkLogin signature
  const zkLoginSignature = getZkLoginSignature({
    inputs: { ...proof },
    maxEpoch,
    userSignature,
  } as Parameters<typeof getZkLoginSignature>[0]);

  // 6. Execute
  const result = await suiClient.executeTransactionBlock({
    transactionBlock: bytes,
    signature: zkLoginSignature,
    options: { showEffects: true, showObjectChanges: true },
  });

  return result;
}

export async function executeSponsoredZkLoginTx(tx: Transaction) {
  // session
  const jwt = sessionStorage.getItem("zklogin_jwt")!;
  const maxEpoch = Number(sessionStorage.getItem("zklogin_maxEpoch"));
  const randomness = sessionStorage.getItem("zklogin_randomness")!;
  const extEphemeralPubKey = sessionStorage.getItem(
    "zklogin_ephemeralPublicKey",
  )!;
  const privKey = sessionStorage.getItem("zklogin_ephemeralPrivateKey")!;
  const ephemeralKeyPair = Ed25519Keypair.fromSecretKey(privKey);

  // 1. ZK proof (same as before)
  const zkpRes = await fetch(
    "https://api.enoki.mystenlabs.com/v1/zklogin/zkp",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENOKI_KEY}`,
        "zklogin-jwt": jwt,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        network: "testnet",
        ephemeralPublicKey: extEphemeralPubKey,
        maxEpoch,
        randomness,
      }),
    },
  );
  if (!zkpRes.ok)
    throw new Error(`zkp ${zkpRes.status}: ${await zkpRes.text()}`);
  const { data: proof } = await zkpRes.json();

  // 2. Build ONLY the transaction kind (no gas, no sender — Enoki adds those)
  const kindBytes = await tx.build({
    client: suiClient,
    onlyTransactionKind: true,
  });

  // 3. Ask Enoki to sponsor. The jwt header lets Enoki derive the sender.
  const sponsorRes = await fetch(
    "https://api.enoki.mystenlabs.com/v1/transaction-blocks/sponsor",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENOKI_KEY}`,
        "zklogin-jwt": jwt,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        network: "testnet",
        transactionBlockKindBytes: toBase64(kindBytes),
      }),
    },
  );
  if (!sponsorRes.ok)
    throw new Error(`sponsor ${sponsorRes.status}: ${await sponsorRes.text()}`);
  const { data: sponsored } = await sponsorRes.json(); // { digest, bytes }

  // 4. Sign the SPONSORED bytes (gas already attached) with the ephemeral key
  const { signature: userSignature } = await ephemeralKeyPair.signTransaction(
    fromBase64(sponsored.bytes),
  );

  const zkLoginSignature = getZkLoginSignature({
    inputs: { ...proof },
    maxEpoch,
    userSignature,
  });

  // 6. Hand the signature back to Enoki to execute
  const execRes = await fetch(
    `https://api.enoki.mystenlabs.com/v1/transaction-blocks/sponsor/${sponsored.digest}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENOKI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ signature: zkLoginSignature }),
    },
  );
  if (!execRes.ok)
    throw new Error(`exec ${execRes.status}: ${await execRes.text()}`);
  return execRes.json(); // { data: { digest } }
}

// Handles the OAuth redirect: extract JWT, derive the Enoki address, persist it.
export async function processZkLoginCallback(): Promise<{ address: string }> {
  const jwt = new URLSearchParams(window.location.hash.slice(1)).get(
    "id_token",
  );
  if (!jwt) throw new Error("No id_token in callback URL");
  sessionStorage.setItem("zklogin_jwt", jwt);

  const res = await fetch("https://api.enoki.mystenlabs.com/v1/zklogin", {
    headers: { Authorization: `Bearer ${ENOKI_KEY}`, "zklogin-jwt": jwt },
  });
  if (!res.ok) throw new Error(`Enoki ${res.status}: ${await res.text()}`);
  const { data } = await res.json();

  localStorage.setItem("zklogin_address", data.address);
  window.history.replaceState({}, document.title, window.location.pathname);
  return { address: data.address };
}

// Your app's name for executing a tx — alias to the sponsored flow.
export const signWithZkLogin = executeSponsoredZkLoginTx;
