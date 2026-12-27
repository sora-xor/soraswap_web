import { TOKEN_ASSET_ALIASES } from '@/data/soraswap';
import { requireAssetScale, resolveTokenAssetDefinitionId, resolveTokenAssetMetadata } from '@/services/assets';

export { validateContractCallDraft, validateContractCallSubmission } from '@/services/contractDraft';
export { contractRequestBody } from '@/services/contractRequest';
export { CONTRACT_CALL_TTL_MS, assertDraftLive } from '@/services/draftLifetime';
export { assertTairaIdentity, committedHeight, waitForPipelineTransactionStatus } from '@/services/torii';
export { validateContractStateResponse } from '@/services/contracts';
export { decodeMapEntry } from '@/services/liveSoraswap';
export { createToriiFetch, requireCompleteRoutedRead } from '@/services/routedRead';

// Check each alias against the definition used to scale quotes.
export const probeSwapAssets = (baseUrl: string) => Promise.all(
  Object.keys(TOKEN_ASSET_ALIASES).map(async (token) => {
    try {
      const id = await resolveTokenAssetDefinitionId(baseUrl, token);
      const metadata = await resolveTokenAssetMetadata(baseUrl, token);
      if (id !== metadata.id) {
        throw new Error('Alias resolution and asset definition returned different IDs');
      }
      requireAssetScale(metadata, token);
      return { token, ok: true as const, id };
    } catch (error) {
      return { token, ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  })
);
