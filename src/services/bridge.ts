import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';

export const fetchBridgeSnapshot = async (
  toriiUrl: string,
  direction: 'inbound' | 'outbound',
  signal?: AbortSignal
) => {
  const client = new ToriiBrowserClient(toriiUrl);
  const [capabilities, routes, page] = await Promise.all([
    client.getSccpCapabilitiesV1({ signal }),
    client.getSccpRegistryV1({ signal }),
    client.listSccpRecentMessagesV1({ direction, limit: 12, signal })
  ]);
  return { capabilities, routes, messages: page.messages };
};
