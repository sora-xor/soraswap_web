import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  buildRegistryPayloadFromDirectory,
  renderRegistryModule,
  verifyRegistryModule,
  writeRegistryModuleAtomic,
} from '../scripts/sync-soraswap-registry.mjs';
import {
  canonicalHashLiteral,
  currentDeploymentManifest,
  currentDeploymentRecord,
} from './currentDeploymentFixture.mjs';

const writePair = async (directory, deployment, manifest = currentDeploymentManifest(deployment)) => {
  const prefix = path.join(directory, deployment.contract_key);
  await writeFile(`${prefix}.deploy.json`, JSON.stringify(deployment), 'utf8');
  await writeFile(`${prefix}.manifest.json`, JSON.stringify(manifest), 'utf8');
};

describe('SoraSwap registry sync', () => {
  test('imports safely and builds only from complete exact deployment evidence', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-registry-sync-'));

    try {
      const deployment = currentDeploymentRecord();
      await writePair(directory, deployment);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).resolves.toMatchObject({
        status: 'ready',
        sourceEnv: 'testnet',
        generatedAt: deployment.generated_at,
        contracts: [
          {
            contractKey: deployment.contract_key,
            contractAddress: deployment.contract_address,
            codeHashHex: deployment.code_hash_hex,
            abiHashHex: deployment.abi_hash_hex,
            dataspaceAlias: 'universal',
            dataspaceId: '0',
            entrypoints: ['main'],
          },
        ],
      });

      const invalidManifest = currentDeploymentManifest(deployment);
      invalidManifest.code_hash = `hash:${deployment.code_hash_hex.toUpperCase()}#ZZZZ`;
      await writePair(directory, deployment, invalidManifest);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /canonical nonzero checksummed hash literal/u,
      );

      const uppercaseHash = currentDeploymentRecord();
      uppercaseHash.code_hash_hex = 'AB'.repeat(32);
      await writePair(directory, uppercaseHash);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /exact nonzero lowercase 32-byte hash/u,
      );

      const legacyResponse = currentDeploymentRecord();
      legacyResponse.response.legacy_tx_hash = legacyResponse.response.receipt.commit.hash;
      await writePair(directory, legacyResponse);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /unsupported: legacy_tx_hash/u,
      );

      const pending = currentDeploymentRecord();
      pending.response.receipt.stages[0].terminal_kind = 'Committed';
      await writePair(directory, pending);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /state-resolved global Applied evidence/u,
      );

      const invalidSource = currentDeploymentRecord();
      invalidSource.contract_source = '';
      await writePair(directory, invalidSource);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /contract_source must be a non-empty exact string/u,
      );

      const predecessorManifest = currentDeploymentRecord();
      await writePair(directory, predecessorManifest, {
        abi_hash: canonicalHashLiteral(predecessorManifest.abi_hash_hex),
        code_hash: canonicalHashLiteral(predecessorManifest.code_hash_hex),
        contract_key: predecessorManifest.contract_key,
        entrypoints: [{ name: 'main' }],
        environment: predecessorManifest.environment,
        generated_at: predecessorManifest.generated_at,
      });
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /does not match the exact current contract-manifest fields/u,
      );

      const unsupportedManifest = currentDeploymentManifest(deployment);
      unsupportedManifest.legacy_contract_id = deployment.contract_address;
      await writePair(directory, deployment, unsupportedManifest);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /unsupported: legacy_contract_id/u,
      );

      const sourceMismatch = currentDeploymentManifest(deployment);
      sourceMismatch.contract_source = 'contracts/legacy/n3x.ko';
      await writePair(directory, deployment, sourceMismatch);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /selected environment, contract, and source/u,
      );

      const malformedAddress = currentDeploymentRecord({
        contractAddress: 'sorac1contract',
      });
      await writePair(directory, malformedAddress);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /contract_address is not the exact canonical V1 address derived/u,
      );

      const canonicalAddressFor369 = currentDeploymentRecord().contract_address;
      const wrongDiscriminantAddress = currentDeploymentRecord({
        chainDiscriminant: 370,
        contractAddress: canonicalAddressFor369,
      });
      await writePair(directory, wrongDiscriminantAddress);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /response\.chain_discriminant is not bound to the expected chain discriminant 369/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('atomically writes the exact ready module and detects stale generated output', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-registry-atomic-'));
    const evidenceDirectory = path.join(directory, 'evidence');
    const targetPath = path.join(directory, 'generated', 'soraswapRegistry.ts');

    try {
      await mkdir(evidenceDirectory);
      const deployment = currentDeploymentRecord();
      await writePair(evidenceDirectory, deployment);
      const payload = await buildRegistryPayloadFromDirectory(evidenceDirectory, 'testnet');

      await writeRegistryModuleAtomic(payload, targetPath);
      await expect(readFile(targetPath, 'utf8')).resolves.toBe(renderRegistryModule(payload));
      await expect(verifyRegistryModule(payload, targetPath)).resolves.toBeUndefined();
      expect((await readdir(path.dirname(targetPath))).filter((name) => name.endsWith('.tmp'))).toEqual([]);

      await writeFile(targetPath, 'stale registry\n', 'utf8');
      await expect(verifyRegistryModule(payload, targetPath)).rejects.toThrow(
        /does not exactly match current deployment evidence/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('gates every Taira static packaging path on regenerated exact testnet evidence', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    );
    expect(packageJson.scripts['prepare:taira-registry']).toBe(
      'npm run sync:registry:testnet && npm run verify:registry:testnet',
    );
    expect(packageJson.scripts['verify:registry:testnet']).toContain('--check');
    expect(packageJson.scripts['verify:taira-release']).toMatch(
      /^npm run prepare:taira-registry && /u,
    );
    expect(packageJson.scripts['taira:package']).toMatch(
      /^npm run verify:taira-release && /u,
    );
    expect(packageJson.scripts['taira:proposal']).toMatch(
      /^npm run verify:taira-release && /u,
    );
    expect(packageJson.scripts['taira:publish']).toMatch(
      /^npm run verify:taira-release && /u,
    );
  });
});
