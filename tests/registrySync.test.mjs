import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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

const writeSpotPair = async (directory, role, options = {}, edit = () => {}) => {
  const name = `dlmm_${role}`;
  const deployment = currentDeploymentRecord({
    contractKey: `dlmm.${name}`, contractAlias: `${name}::dlmm.universal`,
    contractSource: `contracts/dlmm/${name}.ko`, toriiUrl: 'https://taira.sora.org/',
    deployNonce: role === 'pool' ? 4 : 5, codeHashHex: (role === 'pool' ? 'ab' : 'cd').repeat(32),
    ...options,
  });
  const manifest = currentDeploymentManifest(deployment);
  const [main] = manifest.entrypoints;
  const leaf = (kind) => ({ kind: 'Leaf', value: { kind, value: null } });
  if (role === 'pool') {
    manifest.entrypoints.push({
      ...main, name: 'pool_config',
      return_type: '(AssetDefinitionId, AssetDefinitionId, AccountId, int, int, int)',
      return_schema: { nodes: [{ kind: 'Tuple', value: 6 },
        ...['AssetDefinitionId', 'AssetDefinitionId', 'AccountId', 'Int', 'Int', 'Int'].map(leaf)] },
    });
  } else {
    const params = [
      { name: 'amount_in', type_name: 'quantity' },
      { name: 'input_is_base', type_name: 'int' },
      { name: 'min_out', type_name: 'quantity' },
    ];
    const quote = {
      ...main, name: 'quote_direct', params,
      argument_schema: { fields: params.map(({ name, type_name }) => ({
        name, ty: { nodes: [leaf(type_name === 'quantity' ? 'Quantity' : 'Int')] },
      })) },
      return_type: 'quantity', return_schema: { nodes: [leaf('Quantity')] },
    };
    manifest.permissions.push({ name: 'AssetOps', scope: { kind: 'Instance', value: null } });
    manifest.entrypoints.push(quote, {
      ...quote, name: 'route_swap', kind: { kind: 'Kotoage', value: null },
      authorization: { kind: 'Permission', value: 'AssetOps' },
    });
  }
  edit(manifest, deployment);
  await writePair(directory, deployment, manifest);
};

describe('SoraSwap registry sync', () => {
  test('isolates --spot and --check from the full release and preserves the last good output on failure', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soraswap-spot-cli-'));
    const cwd = path.join(root, 'soraswap_web');
    const release = path.join(root, 'soraswap', 'deployments', 'testnet');
    const spot = path.join(release, 'spot');
    const target = path.join(cwd, 'src', 'generated', 'soraswapRegistry.ts');
    const script = fileURLToPath(new URL('../scripts/sync-soraswap-registry.mjs', import.meta.url));
    const run = (args) => promisify(execFile)(process.execPath, [script, ...args], {
      cwd, env: { SORASWAP_REGISTRY_ENV: 'testnet' },
    });
    const build = (env = 'testnet') => buildRegistryPayloadFromDirectory(spot, env, { spot: true });
    try {
      await mkdir(cwd);
      await mkdir(release, { recursive: true });
      await writePair(release, currentDeploymentRecord());
      await expect(build()).rejects.toThrow(/Taira spot evidence directory/u);
      await symlink(release, spot);
      await expect(build()).rejects.toThrow(/Taira spot evidence directory/u);
      await rm(spot);
      await mkdir(spot);
      await writeSpotPair(spot, 'pool');
      await writeSpotPair(spot, 'router');
      await expect(build('local')).rejects.toThrow(/requires the testnet environment/u);
      await expect(run(['--spot', '--spot'])).rejects.toThrow(/Usage/u);
      await run(['--spot']);
      const expected = await build();
      expect(expected).toMatchObject({
        sourceRoot: expect.stringMatching(/deployments\/testnet\/spot$/u),
        sourceEnv: 'testnet', status: 'ready',
        contracts: [
          { contractKey: 'dlmm.dlmm_pool', contractAlias: 'dlmm_pool::dlmm.universal',
            entrypoints: { views: ['main', 'pool_config'], calls: [] } },
          { contractKey: 'dlmm.dlmm_router', contractAlias: 'dlmm_router::dlmm.universal',
            entrypoints: { views: ['main', 'quote_direct'], calls: ['route_swap'] } },
        ],
      });
      const original = await readFile(target, 'utf8');
      expect(original).toContain('"sourceRoot": "../soraswap/deployments/testnet/spot"');
      await run(['--check', '--spot']);
      await expect(run(['--check'])).rejects.toThrow(/does not exactly match/u);
      await rm(path.join(spot, 'dlmm.dlmm_pool.deploy.json'));
      await expect(run(['--spot'])).rejects.toThrow(/manifests without deploy records/u);
      await expect(readFile(target, 'utf8')).resolves.toBe(original);
      await run([]);
      await expect(readFile(target, 'utf8')).resolves.toContain('"contractKey": "n3x.n3x_hub"');
      await expect(readFile(target, 'utf8')).resolves.not.toContain('dlmm.dlmm_pool');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  test('requires the exact shared pair, Taira identity, Applied receipts and spot entrypoint bindings', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-spot-'));
    const build = () => buildRegistryPayloadFromDirectory(directory, 'testnet', { spot: true });
    try {
      await writeSpotPair(directory, 'pool');
      await expect(build()).rejects.toThrow(/must contain exactly/u);
      await writeSpotPair(directory, 'router', { chain: '809574f5-fee7-5e69-bfcf-52451e42d50f' });
      await expect(build()).rejects.toThrow(/current Taira chain and NetworkId/u);
      await writeSpotPair(directory, 'router', { contractAlias: 'dlmm_router::temporary.universal' });
      await expect(build()).rejects.toThrow(/dlmm_router::dlmm.universal/u);
      await writeSpotPair(directory, 'router', { contractSource: 'contracts/other/dlmm_router.ko' });
      await expect(build()).rejects.toThrow(/exact source/u);
      await writeSpotPair(directory, 'router', {}, (_, deployment) => {
        deployment.response.receipt.stages[0].terminal_kind = 'Committed';
      });
      await expect(build()).rejects.toThrow(/state-resolved global Applied evidence/u);
      await writeSpotPair(directory, 'router', {}, (manifest) => { manifest.entrypoints.pop(); });
      await expect(build()).rejects.toThrow(/route_swap/u);
      await writeSpotPair(directory, 'router', {}, (manifest) => {
        manifest.entrypoints[1].kind = { kind: 'Kotoage', value: null };
      });
      await expect(build()).rejects.toThrow(/quote_direct/u);
      await writeSpotPair(directory, 'router', {}, (manifest) => {
        manifest.entrypoints[2].authorization = { kind: 'Anyone', value: null };
      });
      await expect(build()).rejects.toThrow(/route_swap/u);
      await writeSpotPair(directory, 'router');
      await writeSpotPair(directory, 'pool', {}, (manifest) => { manifest.entrypoints.pop(); });
      await expect(build()).rejects.toThrow(/pool_config/u);
      await writeSpotPair(directory, 'pool');
      await writePair(directory, currentDeploymentRecord());
      await expect(build()).rejects.toThrow(/must contain exactly/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects consistent testnet evidence for a retired chain or a different genesis', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-identity-'));
    try {
      const other = { genesisHashHex: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43' };
      const retired = { genesisHashHex: '82531ce8eae8bff6beeca4698bfd13a3bc8bec5f0ee0d23d428c97fc17ab0f3b' };
      for (const identity of [{ chain: '809574f5-fee7-5e69-bfcf-52451e42d50f' }, retired, other]) {
        await writePair(directory, currentDeploymentRecord(identity));
        await expect(buildRegistryPayloadFromDirectory(directory, 'testnet'))
          .rejects.toThrow(/current Taira chain and NetworkId/);
      }
      await writePair(directory, currentDeploymentRecord({ ...other, environment: 'local', chain: 'local' }));
      await expect(buildRegistryPayloadFromDirectory(directory, 'local'))
        .resolves.toMatchObject({ status: 'ready', sourceEnv: 'local' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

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
            chainDiscriminant: 369,
            contractAddress: deployment.contract_address,
            codeHashHex: deployment.code_hash_hex,
            abiHashHex: deployment.abi_hash_hex,
            dataspaceAlias: 'universal',
            dataspaceId: '0',
            entrypoints: { views: ['main'], calls: [] },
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

      const unmarkedStage = currentDeploymentRecord();
      unmarkedStage.response.preflight.transaction_hashes[0] = 'aa'.repeat(32);
      unmarkedStage.response.receipt.stages[0].hash = 'aa'.repeat(32);
      await writePair(directory, unmarkedStage);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /stages\[0\]\.hash .*Iroha marker/u,
      );

      const unmarkedBlock = currentDeploymentRecord();
      unmarkedBlock.response.receipt.readback_block_hash = 'ea'.repeat(32);
      await writePair(directory, unmarkedBlock);
      await expect(buildRegistryPayloadFromDirectory(directory, 'testnet')).rejects.toThrow(
        /readback_block_hash .*Iroha marker/u,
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
