import { mkdtempSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { tairaRouterArtifact } from '../scripts/taira-call-verifier.mjs';

test('the Taira profile pins the shared deployment and rejects changed override bytes', () => {
  const pinned = tairaRouterArtifact();
  expect(pinned).toMatch(/taira-market[/\\]dlmm_router\.to$/);
  const root = mkdtempSync(join(tmpdir(), 'soraswap-router-'));
  try {
    const dir = join(root, 'artifacts/compiled/dlmm');
    mkdirSync(dir, { recursive: true });
    for (const file of ['dlmm_router.to', 'dlmm_router.manifest.json']) {
      copyFileSync(join(dirname(pinned), file), join(dir, file));
    }
    expect(tairaRouterArtifact(root)).toBe(join(dir, 'dlmm_router.to'));
    writeFileSync(join(dir, 'dlmm_router.to'), 'another build');
    expect(() => tairaRouterArtifact(root)).toThrow(/differs from the shared Taira deployment/);
    expect(tairaRouterArtifact()).toBe(pinned);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
