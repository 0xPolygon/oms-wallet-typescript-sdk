import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { Payload, Signature as SequenceSignature } from '@0xsequence/wallet-primitives';
import {
  bytesToHex,
  decodeAbiParameters,
  encodeAbiParameters,
  hexToBytes,
  recoverAddress,
  recoverMessageAddress,
  toPrefixedMessage,
  type Address,
  type Hex
} from 'viem';

import { KeySignatureError, innerKeySignature } from '../src/keySignature.js';
import { KEY_MESSAGE } from '../src/session.js';

// Real signatures over the key message from WaaS's local stack (throwaway wallets), exported by a
// WaaS integration test: an undeployed (ERC-6492) and deployed smart-contract wallet, then after a
// smart-session grant and revocation (chained signatures), and the same steps for an EOA wallet.
const fixture = JSON.parse(
  readFileSync(new URL('./vectors/waas-key-signatures.json', import.meta.url), 'utf8')
) as {
  message: string;
  vectors: Array<{
    mode: 'SCW' | 'EOA';
    label: string;
    wallet: Address;
    chainId: number;
    signature: Hex;
    inner: Hex;
    signer: Address;
  }>;
};

/** What a smart-contract wallet's key signs for `message`: the Sequence payload hash. */
const walletHash = (wallet: Address, chainId: number, message: string) =>
  Payload.hash(wallet, chainId, Payload.fromMessage(toPrefixedMessage(message)));

describe('innerKeySignature', () => {
  it('uses the current key message', () => {
    expect(fixture.message).toBe(KEY_MESSAGE);
  });

  it.each(fixture.vectors.map((vector) => [`${vector.mode} ${vector.label}`, vector] as const))(
    'extracts the wallet key signature: %s',
    async (_label, vector) => {
      const signature = await innerKeySignature({
        signature: vector.signature,
        wallet: vector.wallet,
        message: fixture.message
      });
      expect(signature).toBe(vector.inner);
      const signer =
        vector.mode === 'EOA'
          ? await recoverMessageAddress({ message: fixture.message, signature })
          : await recoverAddress({
              hash: walletHash(vector.wallet, vector.chainId, fixture.message),
              signature
            });
      expect(signer).toBe(vector.signer);
    }
  );

  it('gives the same key signature through deployment and configuration changes', async () => {
    for (const mode of ['SCW', 'EOA'] as const) {
      const vectors = fixture.vectors.filter((vector) => vector.mode === mode);
      const fullSignatures = new Set(vectors.map((vector) => vector.signature));
      const inner = new Set(
        await Promise.all(
          vectors.map((vector) =>
            innerKeySignature({
              signature: vector.signature,
              wallet: vector.wallet,
              message: fixture.message
            })
          )
        )
      );
      if (mode === 'SCW') expect(fullSignatures.size).toBeGreaterThan(1);
      expect(inner.size).toBe(1);
    }
  });

  it('rejects an EOA signature from another address', async () => {
    const eoa = fixture.vectors.find((vector) => vector.mode === 'EOA')!;
    await expect(
      innerKeySignature({
        signature: eoa.signature,
        wallet: '0x1111111111111111111111111111111111111111',
        message: fixture.message
      })
    ).rejects.toThrow(KeySignatureError);
  });

  it('rejects a non-canonical (high-s) signature', async () => {
    const eoa = fixture.vectors.find((vector) => vector.mode === 'EOA')!;
    const bytes = hexToBytes(eoa.signature);
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const s = BigInt(bytesToHex(bytes.slice(32, 64)));
    bytes.set(hexToBytes(`0x${(n - s).toString(16).padStart(64, '0')}`), 32);
    bytes[64] = bytes[64] === 27 ? 28 : 27;
    await expect(
      innerKeySignature({
        signature: bytesToHex(bytes),
        wallet: eoa.wallet,
        message: fixture.message
      })
    ).rejects.toThrow('Non-canonical');
  });

  it('rejects a chained signature with a truncated or extra link', async () => {
    const chained = fixture.vectors.find((vector) => vector.signature.startsWith('0x01'))!;
    const bytes = hexToBytes(chained.signature);
    const first = 4 + ((bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!);
    expect(first).toBeLessThan(bytes.length);
    for (const signature of [
      bytesToHex(bytes.slice(0, first + 2)),
      bytesToHex(bytes.slice(0, bytes.length - 1)),
      bytesToHex(new Uint8Array([...bytes, 0x00]))
    ]) {
      await expect(
        innerKeySignature({
          signature,
          wallet: chained.wallet,
          message: fixture.message
        })
      ).rejects.toThrow('Malformed chained signature.');
    }
  });

  it('rejects malformed signatures', async () => {
    const scw = fixture.vectors.find(
      (vector) => vector.mode === 'SCW' && vector.label === 'deployed'
    )!;
    for (const signature of ['0x', '0x01', `${scw.signature.slice(0, -10)}` as Hex]) {
      await expect(
        innerKeySignature({
          signature: signature as Hex,
          wallet: scw.wallet,
          message: fixture.message
        })
      ).rejects.toThrow(KeySignatureError);
    }
  });

  describe('guarded wallet', () => {
    // Signed on WaaS dev with the guard configured: threshold 2 over the wallet key leaf and a
    // nested guard leaf.
    const guarded = JSON.parse(
      readFileSync(new URL('./vectors/waas-guarded-key-signatures.json', import.meta.url), 'utf8')
    ) as { chainId: number; wallet: Address; signatures: Hex[] };
    const extract = (signature: Hex) =>
      innerKeySignature({
        signature,
        wallet: guarded.wallet,
        message: KEY_MESSAGE
      });
    const unwrap = (signature: Hex) => {
      const bytes = hexToBytes(signature);
      const [factory, deployData, inner] = decodeAbiParameters(
        [{ type: 'address' }, { type: 'bytes' }, { type: 'bytes' }],
        bytesToHex(bytes.slice(0, bytes.length - 32))
      );
      return { factory, deployData, inner };
    };

    it('takes the wallet key signature, not the guard co-signature', async () => {
      const [first, second] = guarded.signatures as [Hex, Hex];
      expect(first).not.toBe(second);
      const a = await extract(first);
      const b = await extract(second);
      expect(a).toBe(b);

      const decoded = SequenceSignature.decodeSignature(hexToBytes(unwrap(first).inner));
      const [keyLeaf, guardLeaf] = decoded.configuration.topology as unknown as [
        { signature: { r: bigint; s: bigint; yParity: number } },
        { tree: [{ signature: { r: bigint; s: bigint; yParity: number } }] }
      ];
      const hash = walletHash(guarded.wallet, guarded.chainId, KEY_MESSAGE);
      const signer = (leaf: { r: bigint; s: bigint; yParity: number }) =>
        recoverAddress({
          hash,
          signature: {
            r: `0x${leaf.r.toString(16).padStart(64, '0')}`,
            s: `0x${leaf.s.toString(16).padStart(64, '0')}`,
            yParity: leaf.yParity
          }
        });
      const extracted = await recoverAddress({ hash, signature: a });
      expect(extracted).toBe(await signer(keyLeaf.signature));
      expect(extracted).not.toBe(await signer(guardLeaf.tree[0].signature));
    });

    it('rejects a signature the guard leaf can meet the threshold without the wallet key', async () => {
      const { factory, deployData, inner } = unwrap(guarded.signatures[0]!);
      const decoded = SequenceSignature.decodeSignature(hexToBytes(inner));
      const reencoded = bytesToHex(
        SequenceSignature.encodeSignature({
          ...decoded,
          configuration: { ...decoded.configuration, threshold: 1n }
        })
      );
      const wrapped = `${encodeAbiParameters(
        [{ type: 'address' }, { type: 'bytes' }, { type: 'bytes' }],
        [factory, deployData, reencoded]
      )}${'6492'.repeat(16)}` as Hex;

      await expect(extract(wrapped)).rejects.toThrow('without the wallet key');
    });
  });
});
