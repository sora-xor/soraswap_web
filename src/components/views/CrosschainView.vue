<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { BRIDGE_DOMAINS, bridgeDomainLabel, normalizeBridgeHeight, normalizeBridgeMessageId, readBridgeLookupHistory, rememberBridgeLookup } from '@/services/bridge';
import { shorten } from '@/services/format';
import { toriiClient } from '@/services/torii';
import type {
  BridgeFinalityBundleResponse,
  BridgeFinalityProofResponse,
  BridgeLookupRecord,
  BridgeProofSubmitResult,
  SccpMessageBundleResponse,
  SccpProofRequestResponse
} from '@/types';

const props = defineProps<{
  toriiUrl: string;
  authorityAccountId: string | null;
  connectReady: boolean;
  submitBridgeProofViaConnect: (input: {
    destinationProofBase64: string;
  }) => Promise<BridgeProofSubmitResult>;
}>();

const emit = defineEmits<{
  (e: 'open-connect'): void;
}>();

const messageIdInput = ref('');
const finalityHeightInput = ref('');
const destinationProofBase64 = ref('');
const messageBundle = ref<SccpMessageBundleResponse | null>(null);
const proofRequest = ref<SccpProofRequestResponse | null>(null);
const finalityProof = ref<BridgeFinalityProofResponse | null>(null);
const finalityBundle = ref<BridgeFinalityBundleResponse | null>(null);
const lookupHistory = ref<BridgeLookupRecord[]>(readBridgeLookupHistory());
const lookupBusy = ref(false);
const lookupError = ref<string | null>(null);
const finalityBusy = ref(false);
const finalityError = ref<string | null>(null);
const submitBusy = ref(false);
const submitError = ref<string | null>(null);
const submitResult = ref<BridgeProofSubmitResult | null>(null);
let lookupGeneration = 0;
let finalityGeneration = 0;
let submitGeneration = 0;

const transfer = computed<Record<string, unknown> | null>(() => {
  const payload = messageBundle.value?.payload;
  return payload && typeof payload.Transfer === 'object' ? payload.Transfer : null;
});

const targetDomain = computed(() => {
  const value = transfer.value?.dest_domain ?? proofRequest.value?.public_inputs.target_domain;
  return typeof value === 'number' ? value : null;
});

const finalityHeight = computed(() => {
  const value = proofRequest.value?.public_inputs.finality_height;
  return typeof value === 'string' ? value : '';
});

const pushHistory = (record: BridgeLookupRecord) => {
  lookupHistory.value = rememberBridgeLookup(record);
};

const lookupMessage = async () => {
  const generation = ++lookupGeneration;
  lookupBusy.value = true;
  lookupError.value = null;
  messageBundle.value = null;
  proofRequest.value = null;
  submitResult.value = null;
  try {
    const messageId = normalizeBridgeMessageId(messageIdInput.value);
    const [nextBundle, nextRequest] = await Promise.all([
      toriiClient.fetchSccpMessageBundle(props.toriiUrl, messageId),
      toriiClient.fetchSccpProofRequest(props.toriiUrl, messageId)
    ]);
    if (generation !== lookupGeneration) return;
    if (!nextBundle || !nextRequest) {
      throw new Error(`No complete SCCP transfer proof material was found for ${messageId}.`);
    }
    messageBundle.value = nextBundle;
    proofRequest.value = nextRequest;
    messageIdInput.value = messageId;
    finalityHeightInput.value = nextRequest.public_inputs.finality_height;
    pushHistory({
      kind: 'message',
      value: messageId,
      label: `Transfer ${shorten(messageId, 12, 10)}`,
      subtitle: `${bridgeDomainLabel(nextRequest.public_inputs.target_domain)} destination`,
      success: true,
      lookedUpAt: Date.now()
    });
    pushHistory({
      kind: 'proof_request',
      value: messageId,
      label: `Proof request ${shorten(nextRequest.request_hash, 12, 10)}`,
      subtitle: String(nextRequest.backend.backend),
      success: true,
      lookedUpAt: Date.now()
    });
  } catch (caught) {
    if (generation !== lookupGeneration) return;
    lookupError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (generation === lookupGeneration) lookupBusy.value = false;
  }
};

const lookupFinality = async () => {
  const generation = ++finalityGeneration;
  finalityBusy.value = true;
  finalityError.value = null;
  finalityProof.value = null;
  finalityBundle.value = null;
  try {
    const height = normalizeBridgeHeight(finalityHeightInput.value);
    const [nextProof, nextBundle] = await Promise.all([
      toriiClient.fetchBridgeFinality(props.toriiUrl, height),
      toriiClient.fetchBridgeFinalityBundle(props.toriiUrl, height)
    ]);
    if (generation !== finalityGeneration) return;
    if (!nextProof || !nextBundle) throw new Error(`No bridge finality proof was found at height ${height}.`);
    finalityProof.value = nextProof;
    finalityBundle.value = nextBundle;
    pushHistory({
      kind: 'finality',
      value: String(height),
      label: `Finality height ${height}`,
      subtitle: shorten(nextBundle.commitment.block_hash, 12, 10),
      success: true,
      lookedUpAt: Date.now()
    });
  } catch (caught) {
    if (generation !== finalityGeneration) return;
    finalityError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (generation === finalityGeneration) finalityBusy.value = false;
  }
};

const submitDestinationProof = async () => {
  const generation = ++submitGeneration;
  submitBusy.value = true;
  submitError.value = null;
  submitResult.value = null;
  try {
    if (!messageBundle.value || !proofRequest.value) {
      throw new Error('Load the transfer message bundle and proof request first.');
    }
    if (!destinationProofBase64.value.trim()) {
      throw new Error('Paste the canonical destination proof artifact base64.');
    }
    if (!props.authorityAccountId) throw new Error('Choose the submitting Sora authority account.');
    if (!props.connectReady) throw new Error('Approve Iroha Connect before submitting the proof.');
    const result = await props.submitBridgeProofViaConnect({
      destinationProofBase64: destinationProofBase64.value.trim()
    });
    if (generation !== submitGeneration) return;
    submitResult.value = result;
  } catch (caught) {
    if (generation !== submitGeneration) return;
    submitError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (generation === submitGeneration) submitBusy.value = false;
  }
};

const useHistory = (record: BridgeLookupRecord) => {
  if (record.kind === 'finality') {
    finalityHeightInput.value = record.value;
    void lookupFinality();
    return;
  }
  messageIdInput.value = record.value;
  void lookupMessage();
};

watch(
  () => props.toriiUrl,
  () => {
    lookupGeneration += 1;
    finalityGeneration += 1;
    submitGeneration += 1;
    lookupBusy.value = false;
    finalityBusy.value = false;
    submitBusy.value = false;
    lookupError.value = null;
    finalityError.value = null;
    submitError.value = null;
    messageBundle.value = null;
    proofRequest.value = null;
    finalityProof.value = null;
    finalityBundle.value = null;
    submitResult.value = null;
  }
);

watch(
  () => props.authorityAccountId,
  () => {
    submitGeneration += 1;
    submitBusy.value = false;
    submitError.value = null;
    submitResult.value = null;
  }
);

onBeforeUnmount(() => {
  lookupGeneration += 1;
  finalityGeneration += 1;
  submitGeneration += 1;
});
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">SCCP transfer bridge</p>
      <h2 class="panel-title">Inspect one transfer proof pipeline end to end</h2>
      <p class="panel-subtitle">
        Load the canonical transfer message bundle and destination proof request, inspect its Sora v2 finality anchor, then submit the generated destination proof through Iroha Connect.
      </p>
      <div class="action-row">
        <span v-for="domain in BRIDGE_DOMAINS" :key="domain.id" class="tag">
          {{ domain.shortLabel }} · {{ domain.id }}
        </span>
      </div>
    </section>

    <div v-if="lookupError" class="notice is-danger">{{ lookupError }}</div>
    <div v-if="finalityError" class="notice is-danger">{{ finalityError }}</div>
    <div v-if="submitError" class="notice is-danger">{{ submitError }}</div>

    <section class="panel">
      <p class="eyebrow">1 · Transfer material</p>
      <h3 class="panel-title">Message bundle and proof request</h3>
      <label class="field">
        <span>Message id</span>
        <input v-model="messageIdInput" class="input mono" placeholder="64 lowercase hexadecimal characters" />
      </label>
      <div class="action-row">
        <button class="button" type="button" :disabled="lookupBusy" @click="lookupMessage">
          {{ lookupBusy ? 'Loading transfer…' : 'Load transfer' }}
        </button>
      </div>
    </section>

    <div v-if="messageBundle && proofRequest" class="split-grid">
      <section class="panel">
        <p class="eyebrow">Message</p>
        <h3 class="panel-title">Transfer commitment</h3>
        <div class="summary-list">
          <div><span>Message id</span><strong class="mono">{{ proofRequest.public_inputs.message_id }}</strong></div>
          <div><span>Destination</span><strong>{{ targetDomain === null ? '--' : bridgeDomainLabel(targetDomain) }}</strong></div>
          <div><span>Amount</span><strong>{{ transfer?.amount ?? '--' }}</strong></div>
          <div><span>Commitment root</span><strong class="mono">{{ messageBundle.commitment_root }}</strong></div>
        </div>
        <div class="code-block mono">{{ JSON.stringify(messageBundle, null, 2) }}</div>
      </section>

      <section class="panel">
        <p class="eyebrow">Destination verifier</p>
        <h3 class="panel-title">Proof request</h3>
        <div class="summary-list">
          <div><span>Backend</span><strong>{{ proofRequest.backend.backend }}</strong></div>
          <div><span>Finality height</span><strong>{{ finalityHeight }}</strong></div>
          <div><span>Request hash</span><strong class="mono">{{ proofRequest.request_hash }}</strong></div>
          <div><span>Route configuration</span><strong class="mono">{{ proofRequest.route_configuration_hash }}</strong></div>
        </div>
        <div class="code-block mono">{{ JSON.stringify(proofRequest, null, 2) }}</div>
      </section>
    </div>

    <section class="panel">
      <p class="eyebrow">2 · Sora finality</p>
      <h3 class="panel-title">Verify the referenced v2 finality surface</h3>
      <div class="form-grid">
        <label class="field">
          <span>Block height</span>
          <input v-model="finalityHeightInput" class="input" inputmode="numeric" placeholder="1" />
        </label>
      </div>
      <div class="action-row">
        <button class="button is-soft" type="button" :disabled="finalityBusy" @click="lookupFinality">
          {{ finalityBusy ? 'Loading finality…' : 'Load finality proof' }}
        </button>
      </div>
      <div v-if="finalityBundle" class="summary-list">
        <div><span>Network id</span><strong class="mono">{{ finalityBundle.commitment.network_id }}</strong></div>
        <div><span>Height context</span><strong class="mono">{{ finalityBundle.commitment.height_context_id }}</strong></div>
        <div><span>Block hash</span><strong class="mono">{{ finalityBundle.commitment.block_hash }}</strong></div>
        <div><span>SCCP root</span><strong class="mono">{{ finalityBundle.finality_proof.block_header.sccp_commitment_root || '--' }}</strong></div>
      </div>
      <div v-if="finalityProof" class="code-block mono">{{ JSON.stringify({ proof: finalityProof, bundle: finalityBundle }, null, 2) }}</div>
    </section>

    <section class="panel">
      <p class="eyebrow">3 · Destination proof</p>
      <h3 class="panel-title">Prepare, sign, and submit the canonical artifact</h3>
      <p class="panel-subtitle">
        This input is the canonical base64 Norito destination proof artifact produced for the loaded proof request. Message bundles are not accepted here.
      </p>
      <label class="field">
        <span>Destination proof artifact base64</span>
        <textarea v-model="destinationProofBase64" class="input mono" rows="6" placeholder="Canonical RFC 4648 base64 with padding"></textarea>
      </label>
      <div class="action-row">
        <button v-if="!connectReady" class="button is-soft" type="button" @click="emit('open-connect')">Connect wallet</button>
        <button class="button" type="button" :disabled="submitBusy || !connectReady" @click="submitDestinationProof">
          {{ submitBusy ? 'Submitting proof…' : 'Submit destination proof' }}
        </button>
      </div>
      <div v-if="submitResult" class="code-block mono">{{ JSON.stringify(submitResult, null, 2) }}</div>
    </section>

    <section v-if="lookupHistory.length" class="panel">
      <p class="eyebrow">Recent lookups</p>
      <div class="stack">
        <button
          v-for="record in lookupHistory"
          :key="`${record.kind}:${record.value}`"
          class="button is-ghost"
          type="button"
          @click="useHistory(record)"
        >
          {{ record.label }} · {{ record.subtitle }}
        </button>
      </div>
    </section>
  </div>
</template>
