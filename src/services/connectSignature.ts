import type { ConnectPermissions, ContractCallResponse, DetachedSignablePayload } from '@/types';

export type ConnectWalletSignatureRequest =
  | {
      type: 'raw';
      domainTag: string;
      bytesBase64: string;
    }
  | {
      type: 'tx';
      txBytesBase64: string;
    };

export const hasConnectSigningGrant = (grant: ConnectPermissions | null) => {
  if (!grant) return false;
  if (grant.methods.includes('sign_transaction') && grant.resources === null) return true;
  return grant.methods.includes('sign_raw') && (grant.resources === null || grant.resources.length > 0);
};

export const permitsConnectSignature = (
  grant: ConnectPermissions | null,
  type: ConnectWalletSignatureRequest['type'],
  domainTag?: string
) => {
  if (!grant?.methods.includes(type === 'tx' ? 'sign_transaction' : 'sign_raw')) return false;
  // A scoped raw grant authorizes only its domain. This terminal has no mapping
  // from opaque transaction bytes to a restricted resource.
  return grant.resources === null || (type === 'raw' && !!domainTag && grant.resources.includes(domainTag));
};

export const walletSigningRestriction = (
  approved: boolean,
  grant: ConnectPermissions | null,
  draft: DetachedSignablePayload | null,
  domainTag: string
) => {
  if (!approved) return '';
  if (!permitsConnectSignature(grant, 'tx') && !permitsConnectSignature(grant, 'raw', domainTag)) {
    return 'Wallet connected · read-only';
  }
  if (draft) {
    const type = draft.signing_message_b64?.trim() ? 'raw' : 'tx';
    if (!permitsConnectSignature(grant, type, domainTag)) return 'Wallet did not grant this signing method';
  }
  return '';
};

export const buildDetachedConnectSignatureRequest = (
  draft: DetachedSignablePayload,
  domainTag: string
): ConnectWalletSignatureRequest => {
  const signingMessage = draft.signing_message_b64?.trim();
  if (signingMessage) {
    return {
      type: 'raw',
      domainTag,
      bytesBase64: signingMessage
    };
  }

  const scaffoldBytes =
    draft.transaction_scaffold_b64?.trim() || draft.signed_transaction_b64?.trim();
  if (scaffoldBytes) {
    return {
      type: 'tx',
      txBytesBase64: scaffoldBytes
    };
  }

  throw new Error('Torii draft did not include a detached signing message or signable transaction bytes.');
};

export const buildContractCallConnectSignatureRequest = (
  draft: ContractCallResponse,
  domainTag: string
) => buildDetachedConnectSignatureRequest(draft, domainTag);
