// DO NOT EDIT. Copied from packages/oms-wallet-protocol/src/publishableKey.ts by
// `pnpm --filter oms-wallet-protocol sync`; edit the source there and run it again.

import type { EndorsementConfig } from './endorsement.js';

export type WaasStage = 'local' | 'dev' | 'stg' | 'production';
export type WaasMode = 'sdbx' | 'live';

export interface PublishableKeyRoute {
  projectId: string;
  /** WaaS API origin, for example `https://api.polygon.technology`. */
  apiUrl: string;
  stage: WaasStage;
  mode: WaasMode;
  /** PCR0 measurements of the enclave builds deployed for this stage, as lowercase hex. */
  trustedPcr0s: ReadonlyArray<string>;
  /**
   * How an enclave release is endorsed for this stage; absent where none is, and the `council` and
   * `both` attestation policies then reject.
   */
  endorsement?: EndorsementConfig;
}

// All-zero PCR0 = a debug enclave, which proves nothing about the code it runs.
export const DEBUG_PCR0 = '0'.repeat(96);

// Measurements are pinned to the deployed WaaS builds. Production measurements are published in
// WaaS GitHub releases; Staging can advance between releases. During rotation, publish an SDK that
// trusts both measurements before deploying the replacement, then remove the retired measurement.
const debugPcr0s: ReadonlyArray<string> = [DEBUG_PCR0];
// v1.3.0 is the first release whose attestations are `Sequence/2`, which sign-in requires, so no
// earlier measurement is trusted.
const stagingPcr0s: ReadonlyArray<string> = [
  // v1.3.0+next
  '982d091f57a360e79219dfdd5fcb469318766702127cc546eee8bd7b5e275c99ab12ebc3dba91d01e8de6bc862761485'
];
const productionPcr0s: ReadonlyArray<string> = [
  // v1.3.0
  'c2f51e0dfe9032b98e6d8ce242aeafde599bb10b3814a1b399c50c30700cd09632da5f9f097f2c4626f8a1a2f66905a9'
];

// Trusted third parties sign the PCR0 of each release, and the `council` and `both` attestation
// policies accept a PCR0 that enough of them signed. Production has three parties and needs two of
// them, over a release named `vMAJOR.MINOR.PATCH`. Staging has one key and needs it, over a release
// named `vMAJOR.MINOR.PATCH+next`, so neither accepts the other's endorsement whoever signed it.
// Development and local run debug enclaves and have no endorsement.
//
// `ttps` has one entry per party, holding its P-384 public keys as lowercase hex of the
// uncompressed point; a party has more than one key only while it rotates, and no key may appear
// twice. No key exists yet, so both lists are empty and those policies reject everywhere. Adding
// keys must not change a threshold: it is set here, never worked out from the number of keys.
const stagingEndorsement: EndorsementConfig = { ttps: [], threshold: 1, releaseSuffix: '+next' };
const productionEndorsement: EndorsementConfig = { ttps: [], threshold: 2, releaseSuffix: '' };

const routes: ReadonlyArray<{
  prefix: string;
  apiUrl: string;
  stage: WaasStage;
  mode: WaasMode;
  trustedPcr0s: ReadonlyArray<string>;
  endorsement?: EndorsementConfig;
}> = [
  {
    prefix: 'pk_local_sdbx_',
    apiUrl: 'https://sandbox-api.local.polygon-dev.technology',
    stage: 'local',
    mode: 'sdbx',
    trustedPcr0s: debugPcr0s
  },
  {
    prefix: 'pk_local_live_',
    apiUrl: 'https://api.local.polygon-dev.technology',
    stage: 'local',
    mode: 'live',
    trustedPcr0s: debugPcr0s
  },
  {
    prefix: 'pk_dev_sdbx_',
    apiUrl: 'https://sandbox-api.dev.polygon-dev.technology',
    stage: 'dev',
    mode: 'sdbx',
    trustedPcr0s: debugPcr0s
  },
  {
    prefix: 'pk_dev_live_',
    apiUrl: 'https://api.dev.polygon-dev.technology',
    stage: 'dev',
    mode: 'live',
    trustedPcr0s: debugPcr0s
  },
  {
    prefix: 'pk_stg_sdbx_',
    apiUrl: 'https://sandbox-api.stg.polygon-dev.technology',
    stage: 'stg',
    mode: 'sdbx',
    trustedPcr0s: stagingPcr0s,
    endorsement: stagingEndorsement
  },
  {
    prefix: 'pk_stg_live_',
    apiUrl: 'https://api.stg.polygon-dev.technology',
    stage: 'stg',
    mode: 'live',
    trustedPcr0s: stagingPcr0s,
    endorsement: stagingEndorsement
  },
  {
    prefix: 'pk_sdbx_',
    apiUrl: 'https://sandbox-api.polygon.technology',
    stage: 'production',
    mode: 'sdbx',
    trustedPcr0s: productionPcr0s,
    endorsement: productionEndorsement
  },
  {
    prefix: 'pk_live_',
    apiUrl: 'https://api.polygon.technology',
    stage: 'production',
    mode: 'live',
    trustedPcr0s: productionPcr0s,
    endorsement: productionEndorsement
  }
];

/**
 * Reads the environment a publishable key belongs to, or `undefined` for a malformed key. A key is
 * `pk_[<stage>_]<mode>_<project>_<secret>`: the project is letters and digits, the secret letters,
 * digits and `-`. The project ID goes into the signature header, so nothing else may reach it.
 */
export function routePublishableKey(publishableKey: string): PublishableKeyRoute | undefined {
  const route = routes.find(({ prefix }) => publishableKey.startsWith(prefix));
  if (!route) return undefined;
  const parts = /^([A-Za-z0-9]+)_([A-Za-z0-9-]+)$/.exec(publishableKey.slice(route.prefix.length));
  if (!parts) return undefined;
  return {
    projectId: `prj_${parts[1]}`,
    apiUrl: route.apiUrl,
    stage: route.stage,
    mode: route.mode,
    trustedPcr0s: route.trustedPcr0s,
    endorsement: route.endorsement
  };
}

export type SecretKeyRoute = Omit<PublishableKeyRoute, 'projectId'>;

/**
 * Reads the environment a secret API key belongs to, or `undefined` for a malformed key. A key is
 * `sk_[<stage>_]<mode>_<id>`, with the same stages and modes as a publishable key. It names no
 * project: the project comes from the `POST /v0.13/auth/token` exchange.
 */
export function routeSecretKey(secretKey: string): SecretKeyRoute | undefined {
  const route = routes.find(({ prefix }) =>
    secretKey.startsWith(`sk_${prefix.slice('pk_'.length)}`)
  );
  if (!route) return undefined;
  const prefix = `sk_${route.prefix.slice('pk_'.length)}`;
  if (!/^[A-Za-z0-9]+$/.test(secretKey.slice(prefix.length))) return undefined;
  return {
    apiUrl: route.apiUrl,
    stage: route.stage,
    mode: route.mode,
    trustedPcr0s: route.trustedPcr0s,
    endorsement: route.endorsement
  };
}
