#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Symbol, Vec,
};

const MAX_CREDENTIAL_ID_LEN: u32 = 256;
const MAX_CLIENT_DATA_JSON_LEN: u32 = 1024;
const MIN_AUTHENTICATOR_DATA_LEN: u32 = 37;
const MAX_PASSKEYS: u32 = 12;

/// Persistent & instance TTL extension thresholds (~30d bump when below ~7d at ~5s/ledger).
const TTL_THRESHOLD: u32 = 120_960;
const TTL_EXTEND_TO: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PasskeyAccountError {
    InvalidCredentialId = 1,
    InvalidPublicKey = 2,
    PasskeyAlreadyExists = 3,
    PasskeyNotFound = 4,
    TooManyPasskeys = 5,
    CannotRemoveLastPasskey = 6,
    InvalidAuthenticatorData = 7,
    UserPresenceRequired = 8,
    InvalidClientDataJson = 9,
    ChallengeMismatch = 10,
    UnsupportedContext = 11,
    RecoverySignerNotSet = 12,
    RecoveryKeyMismatch = 13,
    RecoveryScopeExceeded = 14,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Version,
    PasskeyIds,
    AdminPasskey(Bytes),
    RecoveryEd25519,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WebAuthnSignature {
    /// WebAuthn raw credential ID bytes (matching a registered AdminPasskey).
    pub credential_id: Bytes,
    /// Raw WebAuthn `authenticatorData` bytes (min 37 bytes; UP bit 0x01 must be set).
    pub authenticator_data: Bytes,
    /// Raw UTF-8 WebAuthn `clientDataJSON` bytes containing `"type":"webauthn.get"`
    /// and `"challenge":"<base64url(signature_payload)>"`.
    pub client_data_json: Bytes,
    /// Low-S normalized raw 64-byte ECDSA P-256 signature (`r(32) || s(32)`).
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Ed25519Signature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AccountSignature {
    /// Hardware-backed WebAuthn P-256 (secp256r1 / CAP-0051) Admin Passkey signature.
    WebAuthn(WebAuthnSignature),
    /// Optional domain-independent Recovery Ed25519 signature (strictly scoped to
    /// `add_passkey`, `set_paused`, `owner_withdraw`, and `accept_owner`).
    RecoveryEd25519(Ed25519Signature),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PasskeyAddedEvent {
    pub credential_id: Bytes,
    pub total_passkeys: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PasskeyRemovedEvent {
    pub credential_id: Bytes,
    pub total_passkeys: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoverySignerUpdatedEvent {
    pub enabled: bool,
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn extend_passkey(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn validate_credential_id(credential_id: &Bytes) -> Result<(), PasskeyAccountError> {
    let len = credential_id.len();
    if len == 0 || len > MAX_CREDENTIAL_ID_LEN {
        return Err(PasskeyAccountError::InvalidCredentialId);
    }
    Ok(())
}

/// Validates an uncompressed SEC1 secp256r1 public key (`0x04 || X(32) || Y(32)`).
fn validate_p256_pubkey(public_key: &BytesN<65>) -> Result<(), PasskeyAccountError> {
    let arr = public_key.to_array();
    if arr[0] != 0x04 {
        return Err(PasskeyAccountError::InvalidPublicKey);
    }
    let mut x_nonzero = false;
    let mut y_nonzero = false;
    for b in &arr[1..33] {
        if *b != 0 {
            x_nonzero = true;
            break;
        }
    }
    for b in &arr[33..65] {
        if *b != 0 {
            y_nonzero = true;
            break;
        }
    }
    if !x_nonzero || !y_nonzero {
        return Err(PasskeyAccountError::InvalidPublicKey);
    }
    Ok(())
}

/// Encodes a 32-byte digest into exact 43-byte URL-safe Base64 (RFC 4648 §5, no padding).
pub fn base64url_encode_32(input: &[u8; 32]) -> [u8; 43] {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; 43];
    let mut i = 0usize;
    let mut o = 0usize;
    while i < 30 {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8) | (input[i + 2] as u32);
        out[o] = TABLE[((n >> 18) & 0x3f) as usize];
        out[o + 1] = TABLE[((n >> 12) & 0x3f) as usize];
        out[o + 2] = TABLE[((n >> 6) & 0x3f) as usize];
        out[o + 3] = TABLE[(n & 0x3f) as usize];
        i += 3;
        o += 4;
    }
    // Final 2 bytes (indices 30, 31) -> 3 base64url chars, no '=' padding
    let n = ((input[30] as u32) << 16) | ((input[31] as u32) << 8);
    out[40] = TABLE[((n >> 18) & 0x3f) as usize];
    out[41] = TABLE[((n >> 12) & 0x3f) as usize];
    out[42] = TABLE[((n >> 6) & 0x3f) as usize];
    out
}

fn is_json_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

fn skip_ws(buf: &[u8], pos: &mut usize) {
    while *pos < buf.len() && is_json_ws(buf[*pos]) {
        *pos += 1;
    }
}

/// Parses a JSON string token starting at `buf[*pos] == b'"'`, returning `(start, end)` of raw
/// unescaped contents (rejecting unescaped control characters and malformed escapes).
fn parse_json_string(buf: &[u8], pos: &mut usize) -> Result<(usize, usize, bool), PasskeyAccountError> {
    if *pos >= buf.len() || buf[*pos] != b'"' {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    *pos += 1;
    let start = *pos;
    let mut has_escape = false;
    while *pos < buf.len() {
        let b = buf[*pos];
        if b == b'"' {
            let end = *pos;
            *pos += 1;
            return Ok((start, end, has_escape));
        }
        if b == b'\\' {
            has_escape = true;
            *pos += 1;
            if *pos >= buf.len() {
                return Err(PasskeyAccountError::InvalidClientDataJson);
            }
            let esc = buf[*pos];
            match esc {
                b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {
                    *pos += 1;
                }
                b'u' => {
                    if *pos + 5 > buf.len() {
                        return Err(PasskeyAccountError::InvalidClientDataJson);
                    }
                    for h in &buf[*pos + 1..*pos + 5] {
                        if !h.is_ascii_hexdigit() {
                            return Err(PasskeyAccountError::InvalidClientDataJson);
                        }
                    }
                    *pos += 5;
                }
                _ => return Err(PasskeyAccountError::InvalidClientDataJson),
            }
        } else if b < 0x20 {
            return Err(PasskeyAccountError::InvalidClientDataJson);
        } else {
            *pos += 1;
        }
    }
    Err(PasskeyAccountError::InvalidClientDataJson)
}

/// Skips any valid JSON value (string, number, bool, null, nested object or array) with bounded depth.
fn skip_json_value(buf: &[u8], pos: &mut usize, depth: u8) -> Result<(), PasskeyAccountError> {
    if depth > 8 {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    skip_ws(buf, pos);
    if *pos >= buf.len() {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    match buf[*pos] {
        b'"' => {
            let _ = parse_json_string(buf, pos)?;
            Ok(())
        }
        b'{' => {
            *pos += 1;
            skip_ws(buf, pos);
            if *pos < buf.len() && buf[*pos] == b'}' {
                *pos += 1;
                return Ok(());
            }
            loop {
                skip_ws(buf, pos);
                let _ = parse_json_string(buf, pos)?;
                skip_ws(buf, pos);
                if *pos >= buf.len() || buf[*pos] != b':' {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
                *pos += 1;
                skip_json_value(buf, pos, depth + 1)?;
                skip_ws(buf, pos);
                if *pos >= buf.len() {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
                if buf[*pos] == b',' {
                    *pos += 1;
                } else if buf[*pos] == b'}' {
                    *pos += 1;
                    return Ok(());
                } else {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
            }
        }
        b'[' => {
            *pos += 1;
            skip_ws(buf, pos);
            if *pos < buf.len() && buf[*pos] == b']' {
                *pos += 1;
                return Ok(());
            }
            loop {
                skip_json_value(buf, pos, depth + 1)?;
                skip_ws(buf, pos);
                if *pos >= buf.len() {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
                if buf[*pos] == b',' {
                    *pos += 1;
                } else if buf[*pos] == b']' {
                    *pos += 1;
                    return Ok(());
                } else {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
            }
        }
        b't' => {
            if buf[*pos..].starts_with(b"true") {
                *pos += 4;
                Ok(())
            } else {
                Err(PasskeyAccountError::InvalidClientDataJson)
            }
        }
        b'f' => {
            if buf[*pos..].starts_with(b"false") {
                *pos += 5;
                Ok(())
            } else {
                Err(PasskeyAccountError::InvalidClientDataJson)
            }
        }
        b'n' => {
            if buf[*pos..].starts_with(b"null") {
                *pos += 4;
                Ok(())
            } else {
                Err(PasskeyAccountError::InvalidClientDataJson)
            }
        }
        b'-' | b'0'..=b'9' => {
            while *pos < buf.len()
                && matches!(
                    buf[*pos],
                    b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'
                )
            {
                *pos += 1;
            }
            Ok(())
        }
        _ => Err(PasskeyAccountError::InvalidClientDataJson),
    }
}

/// Strictly parses top-level WebAuthn `clientDataJSON` and proves:
/// 1. Valid top-level JSON object with no duplicate `"type"` or `"challenge"` fields.
/// 2. Top-level `"type"` equals `"webauthn.get"`.
/// 3. Top-level `"challenge"` equals `expected_challenge_b64url` (43-byte base64url of `signature_payload`).
pub fn verify_webauthn_client_data(
    raw: &[u8],
    expected_challenge_b64url: &[u8; 43],
) -> Result<(), PasskeyAccountError> {
    let mut pos = 0usize;
    skip_ws(raw, &mut pos);
    if pos >= raw.len() || raw[pos] != b'{' {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    pos += 1;
    skip_ws(raw, &mut pos);
    if pos >= raw.len() || raw[pos] == b'}' {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }

    let mut seen_type = false;
    let mut seen_challenge = false;

    loop {
        skip_ws(raw, &mut pos);
        let (k_start, k_end, k_esc) = parse_json_string(raw, &mut pos)?;
        let key_slice = &raw[k_start..k_end];

        skip_ws(raw, &mut pos);
        if pos >= raw.len() || raw[pos] != b':' {
            return Err(PasskeyAccountError::InvalidClientDataJson);
        }
        pos += 1;
        skip_ws(raw, &mut pos);

        if !k_esc && key_slice == b"type" {
            if seen_type {
                return Err(PasskeyAccountError::InvalidClientDataJson);
            }
            let (v_start, v_end, v_esc) = parse_json_string(raw, &mut pos)?;
            if v_esc || &raw[v_start..v_end] != b"webauthn.get" {
                return Err(PasskeyAccountError::InvalidClientDataJson);
            }
            seen_type = true;
        } else if !k_esc && key_slice == b"challenge" {
            if seen_challenge {
                return Err(PasskeyAccountError::InvalidClientDataJson);
            }
            let (v_start, v_end, v_esc) = parse_json_string(raw, &mut pos)?;
            if v_esc || &raw[v_start..v_end] != expected_challenge_b64url.as_slice() {
                return Err(PasskeyAccountError::ChallengeMismatch);
            }
            seen_challenge = true;
        } else {
            skip_json_value(raw, &mut pos, 0)?;
        }

        skip_ws(raw, &mut pos);
        if pos >= raw.len() {
            return Err(PasskeyAccountError::InvalidClientDataJson);
        }
        if raw[pos] == b',' {
            pos += 1;
        } else if raw[pos] == b'}' {
            pos += 1;
            break;
        } else {
            return Err(PasskeyAccountError::InvalidClientDataJson);
        }
    }

    skip_ws(raw, &mut pos);
    if pos != raw.len() {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    if !seen_type {
        return Err(PasskeyAccountError::InvalidClientDataJson);
    }
    if !seen_challenge {
        return Err(PasskeyAccountError::ChallengeMismatch);
    }
    Ok(())
}

#[contract]
pub struct IWalletPasskeyAccount;

#[contractimpl]
impl IWalletPasskeyAccount {
    /// Initializes a non-custodial WebAuthn P-256 Passkey Smart Account on Stellar Soroban.
    /// - `credential_id` + `public_key`: Primary hardware Passkey (uncompressed 65-byte SEC1 secp256r1).
    /// - `recovery_ed25519`: Optional domain-independent backup Recovery signer scoped strictly
    ///   to `add_passkey`, `set_paused`, `owner_withdraw`, and `accept_owner` (NEVER policy cap increases).
    pub fn __constructor(
        env: Env,
        credential_id: Bytes,
        public_key: BytesN<65>,
        recovery_ed25519: Option<BytesN<32>>,
    ) -> Result<(), PasskeyAccountError> {
        validate_credential_id(&credential_id)?;
        validate_p256_pubkey(&public_key)?;

        let pk_key = DataKey::AdminPasskey(credential_id.clone());
        env.storage().persistent().set(&pk_key, &public_key);
        extend_passkey(&env, &pk_key);

        let mut ids: Vec<Bytes> = Vec::new(&env);
        ids.push_back(credential_id.clone());
        env.storage().instance().set(&DataKey::PasskeyIds, &ids);
        env.storage().instance().set(&DataKey::Version, &1u32);
        if let Some(rec) = recovery_ed25519 {
            env.storage().instance().set(&DataKey::RecoveryEd25519, &rec);
        }
        extend_instance(&env);

        PasskeyAddedEvent {
            credential_id,
            total_passkeys: 1,
        }
        .publish(&env);

        Ok(())
    }

    /// Registers an additional hardware P-256 Passkey (e.g., second device or new domain).
    /// Can be authorized by any active Admin Passkey OR by the optional Recovery Ed25519 signer.
    pub fn add_passkey(
        env: Env,
        credential_id: Bytes,
        public_key: BytesN<65>,
    ) -> Result<(), PasskeyAccountError> {
        env.current_contract_address().require_auth();
        validate_credential_id(&credential_id)?;
        validate_p256_pubkey(&public_key)?;

        let pk_key = DataKey::AdminPasskey(credential_id.clone());
        if env.storage().persistent().has(&pk_key) {
            return Err(PasskeyAccountError::PasskeyAlreadyExists);
        }

        let mut ids: Vec<Bytes> = env
            .storage()
            .instance()
            .get(&DataKey::PasskeyIds)
            .unwrap_or_else(|| Vec::new(&env));
        if ids.len() >= MAX_PASSKEYS {
            return Err(PasskeyAccountError::TooManyPasskeys);
        }

        env.storage().persistent().set(&pk_key, &public_key);
        extend_passkey(&env, &pk_key);

        ids.push_back(credential_id.clone());
        env.storage().instance().set(&DataKey::PasskeyIds, &ids);
        extend_instance(&env);

        PasskeyAddedEvent {
            credential_id,
            total_passkeys: ids.len(),
        }
        .publish(&env);

        Ok(())
    }

    /// Revokes an existing P-256 Passkey (Admin Passkey ONLY; never allowed to remove the last key).
    pub fn remove_passkey(env: Env, credential_id: Bytes) -> Result<(), PasskeyAccountError> {
        env.current_contract_address().require_auth();
        validate_credential_id(&credential_id)?;

        let pk_key = DataKey::AdminPasskey(credential_id.clone());
        if !env.storage().persistent().has(&pk_key) {
            return Err(PasskeyAccountError::PasskeyNotFound);
        }

        let ids: Vec<Bytes> = env
            .storage()
            .instance()
            .get(&DataKey::PasskeyIds)
            .unwrap_or_else(|| Vec::new(&env));
        if ids.len() <= 1 {
            return Err(PasskeyAccountError::CannotRemoveLastPasskey);
        }

        let mut next_ids: Vec<Bytes> = Vec::new(&env);
        for id in ids.iter() {
            if id != credential_id {
                next_ids.push_back(id);
            }
        }

        env.storage().persistent().remove(&pk_key);
        env.storage().instance().set(&DataKey::PasskeyIds, &next_ids);
        extend_instance(&env);

        PasskeyRemovedEvent {
            credential_id,
            total_passkeys: next_ids.len(),
        }
        .publish(&env);

        Ok(())
    }

    /// Sets, rotates, or disables the optional domain-independent backup Recovery Ed25519 signer.
    /// Admin Passkey ONLY (strictly blocked for Recovery signer).
    pub fn set_recovery_signer(
        env: Env,
        recovery_ed25519: Option<BytesN<32>>,
    ) -> Result<(), PasskeyAccountError> {
        env.current_contract_address().require_auth();
        let enabled = recovery_ed25519.is_some();
        match recovery_ed25519 {
            Some(pk) => env.storage().instance().set(&DataKey::RecoveryEd25519, &pk),
            None => env.storage().instance().remove(&DataKey::RecoveryEd25519),
        }
        extend_instance(&env);

        RecoverySignerUpdatedEvent { enabled }.publish(&env);
        Ok(())
    }

    pub fn get_passkey(env: Env, credential_id: Bytes) -> Option<BytesN<65>> {
        let key = DataKey::AdminPasskey(credential_id);
        let res = env.storage().persistent().get(&key);
        if res.is_some() {
            extend_passkey(&env, &key);
        }
        res
    }

    pub fn list_passkey_ids(env: Env) -> Vec<Bytes> {
        extend_instance(&env);
        env.storage()
            .instance()
            .get(&DataKey::PasskeyIds)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn passkey_count(env: Env) -> u32 {
        Self::list_passkey_ids(env).len()
    }

    pub fn get_recovery_signer(env: Env) -> Option<BytesN<32>> {
        extend_instance(&env);
        env.storage().instance().get(&DataKey::RecoveryEd25519)
    }
}

#[contractimpl]
impl CustomAccountInterface for IWalletPasskeyAccount {
    type Signature = AccountSignature;
    type Error = PasskeyAccountError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: AccountSignature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), PasskeyAccountError> {
        extend_instance(&env);

        if auth_contexts.is_empty() {
            return Err(PasskeyAccountError::UnsupportedContext);
        }

        match signature {
            AccountSignature::WebAuthn(sig) => {
                // 1. Admin Passkey may authorize any Contract invocation (blocks raw contract deployment host fns)
                for context in auth_contexts.iter() {
                    match context {
                        Context::Contract(_) => {}
                        Context::CreateContractHostFn(_)
                        | Context::CreateContractWithCtorHostFn(_) => {
                            return Err(PasskeyAccountError::UnsupportedContext);
                        }
                    }
                }

                // 2. Lookup registered P-256 public key by credential_id
                validate_credential_id(&sig.credential_id)?;
                let pk_key = DataKey::AdminPasskey(sig.credential_id.clone());
                let pubkey: BytesN<65> = env
                    .storage()
                    .persistent()
                    .get(&pk_key)
                    .ok_or(PasskeyAccountError::PasskeyNotFound)?;
                extend_passkey(&env, &pk_key);

                // 3. Validate WebAuthn authenticatorData length & UP (User Present) flag bit 0x01
                let auth_len = sig.authenticator_data.len();
                if auth_len < MIN_AUTHENTICATOR_DATA_LEN {
                    return Err(PasskeyAccountError::InvalidAuthenticatorData);
                }
                let flags = sig
                    .authenticator_data
                    .get(32)
                    .ok_or(PasskeyAccountError::InvalidAuthenticatorData)?;
                if (flags & 0x01) == 0 {
                    return Err(PasskeyAccountError::UserPresenceRequired);
                }

                // 4. Validate WebAuthn clientDataJSON ("type":"webauthn.get" + exact base64url challenge)
                let cdj_len = sig.client_data_json.len();
                if cdj_len == 0 || cdj_len > MAX_CLIENT_DATA_JSON_LEN {
                    return Err(PasskeyAccountError::InvalidClientDataJson);
                }
                let mut cdj_buf = [0u8; MAX_CLIENT_DATA_JSON_LEN as usize];
                sig.client_data_json
                    .copy_into_slice(&mut cdj_buf[..cdj_len as usize]);
                let expected_challenge = base64url_encode_32(&signature_payload.to_array());
                verify_webauthn_client_data(&cdj_buf[..cdj_len as usize], &expected_challenge)?;

                // 5. Verify WebAuthn P-256 signature via native Stellar CAP-0051 host crypto:
                //    digest = sha256(authenticatorData || sha256(clientDataJSON))
                let client_data_hash: Hash<32> = env.crypto().sha256(&sig.client_data_json);
                let mut signed_bytes = sig.authenticator_data.clone();
                signed_bytes.append(&Bytes::from_slice(&env, &client_data_hash.to_array()));
                let msg_digest: Hash<32> = env.crypto().sha256(&signed_bytes);

                // Traps immediately on invalid signature or non-low-S malleable signature
                env.crypto()
                    .secp256r1_verify(&pubkey, &msg_digest, &sig.signature);

                Ok(())
            }
            AccountSignature::RecoveryEd25519(sig) => {
                // 1. Verify configured backup Recovery Ed25519 key
                let stored_recovery: BytesN<32> = env
                    .storage()
                    .instance()
                    .get(&DataKey::RecoveryEd25519)
                    .ok_or(PasskeyAccountError::RecoverySignerNotSet)?;
                if sig.public_key != stored_recovery {
                    return Err(PasskeyAccountError::RecoveryKeyMismatch);
                }

                // 2. Strictly scope Recovery signer ONLY to domain-change Passkey binding & emergency escape hatch:
                //    - self::add_passkey (bind fresh P-256 Passkey on a new domain)
                //    - vault::set_paused (emergency freeze)
                //    - vault::owner_withdraw (emergency escape hatch)
                //    - vault::accept_owner (accepting ownership handoff from a legacy G... owner)
                //    NEVER allowed: update_vault_policy, set_token_policy, rotate_identity, remove_passkey, set_recovery_signer.
                let self_addr = env.current_contract_address();
                let fn_add_passkey = Symbol::new(&env, "add_passkey");
                let fn_set_paused = Symbol::new(&env, "set_paused");
                let fn_owner_withdraw = Symbol::new(&env, "owner_withdraw");
                let fn_accept_owner = Symbol::new(&env, "accept_owner");

                for context in auth_contexts.iter() {
                    match context {
                        Context::Contract(cc) => {
                            let is_self_add_passkey =
                                cc.contract == self_addr && cc.fn_name == fn_add_passkey;
                            let is_emergency_vault_op = cc.contract != self_addr
                                && (cc.fn_name == fn_set_paused
                                    || cc.fn_name == fn_owner_withdraw
                                    || cc.fn_name == fn_accept_owner);
                            if !is_self_add_passkey && !is_emergency_vault_op {
                                return Err(PasskeyAccountError::RecoveryScopeExceeded);
                            }
                        }
                        Context::CreateContractHostFn(_)
                        | Context::CreateContractWithCtorHostFn(_) => {
                            return Err(PasskeyAccountError::UnsupportedContext);
                        }
                    }
                }

                // 3. Verify Ed25519 signature over the exact 32-byte Soroban signature_payload
                env.crypto().ed25519_verify(
                    &stored_recovery,
                    &Bytes::from_slice(&env, &signature_payload.to_array()),
                    &sig.signature,
                );

                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
    use iwallet_stellar_vault::{IWalletStellarVault, IWalletStellarVaultClient};
    use p256::ecdsa::{
        signature::hazmat::PrehashSigner, Signature as P256Sig, SigningKey as P256SigningKey,
    };
    use sha2::{Digest, Sha256};
    use soroban_sdk::{
        auth::ContractContext,
        testutils::Address as _,
        token::{Client as TokenClient, StellarAssetClient},
        vec, Address, IntoVal, Val,
    };

    fn make_p256_key(seed_byte: u8) -> (P256SigningKey, [u8; 65]) {
        let mut sk_bytes = [seed_byte; 32];
        sk_bytes[0] = 0x11;
        let sk = P256SigningKey::from_slice(&sk_bytes).expect("valid p256 sk");
        let vk = sk.verifying_key();
        let encoded = vk.to_encoded_point(false);
        let mut pk = [0u8; 65];
        pk.copy_from_slice(encoded.as_bytes());
        assert_eq!(pk[0], 0x04);
        (sk, pk)
    }

    fn build_webauthn_sig(
        env: &Env,
        sk: &P256SigningKey,
        credential_id: &[u8],
        payload_32: &[u8; 32],
        flags: u8,
        override_client_data_json: Option<&[u8]>,
    ) -> AccountSignature {
        let challenge = base64url_encode_32(payload_32);
        let mut cdj_vec = std::vec::Vec::new();
        if let Some(custom) = override_client_data_json {
            cdj_vec.extend_from_slice(custom);
        } else {
            cdj_vec.extend_from_slice(b"{\"type\":\"webauthn.get\",\"challenge\":\"");
            cdj_vec.extend_from_slice(&challenge);
            cdj_vec.extend_from_slice(b"\",\"origin\":\"https://iwallet.fi\",\"crossOrigin\":false}");
        }

        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&Sha256::digest(b"iwallet.fi"));
        auth_data[32] = flags; // UP = 0x01, UV = 0x04

        let cdj_hash = Sha256::digest(&cdj_vec);
        let mut signed = std::vec::Vec::with_capacity(37 + 32);
        signed.extend_from_slice(&auth_data);
        signed.extend_from_slice(&cdj_hash);
        let digest = Sha256::digest(&signed);

        let raw_sig: P256Sig = sk.sign_prehash(&digest).expect("sign prehash");
        let norm_sig = raw_sig.normalize_s().unwrap_or(raw_sig);
        let mut sig_bytes = [0u8; 64];
        sig_bytes.copy_from_slice(&norm_sig.to_bytes());

        AccountSignature::WebAuthn(WebAuthnSignature {
            credential_id: Bytes::from_slice(env, credential_id),
            authenticator_data: Bytes::from_slice(env, &auth_data),
            client_data_json: Bytes::from_slice(env, &cdj_vec),
            signature: BytesN::from_array(env, &sig_bytes),
        })
    }

    fn make_ed_sig(env: &Env, sk: &EdSigningKey, payload_32: &[u8; 32]) -> AccountSignature {
        let sig = sk.sign(payload_32);
        AccountSignature::RecoveryEd25519(Ed25519Signature {
            public_key: BytesN::from_array(env, &sk.verifying_key().to_bytes()),
            signature: BytesN::from_array(env, &sig.to_bytes()),
        })
    }

    extern crate std;

    #[test]
    fn webauthn_p256_passkey_verifies_and_blocks_tampering() {
        let env = Env::default();
        let (sk, pk_bytes) = make_p256_key(0x2a);
        let cred_id = b"cred-iwallet-mainnet-01";
        let ed_sk = EdSigningKey::from_bytes(&[0x77; 32]);
        let ed_pk = BytesN::from_array(&env, &ed_sk.verifying_key().to_bytes());

        let account_addr = env.register(
            IWalletPasskeyAccount,
            (
                Bytes::from_slice(&env, cred_id),
                BytesN::from_array(&env, &pk_bytes),
                Some(ed_pk.clone()),
            ),
        );
        let vault_addr = Address::generate(&env);
        let payload = BytesN::from_array(&env, &[0x42; 32]);

        let policy_ctx = vec![
            &env,
            Context::Contract(ContractContext {
                contract: vault_addr.clone(),
                fn_name: Symbol::new(&env, "update_vault_policy"),
                args: vec![&env],
            }),
        ];

        // 1. Valid P-256 WebAuthn signature passes __check_auth
        let valid_sig = build_webauthn_sig(&env, &sk, cred_id, &payload.to_array(), 0x05, None);
        env.try_invoke_contract_check_auth::<PasskeyAccountError>(
            &account_addr,
            &payload,
            valid_sig.into_val(&env),
            &policy_ctx,
        )
        .expect("valid WebAuthn P-256 signature must authorize update_vault_policy");

        // 2. Missing UP flag (0x00) rejected
        let no_up_sig = build_webauthn_sig(&env, &sk, cred_id, &payload.to_array(), 0x00, None);
        let err = env
            .try_invoke_contract_check_auth::<PasskeyAccountError>(
                &account_addr,
                &payload,
                no_up_sig.into_val(&env),
                &policy_ctx,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, PasskeyAccountError::UserPresenceRequired);

        // 3. Wrong WebAuthn type ("webauthn.create") rejected
        let challenge = base64url_encode_32(&payload.to_array());
        let mut wrong_type = std::vec::Vec::new();
        wrong_type.extend_from_slice(b"{\"type\":\"webauthn.create\",\"challenge\":\"");
        wrong_type.extend_from_slice(&challenge);
        wrong_type.extend_from_slice(b"\"}");
        let bad_type_sig = build_webauthn_sig(
            &env,
            &sk,
            cred_id,
            &payload.to_array(),
            0x05,
            Some(&wrong_type),
        );
        let err = env
            .try_invoke_contract_check_auth::<PasskeyAccountError>(
                &account_addr,
                &payload,
                bad_type_sig.into_val(&env),
                &policy_ctx,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, PasskeyAccountError::InvalidClientDataJson);

        // 4. Spoofed challenge smuggled inside "origin" field rejected!
        let mut spoofed = std::vec::Vec::new();
        spoofed.extend_from_slice(b"{\"type\":\"webauthn.get\",\"origin\":\"\\\"challenge\\\":\\\"");
        spoofed.extend_from_slice(&challenge);
        spoofed.extend_from_slice(b"\\\"\",\"challenge\":\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\"}");
        let spoof_sig = build_webauthn_sig(
            &env,
            &sk,
            cred_id,
            &payload.to_array(),
            0x05,
            Some(&spoofed),
        );
        let err = env
            .try_invoke_contract_check_auth::<PasskeyAccountError>(
                &account_addr,
                &payload,
                spoof_sig.into_val(&env),
                &policy_ctx,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, PasskeyAccountError::ChallengeMismatch);

        // 5. Recovery Ed25519 is STRICTLY BLOCKED from changing spending policy limits!
        let rec_sig = make_ed_sig(&env, &ed_sk, &payload.to_array());
        let err = env
            .try_invoke_contract_check_auth::<PasskeyAccountError>(
                &account_addr,
                &payload,
                rec_sig.into_val(&env),
                &policy_ctx,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, PasskeyAccountError::RecoveryScopeExceeded);

        // 6. Recovery Ed25519 IS ALLOWED to authorize `add_passkey` on self (domain recovery!)
        let add_ctx = vec![
            &env,
            Context::Contract(ContractContext {
                contract: account_addr.clone(),
                fn_name: Symbol::new(&env, "add_passkey"),
                args: vec![&env],
            }),
        ];
        env.try_invoke_contract_check_auth::<PasskeyAccountError>(
            &account_addr,
            &payload,
            make_ed_sig(&env, &ed_sk, &payload.to_array()).into_val(&env),
            &add_ctx,
        )
        .expect("recovery signer must be allowed to bind a new-domain passkey");

        // 7. Recovery Ed25519 IS ALLOWED for emergency `owner_withdraw` & `set_paused`
        let withdraw_ctx = vec![
            &env,
            Context::Contract(ContractContext {
                contract: vault_addr,
                fn_name: Symbol::new(&env, "owner_withdraw"),
                args: vec![&env],
            }),
        ];
        env.try_invoke_contract_check_auth::<PasskeyAccountError>(
            &account_addr,
            &payload,
            make_ed_sig(&env, &ed_sk, &payload.to_array()).into_val(&env),
            &withdraw_ctx,
        )
        .expect("recovery signer must be allowed for emergency owner_withdraw");
    }

    #[test]
    fn passkey_smart_account_guards_iwallet_stellar_vault_and_survives_domain_rotation() {
        let env = Env::default();
        env.mock_all_auths();

        let (sk_old, pk_old) = make_p256_key(0x33);
        let (sk_new, pk_new) = make_p256_key(0x44);
        let cred_old = b"cred-old-domain";
        let cred_new = b"cred-new-domain";
        let ed_sk = EdSigningKey::from_bytes(&[0x99; 32]);
        let ed_pk = BytesN::from_array(&env, &ed_sk.verifying_key().to_bytes());

        // 1. Deploy Passkey Smart-Account
        let passkey_addr = env.register(
            IWalletPasskeyAccount,
            (
                Bytes::from_slice(&env, cred_old),
                BytesN::from_array(&env, &pk_old),
                Some(ed_pk),
            ),
        );
        let passkey_client = IWalletPasskeyAccountClient::new(&env, &passkey_addr);
        assert_eq!(passkey_client.passkey_count(), 1);

        // Cannot remove last passkey
        let rm_err = passkey_client.try_remove_passkey(&Bytes::from_slice(&env, cred_old));
        assert!(rm_err.is_err());

        // 2. Deploy IWalletStellarVault with `owner = passkey_addr` (C... smart account!)
        let token_admin = Address::generate(&env);
        let sac_addr = env.register_stellar_asset_contract_v2(token_admin.clone()).address();
        let sac_admin = StellarAssetClient::new(&env, &sac_addr);
        let sac_token = TokenClient::new(&env, &sac_addr);

        let id_hash = BytesN::from_array(&env, &[0x05; 32]);
        let vault_addr = env.register(
            IWalletStellarVault,
            (
                passkey_addr.clone(),
                id_hash,
                sac_addr.clone(),
                50_000_000i128,  // 5 XLM max tx
                200_000_000i128, // 20 XLM daily cap
            ),
        );
        let vault_client = IWalletStellarVaultClient::new(&env, &vault_addr);

        // Fund vault with 100 XLM (1_000_000_000 stroops)
        sac_admin.mint(&vault_addr, &1_000_000_000);
        assert_eq!(sac_token.balance(&vault_addr), 1_000_000_000);

        // 3. Passkey Smart-Account updates Vault limits & per-token policy natively!
        vault_client.update_vault_policy(&100_000_000, &500_000_000, &false);
        let view = vault_client.get_vault();
        assert_eq!(view.config.owner, passkey_addr);
        assert_eq!(view.native_policy.max_tx_amount, 100_000_000);
        assert_eq!(view.native_policy.daily_cap_amount, 500_000_000);

        // 4. Simulate domain change: register new-domain P-256 Passkey, revoke old-domain Passkey
        passkey_client.add_passkey(
            &Bytes::from_slice(&env, cred_new),
            &BytesN::from_array(&env, &pk_new),
        );
        assert_eq!(passkey_client.passkey_count(), 2);

        passkey_client.remove_passkey(&Bytes::from_slice(&env, cred_old));
        assert_eq!(passkey_client.passkey_count(), 1);

        // 5. Verify old-domain Passkey is now cryptographically rejected & new-domain Passkey works!
        let payload = BytesN::from_array(&env, &[0x88; 32]);
        let vault_ctx = vec![
            &env,
            Context::Contract(ContractContext {
                contract: vault_addr.clone(),
                fn_name: Symbol::new(&env, "set_token_policy"),
                args: vec![&env],
            }),
        ];
        let old_err = env
            .try_invoke_contract_check_auth::<PasskeyAccountError>(
                &passkey_addr,
                &payload,
                build_webauthn_sig(&env, &sk_old, cred_old, &payload.to_array(), 0x05, None)
                    .into_val(&env),
                &vault_ctx,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(old_err, PasskeyAccountError::PasskeyNotFound);

        env.try_invoke_contract_check_auth::<PasskeyAccountError>(
            &passkey_addr,
            &payload,
            build_webauthn_sig(&env, &sk_new, cred_new, &payload.to_array(), 0x05, None)
                .into_val(&env),
            &vault_ctx,
        )
        .expect("new-domain P-256 passkey must control the exact same Stellar Vault with zero balance loss");

        // 6. Vault balance stayed 100% intact across domain rotation!
        assert_eq!(sac_token.balance(&vault_addr), 1_000_000_000);
        let dest = Address::generate(&env);
        vault_client.owner_withdraw(&sac_addr, &dest, &250_000_000);
        assert_eq!(sac_token.balance(&dest), 250_000_000);
        assert_eq!(sac_token.balance(&vault_addr), 750_000_000);
        let _val_check: Val = true.into_val(&env);
    }
}
