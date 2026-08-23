import {
  SCCP_DOMAIN_BSC,
  SCCP_DOMAIN_ETH,
  SCCP_DOMAIN_SOLANA,
  SCCP_DOMAIN_SORA,
  SCCP_DOMAIN_TRON
} from '@iroha/iroha-js/sccp';
import type { BridgeDomainDescriptor } from '@/types';

/**
 * SCCP V1 has a closed domain inventory. Domain 4 is retired and deliberately
 * absent; UI code must not infer support for a chain that is not listed here.
 */
export const BRIDGE_DOMAINS: readonly BridgeDomainDescriptor[] = Object.freeze([
  {
    id: SCCP_DOMAIN_SORA,
    key: 'sora',
    label: 'Sora Taira',
    family: 'Sora',
    direction: 'local',
    shortLabel: 'SORA'
  },
  {
    id: SCCP_DOMAIN_ETH,
    key: 'ethereum',
    label: 'Ethereum',
    family: 'EVM',
    direction: 'remote',
    shortLabel: 'ETH'
  },
  {
    id: SCCP_DOMAIN_BSC,
    key: 'bsc',
    label: 'BNB Smart Chain',
    family: 'EVM',
    direction: 'remote',
    shortLabel: 'BSC'
  },
  {
    id: SCCP_DOMAIN_SOLANA,
    key: 'solana',
    label: 'Solana',
    family: 'Solana',
    direction: 'remote',
    shortLabel: 'SOL'
  },
  {
    id: SCCP_DOMAIN_TRON,
    key: 'tron',
    label: 'TRON',
    family: 'TRON',
    direction: 'remote',
    shortLabel: 'TRON'
  }
]);

export const resolveBridgeDomain = (domainId: number) =>
  BRIDGE_DOMAINS.find((domain) => domain.id === Number(domainId)) || null;

export const bridgeDomainLabel = (domainId: number) =>
  resolveBridgeDomain(domainId)?.label || `Domain ${domainId}`;
