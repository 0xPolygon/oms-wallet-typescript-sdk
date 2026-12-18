import type * as Attestation from '../../src/attestation';

/**
 * `vi.mock('../src/attestation', ...)` factory for tests whose fake WaaS sends no attestation
 * documents: sign-in requests skip verification, every other attested request keeps it. `signInAttestation.test.ts` covers sign-in verification itself.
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
        signInMethods.has(String(input).split('/').pop() ?? '')
          ? fetch(input, init)
          : attested(input, init);
    }
  };
}

const signInMethods = new Set(['CommitVerifier', 'CompleteAuth']);
