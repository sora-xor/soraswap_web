import {
  SCCP_DOMAIN_BSC,
  SCCP_DOMAIN_ETH,
  SCCP_DOMAIN_SOLANA,
  SCCP_DOMAIN_SORA,
  SCCP_DOMAIN_TRON
} from '@iroha/iroha-js/sccp';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_DOMAINS,
  bridgeDomainLabel,
  resolveBridgeDomain
} from '@/services/bridge';

describe('bridge capability inventory', () => {
  it('exposes only the closed SCCP V1 domain set', () => {
    expect(BRIDGE_DOMAINS.map((domain) => domain.id)).toEqual([
      SCCP_DOMAIN_SORA,
      SCCP_DOMAIN_ETH,
      SCCP_DOMAIN_BSC,
      SCCP_DOMAIN_SOLANA,
      SCCP_DOMAIN_TRON
    ]);
    expect(BRIDGE_DOMAINS.some((domain) => domain.id === 4)).toBe(false);
  });

  it('resolves known domains without inventing support for unknown ids', () => {
    expect(resolveBridgeDomain(SCCP_DOMAIN_SOLANA)?.key).toBe('solana');
    expect(bridgeDomainLabel(SCCP_DOMAIN_TRON)).toBe('TRON');
    expect(resolveBridgeDomain(99)).toBeNull();
    expect(bridgeDomainLabel(99)).toBe('Domain 99');
  });
});
