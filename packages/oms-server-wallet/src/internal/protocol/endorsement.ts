// DO NOT EDIT. Copied from packages/oms-wallet-protocol/src/endorsement.ts by
// `pnpm --filter oms-wallet-protocol sync`; edit the source there and run it again.

import { base64DecodeBytes, utf8 } from './encoding.js';

/**
 * Response header carrying trusted third parties' signatures over an enclave release. The host
 * proxy adds it, not the enclave, so it is untrusted: everything in it is checked against the
 * configured keys.
 */
export const ATTESTATION_ENDORSEMENT_HEADER = 'X-Attestation-Endorsement';

/**
 * What must accept an attested PCR0: `pinned`, the hardcoded PCR0 list; `council`, an endorsement
 * signed by enough trusted third parties; `both`, each of them.
 */
export type AttestationPolicy = 'pinned' | 'council' | 'both';

/**
 * One trusted third party: its P-384 public keys as lowercase hex of the uncompressed point. It has
 * more than one key only while it rotates.
 */
export type EndorsementTtp = ReadonlyArray<string>;

/**
 * How one environment's endorsements are checked. Each is a constant of the SDK: nothing in it may
 * come from the header, the server or a caller's option.
 */
export interface EndorsementConfig {
  readonly ttps: ReadonlyArray<EndorsementTtp>;
  /** Distinct trusted third parties that must each have signed the release. Never derived from `ttps`. */
  readonly threshold: number;
  /**
   * What follows `vMAJOR.MINOR.PATCH` in this environment's release names, `''` for none. It is in
   * the signed message, so an endorsement for one environment is not one for another.
   */
  readonly releaseSuffix: string;
}

const maxSignatures = 8;
const releasePattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// A byte sequence holding exactly 96 bytes in standard base64, which has no padding at that length.
const signaturePattern = /^:[A-Za-z0-9+/]{128}:$/;

/**
 * Verifies that at least `config.threshold` of `config.ttps` signed the release named by an
 * `X-Attestation-Endorsement` value for `pcr0`, the lowercase hex PCR0 of an attestation document
 * that has already been verified. Throws an `Error` naming the failed check; no config, a threshold
 * that is not an integer from 1 to the number of trusted third parties, or a missing or malformed
 * header is a failure.
 */
export async function verifyAttestationEndorsement(params: {
  header: string | null | undefined;
  pcr0: string;
  config: EndorsementConfig | undefined;
}): Promise<void> {
  if (!params.config) {
    throw new Error('WaaS attestation endorsement is not configured for this environment');
  }
  const { ttps, threshold, releaseSuffix } = params.config;
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new Error('WaaS attestation endorsement has an invalid threshold configured');
  }
  if (ttps.length < threshold) {
    throw new Error('WaaS attestation endorsement has too few trusted third parties configured');
  }
  const keys = ttps.flat();
  // A key listed twice would let one signer count as two trusted third parties. The length admits
  // only a P-384 point: a key on another curve is refused, not skipped.
  if (new Set(keys).size !== keys.length || keys.some((key) => !/^04[0-9a-f]{192}$/.test(key))) {
    throw new Error('WaaS attestation endorsement has invalid trusted third party keys configured');
  }
  if (!params.header) {
    throw new Error('WaaS response is missing its attestation endorsement');
  }
  const { release, signatures } = parseEndorsement(params.header);
  // The version, then exactly the suffix: no pattern is built from the suffix.
  if (
    !release.endsWith(releaseSuffix) ||
    !releasePattern.test(release.slice(0, release.length - releaseSuffix.length))
  ) {
    throw new Error('WaaS attestation endorsement does not name a release version');
  }
  if (!/^[0-9a-f]{96}$/.test(params.pcr0)) {
    throw new Error('WaaS attestation PCR0 is not a 48-byte measurement');
  }

  // The PCR0 is the attested one: the header only names the release and carries signatures.
  const message = utf8(`waas-endorsement/1;release="${release}";pcr0="${params.pcr0}"`);
  const ttpKeys = await Promise.all(ttps.map((ttp) => Promise.all(ttp.map(importPublicKey))));
  // Counts trusted third parties, not signatures or keys: `(r, n - s)` verifies wherever `(r, s)`
  // does, and a rotating one has two valid keys.
  const matched = new Set<number>();
  for (const signature of signatures) {
    for (let ttp = 0; ttp < ttpKeys.length; ttp += 1) {
      if (matched.has(ttp)) continue;
      if (await verifiesWithAny(ttpKeys[ttp], signature, message)) {
        matched.add(ttp);
        break;
      }
    }
  }
  if (matched.size < threshold) {
    throw new Error('WaaS attestation endorsement is not signed by enough trusted third parties');
  }
}

/**
 * Reads `release="<text>", signatures=(:<base64>: :<base64>:)`: an RFC 9651 dictionary with exactly
 * the members `release`, a string, and `signatures`, an inner list of 96-byte byte sequences.
 * Parameters, other members, a repeated member and any other type are refused.
 */
function parseEndorsement(header: string): {
  release: string;
  signatures: Uint8Array<ArrayBuffer>[];
} {
  const members = new Map<string, string>();
  for (const member of header.split(/[ \t]*,[ \t]*/)) {
    const parts = /^([a-z]+)=(.+)$/.exec(member);
    if (!parts || members.has(parts[1])) throw malformedEndorsement();
    members.set(parts[1], parts[2]);
  }
  const release = /^"([^"\\]*)"$/.exec(members.get('release') ?? '');
  const list = /^\( *(.*?) *\)$/.exec(members.get('signatures') ?? '');
  if (members.size !== 2 || !release || !list) throw malformedEndorsement();

  const signatures = list[1] === '' ? [] : list[1].split(/ +/);
  if (
    signatures.length > maxSignatures ||
    signatures.some((signature) => !signaturePattern.test(signature))
  ) {
    throw malformedEndorsement();
  }
  return {
    release: release[1],
    signatures: signatures.map((signature) => base64DecodeBytes(signature.slice(1, -1)))
  };
}

function malformedEndorsement(): Error {
  return new Error('WaaS attestation endorsement is malformed');
}

function importPublicKey(hex: string): Promise<CryptoKey> {
  const point = Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  return crypto.subtle.importKey('raw', point, { name: 'ECDSA', namedCurve: 'P-384' }, false, [
    'verify'
  ]);
}

/** `signature` is the raw 96-byte `r || s`, the form WebCrypto verifies. */
async function verifiesWithAny(
  keys: ReadonlyArray<CryptoKey>,
  signature: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  for (const key of keys) {
    if (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, key, signature, message)) {
      return true;
    }
  }
  return false;
}
