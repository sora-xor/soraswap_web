import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { computeIvmArtifactHashes } from '@iroha/iroha-js/browser';
import { validateCurrentContractManifest } from './contract-manifest.mjs';
import { draftProbeTarget, draftProbeKeys } from './readiness-probes.mjs';
import { verifyBindings } from './sync-contract-bindings.mjs';
import { buildRegistryPayloadFromDirectory, writeRegistryModuleAtomic } from './sync-soraswap-registry.mjs';

const project = process.env.SORASWAP_ROOT;
if (!project || !path.isAbsolute(project) || !process.env.SORASWAP_LOCALNET_DIR ||
    project !== path.join(path.dirname(process.env.SORASWAP_LOCALNET_DIR), 'project')) {
  throw new Error('Run the isolated verification through npm run verify:contracts or npm run verify:local');
}

const compiled = new Map();
for (const key of draftProbeKeys) {
  const target = path.join(project, 'artifacts/compiled', ...key.split('.'));
  const content = await readFile(target + '.manifest.json', 'utf8');
  const result = validateCurrentContractManifest(JSON.parse(content), { label: key, requireMain: true });
  const hashes = computeIvmArtifactHashes(await readFile(target + '.to'));
  if (hashes.codeHashHex !== result.codeHashHex) throw new Error(`${key} bytecode does not match its manifest`);
  draftProbeTarget(key, result.manifest);
  compiled.set(key, result);
}
await verifyBindings(new Map(Array.from(compiled, ([key, value]) => [key, value.manifest])));
console.log(`Verified bytecode and manifests for ${compiled.size} contracts, including web bindings and draft targets.`);

if (!process.argv.includes('--compile-only')) {
  const registry = await buildRegistryPayloadFromDirectory(path.join(project, 'deployments/local'), 'local');
  if (registry.contracts.length !== compiled.size) throw new Error('Incomplete local deployment');
  for (const entry of registry.contracts) {
    const artifact = compiled.get(entry.contractKey);
    if (!artifact || entry.codeHashHex !== artifact.codeHashHex || entry.abiHashHex !== artifact.abiHashHex) {
      throw new Error(`${entry.contractKey} deployment does not match the compiled code and ABI`);
    }
  }
  const output = path.resolve(project, '../soraswapRegistry.ts');
  await writeRegistryModuleAtomic(registry, output);
  console.log(`Verified isolated local registry at ${output}`);
}
