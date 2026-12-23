import type * as Attestation from '../../src/attestedFetch';

/**
 * `vi.mock('../src/attestedFetch', ...)` factory for tests whose fake WaaS sends no attestation
 * documents: sign-in and wallet requests skip verification, every other attested request keeps it.
 * `signInAttestation.test.ts` covers their verification itself.
 */
export async function withoutSignInAttestation(
  importOriginal: <T>() => Promise<T>
): Promise<typeof Attestation> {
  const actual = await importOriginal<typeof Attestation>();
  return {
    ...actual,
    createAttestedFetch: (fetch, trustedPcr0s, options) => {
      const attested = actual.createAttestedFetch(fetch, trustedPcr0s, options);
      return (input, init) =>
        unverified.has(String(input).split('/').pop() ?? '')
          ? fetch(input, init)
          : attested(input, init);
    }
  };
}

const unverified = new Set([
  'CommitVerifier',
  'CompleteAuth',
  'ListWallets',
  'UseWallet',
  'CreateWallet',
  'ClaimWallet'
]);
