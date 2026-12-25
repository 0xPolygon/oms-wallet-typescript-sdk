import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import {
  MockSigner,
  jsonResponse,
  listenToSessionChanges,
  restoreClient,
  seedSession,
  sessionChangeReasons,
  testEnvironment,
  testStorageKeys,
  waasErrorResponse
} from './fixtures/helpers';
import { testWalletAccount } from './fixtures/walletAccount';

const mainKey = '0x04' + '11'.repeat(64);
const guestKey = '0x04' + '55'.repeat(64);
const otherKey = '0x04' + '99'.repeat(64);

type Kind = 'account' | 'guest' | 'upgraded guest';
type Reason =
  | 'sign-out'
  | 'a new sign-in'
  | 'expiry'
  | 'revocation'
  | 'a lost key'
  | 'a sign-out elsewhere'
  | 'a sign-in elsewhere';

interface Outcome {
  record: 'deleted' | 'kept';
  redirect: 'deleted' | 'kept';
  cleared: Array<'main' | 'guest'>;
  events: string[];
}

const signedOut = (cleared: Outcome['cleared']): Outcome => ({
  record: 'deleted',
  redirect: 'deleted',
  cleared,
  events: ['signedOut']
});
const expired = (cleared: Outcome['cleared']): Outcome => ({
  record: 'kept',
  redirect: 'kept',
  cleared,
  events: ['expired']
});
const keyLost = (cleared: Outcome['cleared']): Outcome => ({
  record: 'deleted',
  redirect: 'kept',
  cleared,
  events: ['signedOut']
});
const followed = (events: string[], record: Outcome['record']): Outcome => ({
  record,
  redirect: 'kept',
  cleared: [],
  events
});

const outcomes: Record<Reason, Record<Kind, Outcome>> = {
  'sign-out': {
    account: signedOut(['main']),
    guest: signedOut(['main']),
    'upgraded guest': signedOut(['guest', 'main'])
  },
  'a new sign-in': {
    account: signedOut(['main']),
    guest: signedOut(['main']),
    'upgraded guest': signedOut(['guest', 'main'])
  },
  expiry: {
    account: expired(['main']),
    guest: expired([]),
    'upgraded guest': expired(['guest'])
  },
  revocation: {
    account: expired(['main']),
    guest: expired([]),
    'upgraded guest': expired(['guest'])
  },
  'a lost key': {
    account: keyLost(['main']),
    guest: keyLost([]),
    'upgraded guest': keyLost(['guest'])
  },
  'a sign-out elsewhere': {
    account: followed(['signedOut'], 'deleted'),
    guest: followed(['signedOut'], 'deleted'),
    'upgraded guest': followed(['signedOut'], 'deleted')
  },
  'a sign-in elsewhere': {
    account: followed(['signedIn'], 'kept'),
    guest: followed(['signedIn'], 'kept'),
    'upgraded guest': followed(['signedIn'], 'kept')
  }
};

async function signedIn(kind: Kind) {
  const storage = new MemoryStorageManager();
  const redirectStorage = new MemoryStorageManager();
  const main = Object.assign(new MockSigner(mainKey), { clear: vi.fn(async () => {}) });
  const guest = Object.assign(new MockSigner(guestKey), { clear: vi.fn(async () => {}) });
  const signer = kind === 'account' ? main : guest;
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const sessionKey = seedSession(storage, {
    expiresAt,
    signerCredentialId: kind === 'account' ? mainKey : guestKey,
    ...(kind === 'account' ? {} : { signerSlot: 'guest' as const }),
    ...(kind === 'guest' ? { auth: { type: 'guest' } } : {})
  });

  const storageListeners: Array<(event: { key: string }) => void> = [];
  vi.stubGlobal('addEventListener', (type: string, listener: (event: { key: string }) => void) => {
    if (type === 'storage') storageListeners.push(listener);
  });
  const answers = new Map<string, () => Response>([
    // A guest's silent sign-in fails, so that its session ends like any other.
    ['CommitVerifier', () => waasErrorResponse('InvalidRequest')]
  ]);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const method = input.toString().split('/').pop()!;
    const answer = answers.get(method);
    if (!answer) throw new Error(`Unexpected request: ${method}`);
    return answer();
  });

  const wallet = await restoreClient(
    storage,
    () =>
      new WalletClientImpl({
        publishableKey: 'publishable-key',
        projectId: 'project-id',
        environment: testEnvironment(),
        storage,
        redirectAuthStorage: redirectStorage,
        credentialSigner: main,
        guestCredentialSigner: guest,
        trustedPcr0s: null
      })
  );
  redirectStorage.set(testStorageKeys.redirectAuth, 'pending redirect');
  const listener = listenToSessionChanges(wallet);

  const end: Record<Reason, () => Promise<unknown>> = {
    'sign-out': () => wallet.signOut(),
    'a new sign-in': () => wallet.startEmailAuth({ email: 'next@example.com' }).catch(() => {}),
    expiry: () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1);
      answers.set('GetCredential', () => waasErrorResponse('KeyExpired'));
      return wallet.listWallets().catch(() => {});
    },
    revocation: () => {
      answers.set('ListWallets', () => waasErrorResponse('KeyExpired'));
      return wallet.listWallets().catch(() => {});
    },
    'a lost key': () => {
      signer.setCredential(otherKey);
      return wallet.listWallets().catch(() => {});
    },
    'a sign-out elsewhere': async () => {
      storage.delete(sessionKey);
      storageListeners.forEach((notify) => notify({ key: sessionKey }));
    },
    'a sign-in elsewhere': async () => {
      main.setCredential(otherKey);
      seedSession(storage, {
        wallet: testWalletAccount('other-wallet', '0x2222222222222222222222222222222222222222'),
        signerCredentialId: otherKey
      });
      storageListeners.forEach((notify) => notify({ key: sessionKey }));
    }
  };

  return { storage, redirectStorage, sessionKey, main, guest, listener, end };
}

describe('ending a session', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const cases = (Object.keys(outcomes) as Reason[]).flatMap((reason) =>
    (Object.keys(outcomes[reason]) as Kind[]).map(
      (kind) => [reason, kind, outcomes[reason][kind]] as const
    )
  );

  it.each(cases)('by %s of the %s session', async (reason, kind, outcome) => {
    const session = await signedIn(kind);

    await session.end[reason]();

    await vi.waitFor(() => expect(sessionChangeReasons(session.listener)).toEqual(outcome.events));
    expect(session.storage.get(session.sessionKey) === null ? 'deleted' : 'kept').toBe(
      outcome.record
    );
    expect(
      session.redirectStorage.get(testStorageKeys.redirectAuth) === null ? 'deleted' : 'kept'
    ).toBe(outcome.redirect);
    expect([
      ...(session.guest.clear.mock.calls.length > 0 ? ['guest'] : []),
      ...(session.main.clear.mock.calls.length > 0 ? ['main'] : [])
    ]).toEqual(outcome.cleared);
  });

  const strangerKey = '0x04' + '77'.repeat(64);

  it.each(['is of another sign-in whose key is not held', 'cannot be read'] as const)(
    'by a lost key, keeping a stored record that %s',
    async (record) => {
      const session = await signedIn('account');
      seedSession(session.storage, { signerCredentialId: otherKey });
      const stored = session.storage.get(session.sessionKey);
      session.main.setCredential(strangerKey);
      const read =
        record === 'cannot be read'
          ? vi.spyOn(session.storage, 'get').mockImplementation(() => {
              throw new Error('storage unavailable');
            })
          : undefined;

      await expect(session.end.revocation()).resolves.toBeUndefined();

      read?.mockRestore();
      await vi.waitFor(() => expect(sessionChangeReasons(session.listener)).toEqual(['signedOut']));
      expect(session.storage.get(session.sessionKey)).toBe(stored);
      expect(session.redirectStorage.get(testStorageKeys.redirectAuth)).not.toBeNull();
      expect(session.main.clear).not.toHaveBeenCalled();
    }
  );
});
