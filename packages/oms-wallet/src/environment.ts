import type { EndorsementConfig } from './internal/protocol/endorsement.js';

import { OMSWalletValidationError } from './errors.js';
import { routePublishableKey } from './internal/protocol/publishableKey.js';

/** The service URLs a publishable key selects. */
export interface OMSWalletEnvironment {
  walletApiUrl: string;
  indexerGatewayUrl: string;
  solanaIndexerGatewayUrl: string;
  tronIndexerGatewayUrl: string;
}

export interface ParsedPublishableKey extends OMSWalletEnvironment {
  projectId: string;
  trustedPcr0s: ReadonlyArray<string>;
  endorsement: EndorsementConfig | undefined;
}

export function parsePublishableKey(publishableKey: string): ParsedPublishableKey {
  // Untyped callers can pass anything, such as an unset environment variable.
  const key: unknown = publishableKey;
  if (typeof key !== 'string') throw invalidPublishableKey();
  const route = routePublishableKey(key);
  if (!route) {
    throw invalidPublishableKey(key);
  }

  return {
    projectId: route.projectId,
    walletApiUrl: route.apiUrl,
    indexerGatewayUrl: `${route.apiUrl}/v1/IndexerGateway/`,
    solanaIndexerGatewayUrl: `${route.apiUrl}/v1/SolanaIndexerGateway/`,
    tronIndexerGatewayUrl: `${route.apiUrl}/v1/TronIndexerGateway/`,
    trustedPcr0s: route.trustedPcr0s,
    endorsement: route.endorsement
  };
}

/** Never repeats the value: it may be a secret key. */
function invalidPublishableKey(key?: string): OMSWalletValidationError {
  return new OMSWalletValidationError({
    message: key?.trim().startsWith('sk_')
      ? 'Invalid publishableKey: got a secret key. Secret keys belong on a server only.'
      : 'Invalid publishableKey: expected pk_sdbx_... or pk_live_... from the OMS Dashboard.'
  });
}
