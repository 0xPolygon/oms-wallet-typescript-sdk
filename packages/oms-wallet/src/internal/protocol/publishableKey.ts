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

const stages: Readonly<
  Record<
    WaasStage,
    { domain: string; trustedPcr0s: ReadonlyArray<string>; endorsement?: EndorsementConfig }
  >
> = {
  local: { domain: 'local.polygon-dev.technology', trustedPcr0s: debugPcr0s },
  dev: { domain: 'dev.polygon-dev.technology', trustedPcr0s: debugPcr0s },
  stg: {
    domain: 'stg.polygon-dev.technology',
    trustedPcr0s: stagingPcr0s,
    endorsement: stagingEndorsement
  },
  production: {
    domain: 'polygon.technology',
    trustedPcr0s: productionPcr0s,
    endorsement: productionEndorsement
  }
};

export type SecretKeyRoute = Omit<PublishableKeyRoute, 'projectId'>;

/** `<pk|sk>_[<local|dev|stg>_]<sdbx|live>_<rest>`; a key that names no stage is for production. */
const keyShape = /^(pk|sk)_(?:(local|dev|stg)_)?(sdbx|live)_(.*)$/;

/** The environment of a key of `kind`, and what follows its prefix. */
function routeKey(
  key: string,
  kind: 'pk' | 'sk'
): { route: SecretKeyRoute; rest: string } | undefined {
  const match = keyShape.exec(key);
  if (!match || match[1] !== kind) return undefined;
  const stage = (match[2] ?? 'production') as WaasStage;
  const mode = match[3] as WaasMode;
  const { domain, trustedPcr0s, endorsement } = stages[stage];
  const apiUrl = `https://${mode === 'sdbx' ? 'sandbox-' : ''}api.${domain}`;
  return { route: { apiUrl, stage, mode, trustedPcr0s, endorsement }, rest: match[4]! };
}

/**
 * Reads the environment a publishable key belongs to, or `undefined` for a malformed key. A key is
 * `pk_[<stage>_]<mode>_<project>_<secret>`: the project is letters and digits, the secret letters,
 * digits and `-`. The project ID goes into the signature header, so nothing else may reach it.
 */
export function routePublishableKey(publishableKey: string): PublishableKeyRoute | undefined {
  const key = routeKey(publishableKey, 'pk');
  const parts = key && /^([A-Za-z0-9]+)_([A-Za-z0-9-]+)$/.exec(key.rest);
  if (!parts) return undefined;
  return { projectId: `prj_${parts[1]}`, ...key.route };
}

/**
 * Reads the environment a secret API key belongs to, or `undefined` for a malformed key. A key is
 * `sk_[<stage>_]<mode>_<id>`, with the same stages and modes as a publishable key. It names no
 * project: the project comes from the `POST /v0.13/auth/token` exchange.
 */
export function routeSecretKey(secretKey: string): SecretKeyRoute | undefined {
  const key = routeKey(secretKey, 'sk');
  return key && /^[A-Za-z0-9]+$/.test(key.rest) ? key.route : undefined;
}
