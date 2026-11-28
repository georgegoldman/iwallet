import fs from 'node:fs';
import {
  decodeMachineSecretInput,
  getMachineVaultDir,
  listMachineVaultEntries,
  saveSecretToMachineVault,
} from './vault-store.js';

function usage(): void {
  console.log(`iWallet Machine-Local ZK Vault CLI (~/.iwallet/zk-keys/)

Usage:
  pnpm --dir backend run signer:list
  pnpm --dir backend run signer:import <path/to/file.iwallet-key.json | iwallet-secret-v1:...>
  pnpm --dir backend run signer:import --secret <decimal> --salt <decimal> [--identity-id 0x...] [--owner 0x...]
`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = (args[0] || '').trim().toLowerCase();

  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  if (cmd === 'list') {
    const dir = getMachineVaultDir();
    const entries = await listMachineVaultEntries(dir);
    console.log(`Machine Vault Directory: ${dir}`);
    if (entries.length === 0) {
      console.log('No ZK keys stored yet.');
      return;
    }
    for (const e of entries) {
      console.log(
        `  - ${e.identityHashHex}  (file: ${e.fileName}${e.identityId ? `, vault: ${e.identityId}` : ''})`
      );
    }
    return;
  }

  if (cmd === 'import') {
    const rest = args.slice(1);
    let rawObj: unknown;
    const secretIdx = rest.indexOf('--secret');
    const saltIdx = rest.indexOf('--salt');
    if (secretIdx !== -1 || saltIdx !== -1) {
      const zk_secret = secretIdx !== -1 ? rest[secretIdx + 1] : undefined;
      const salt = saltIdx !== -1 ? rest[saltIdx + 1] : undefined;
      const idIdx = rest.indexOf('--identity-id');
      const ownerIdx = rest.indexOf('--owner');
      if (!zk_secret || !salt) {
        throw new Error('Both --secret <decimal> and --salt <decimal> are required.');
      }
      rawObj = {
        format: 'iwallet-zk-secret-v1',
        zk_secret,
        salt,
        ...(idIdx !== -1 && rest[idIdx + 1] ? { identityId: rest[idIdx + 1] } : {}),
        ...(ownerIdx !== -1 && rest[ownerIdx + 1] ? { passkeyAddress: rest[ownerIdx + 1] } : {}),
      };
    } else {
      const target = rest[0];
      if (!target) {
        throw new Error('Provide a path to .iwallet-key.json, an iwallet-secret-v1:... string, or --secret / --salt.');
      }
      const rawText = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : target;
      rawObj = decodeMachineSecretInput(rawText);
    }

    const { record, filePath } = await saveSecretToMachineVault(rawObj);
    console.log(`✓ Saved verified ZK key to machine vault (0600):`);
    console.log(`  Commitment: ${record.identityHashHex}`);
    console.log(`  File:       ${filePath}`);
    return;
  }

  throw new Error(`Unknown command "${cmd}".`);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
