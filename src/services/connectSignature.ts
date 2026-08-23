import type { ContractCallResponse, DetachedSignablePayload } from '@/types';

export const CONTRACT_CALL_SIGNING_DOMAIN = 'IROHA_TORII_CONTRACT_CALL';

export interface ConnectWalletSignatureRequest {
  domainTag: string;
  bytesBase64: string;
}

export const buildDetachedConnectSignatureRequest = (
  draft: DetachedSignablePayload,
  domainTag: string
): ConnectWalletSignatureRequest => {
  const signingMessage = draft.signing_message_b64?.trim();
  if (!signingMessage) {
    throw new Error('Torii draft did not include signing_message_b64.');
  }
  return {
    domainTag,
    bytesBase64: signingMessage
  };
};

export const buildContractCallConnectSignatureRequest = (
  draft: ContractCallResponse,
  domainTag: string
) => buildDetachedConnectSignatureRequest(draft, domainTag);
