export const DEFAULT_TORII_URL: string;
export const DEFAULT_IROHA_DIR: string;
export const DEFAULT_TAIRA_CID_HOST_SUFFIX: string;
export const DEFAULT_LIVE_CID_HOST_SUFFIX: string;

export function stripTrailingSlashes(value: string): string;
export function deriveHostnameFromToriiUrl(toriiUrl: string): string;
export function deriveCidHostSuffixFromToriiUrl(toriiUrl: string): string | null;
export function sanitizeArtifactSegment(value: string): string;
export function encodeBase32Lower(data: readonly number[] | Uint8Array): string;
export function resolveContentCidFromManifestValue(manifestValue: {
  root_cid?: unknown;
} | null | undefined): string;
export function createCidGatewayPath(contentCid: string): string;
export function createCidGatewayUrl(toriiUrl: string, contentCid: string): string;
export function createCidHostUrl(contentCid: string, cidHostSuffix?: string | null): string | null;
export function createPendingProviderIngest<Prepare>(prepare: Prepare): {
  state: 'awaiting_finalized_provider_assignment';
  queued: false;
  direct_http_ingest: false;
  prepare: Prepare;
};
export function resolveCanonicalManifestDigest(
  submitSummary: unknown | undefined,
  proofSummary: unknown
): string;
export function validateCidLookupRecord(
  value: unknown,
  requestedContentCid: string,
  requestedManifestDigestHex: string
): {
  record: Record<string, unknown>;
  contentCid: string;
  manifestDigestHex: string;
  fileCount: number;
  returnedFileCount: number;
};
export function validatePinManifestFinalizedRecord(value: unknown, requestedDigestHex: string): {
  record: Record<string, unknown>;
  status: 'Pending' | 'Approved' | 'Retired';
  epoch: number | null;
};
export function validateApprovedPinManifestFinalizedRecord(
  value: unknown,
  requestedDigestHex: string,
  requestedContentCid: string
): {
  record: Record<string, unknown>;
  status: 'Approved';
  epoch: number;
  contentCid: string;
};
