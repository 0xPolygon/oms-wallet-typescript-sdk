import type { IndexerClient } from './clients/indexerClient.js';
import type { CredentialSigner } from './credentialSigner.js';
import type { StorageManager } from './storageManager.js';
import type { SignMessageParams, WalletClient } from './wallet.js';

import { IndexerClientImpl } from './clients/indexerClient.js';
import { WalletClientImpl } from './clients/walletClient.js';
import { OMSWalletValidationError } from './errors.js';
import { environmentFromPublishableKey } from './omsEnvironment.js';
import { parsePublishableKey } from './publishableKey.js';
import { LocalStorageManager, createDefaultStorage } from './storageManager.js';
import { sessionStorageKeys } from './utils/constants.js';

/**
 * What must accept the measurement (PCR0) of the enclave that answers sign-in and wallet import:
 *
 * - `pinned`: it is one of the measurements this SDK version ships.
 * - `council`: the response carries signatures over that measurement by enough of the trusted third
 *   parties whose keys this SDK version ships: two in Production, one in Staging. Development has
 *   none, so this policy rejects there.
 * - `both`: each of the above.
 */
export type OMSWalletAttestationPolicy = 'pinned' | 'council' | 'both';

export interface OMSWalletParams {
  publishableKey: string;
  storage?: StorageManager;
  redirectAuthStorage?: StorageManager;
  credentialSigner?: CredentialSigner;
  /**
   * The guest key's signer, kept apart from `credentialSigner`'s key: sign-in and sign-out leave
   * it alone. Needed for `signInAsGuest` with a custom `credentialSigner`.
   */
  guestCredentialSigner?: CredentialSigner;
  /**
   * Defaults to `pinned`. `council` and `both` never fall back to `pinned`, and the constructor
   * rejects them in an environment whose shipped trusted third parties are fewer than its threshold,
   * which today is every environment.
   */
  attestationPolicy?: OMSWalletAttestationPolicy;
}

const attestationPolicies: ReadonlyArray<unknown> = ['pinned', 'council', 'both'];

/** What `OMSWallet.extend` gives an extension besides the wallet itself. */
export interface OMSWalletExtensionContext {
  /**
   * Signs a message that starts with `OMS Wallet reserved message:` with the active Ethereum
   * wallet. `WalletClient.signMessage` refuses such messages, so code that can only ask the wallet
   * to sign, such as a dApp sending `personal_sign` through the wagmi connector, cannot obtain this
   * signature. Any code that can call `OMSWallet.extend` can; this is not a boundary against code
   * running in the app itself.
   */
  signReservedMessage(params: SignMessageParams): Promise<string>;
}

/** Adds members to an `OMSWallet`. Returned by extension packages; passed to `OMSWallet.extend`. */
export type OMSWalletExtension<E extends object> = (
  oms: OMSWallet,
  context: OMSWalletExtensionContext
) => E;

/** Members an extension cannot add or replace. */
export type OMSWalletReservedMember = 'wallet' | 'indexer' | 'extend';

const reservedMembers: ReadonlySet<string> = new Set<OMSWalletReservedMember>([
  'wallet',
  'indexer',
  'extend'
]);

/** Instances returned by `extend`, to tell members an extension added from the SDK's own. */
const extendedInstances = new WeakSet<object>();

/** Turns a repeated member name into a type error that names it. */
type OMSWalletTakenMembers<K extends PropertyKey> = {
  [P in K]?: `"${P & string}" is already on this OMSWallet`;
};

/**
 * The members a list of extensions adds: the intersection of the objects they return. A union
 * returned by one extension stays a union.
 */
export type OMSWalletExtensionMembers<E extends readonly object[]> = {
  [K in keyof E]: (members: E[K]) => void;
}[number] extends (members: infer All) => void
  ? All
  : never;

export class OMSWallet {
  public readonly wallet: WalletClient;
  public readonly indexer: IndexerClient;

  /**
   * Instances that already share their stored session, the same project and environment with the
   * same storage, signer and redirect storage, share one wallet client, so they cannot drift apart.
   * That covers the browser defaults (localStorage and the IndexedDB signing key) and the same
   * custom objects. Instances whose session lives only in memory, such as the defaults in Node, stay
   * separate sessions. The most recently constructed instance's publishable key is used by every
   * instance of the same project that shares its session. Next, sign in with `wallet`, for example
   * `wallet.startEmailAuth` or `wallet.signInAsGuest`. Fails with `OMS_VALIDATION_ERROR`.
   */
  constructor(params: OMSWalletParams) {
    const parsedKey = parsePublishableKey(params.publishableKey);
    const attestationPolicy = params.attestationPolicy ?? 'pinned';
    if (!attestationPolicies.includes(attestationPolicy)) {
      throw new OMSWalletValidationError({
        message: 'attestationPolicy must be "pinned", "council" or "both".'
      });
    }
    if (
      attestationPolicy !== 'pinned' &&
      (!parsedKey.endorsement ||
        parsedKey.endorsement.ttps.length < parsedKey.endorsement.threshold)
    ) {
      throw new OMSWalletValidationError({
        message: `attestationPolicy "${attestationPolicy}" needs trusted third parties this SDK version does not ship for this environment.`
      });
    }
    const environment = environmentFromPublishableKey(params.publishableKey);
    const registry = sharedClientRegistry();
    const scope = sessionStorageKeys(parsedKey.projectId, environment.walletApiUrl).scope;
    const storageIdentity =
      params.storage ?? (LocalStorageManager.isAvailable() ? registry.defaults : undefined);
    // The default signer keeps its key in IndexedDB; without it, each one holds its own key.
    const signerIdentity =
      params.credentialSigner ?? (typeof indexedDB !== 'undefined' ? registry.defaults : undefined);
    const redirectAuthStorageIdentity = params.redirectAuthStorage ?? registry.defaults;

    const shared = storageIdentity && registry.byScope.get(scope)?.get(storageIdentity);
    if (shared) {
      if (
        shared.signer === undefined ||
        shared.signer !== signerIdentity ||
        shared.guestSigner !== params.guestCredentialSigner ||
        shared.redirectAuthStorage !== redirectAuthStorageIdentity ||
        (shared.attestationPolicy ?? 'pinned') !== attestationPolicy
      ) {
        throw new OMSWalletValidationError({
          message:
            'This storage already holds the wallet session of another OMSWallet for this project, ' +
            'with a different credentialSigner, guestCredentialSigner, redirectAuthStorage or ' +
            'attestationPolicy. Pass the ' +
            'same ones to use that wallet, or a separate storage for a separate session.'
        });
      }
      // The session belongs to the project and environment, not to a key, so a rotated key keeps it.
      shared.wallet.usePublishableKey(params.publishableKey);
      shared.indexer.usePublishableKey(params.publishableKey);
      this.wallet = shared.wallet;
      this.indexer = shared.indexer;
      return;
    }

    const wallet = new WalletClientImpl({
      publishableKey: params.publishableKey,
      projectId: parsedKey.projectId,
      environment,
      storage: params.storage ?? createDefaultStorage(),
      redirectAuthStorage: params.redirectAuthStorage,
      credentialSigner: params.credentialSigner,
      guestCredentialSigner: params.guestCredentialSigner,
      trustedPcr0s: parsedKey.trustedPcr0s,
      endorsement: {
        policy: attestationPolicy,
        config: parsedKey.endorsement
      }
    });
    const indexer = new IndexerClientImpl({
      publishableKey: params.publishableKey,
      environment
    });
    if (storageIdentity) {
      let byStorage = registry.byScope.get(scope);
      if (!byStorage) {
        byStorage = new WeakMap();
        registry.byScope.set(scope, byStorage);
      }
      byStorage.set(storageIdentity, {
        wallet,
        indexer,
        signer: signerIdentity,
        guestSigner: params.guestCredentialSigner,
        redirectAuthStorage: redirectAuthStorageIdentity,
        attestationPolicy
      });
    }
    this.wallet = wallet;
    this.indexer = indexer;
  }

  /**
   * Returns a new `OMSWallet` with the members the extensions add, for example
   * `new OMSWallet({ publishableKey }).extend(privacy())`. This instance is not changed, and the
   * result is still an `OMSWallet` with the same `wallet` and `indexer`. Extensions are added in
   * order, and each one gets the wallet with the earlier ones added; `extend(a, b)` is the same as
   * `extend(a).extend(b)`. An extension cannot add `wallet`, `indexer` or `extend`, or a member the
   * wallet already has, such as one an earlier extension added; adding the same extension twice is
   * an error. TypeScript reports a member the wallet already has; a member repeated within one call,
   * or a name every object has such as `toString`, is reported when `extend` runs. An extension
   * returns a plain object: a class instance is refused, since only own properties are added. The
   * added members are read-only; getters stay live.
   */
  extend<const E extends readonly [object, ...object[]]>(
    ...extensions: {
      [K in keyof E]: OMSWalletExtension<
        E[K] & OMSWalletTakenMembers<OMSWalletReservedMember | keyof this>
      >;
    }
  ): this & Readonly<OMSWalletExtensionMembers<E>> {
    // Typed as non-empty; JavaScript callers can still pass none.
    if ((extensions as readonly unknown[]).length === 0) {
      throw new OMSWalletValidationError({ message: 'Pass at least one OMSWallet extension' });
    }
    const extended = (extensions as readonly OMSWalletExtension<object>[]).reduce<OMSWallet>(
      applyExtension,
      this
    );
    return extended as this & Readonly<OMSWalletExtensionMembers<E>>;
  }
}

/** The clients of one shared wallet, and the signer, redirect storage and policy they were built with. */
interface SharedClients {
  wallet: WalletClientImpl;
  indexer: IndexerClientImpl;
  /** Undefined for a default signer that holds its key only in memory: no other instance has it. */
  signer: object | undefined;
  /** Absent on clients an earlier copy of this SDK registered, which had no guest key. */
  guestSigner?: object;
  redirectAuthStorage: object;
  /** Absent on clients an earlier copy of this SDK registered, which only knew `pinned`. */
  attestationPolicy?: OMSWalletAttestationPolicy;
}

/**
 * Shared clients by session scope and then by storage. Weakly keyed by storage, so the custom storage
 * of a per-user server instance, and its client, are not kept alive by the registry.
 */
interface SharedClientRegistry {
  /** Stands for each default (storage, signer, redirect storage) in the keys and comparisons. */
  defaults: object;
  byScope: Map<string, WeakMap<object, SharedClients>>;
}

/** On `globalThis`, so the copies of this SDK version on one page share it. */
const sharedClientRegistryKey = Symbol.for('@polygonlabs/oms-wallet/shared-clients/v1');

function sharedClientRegistry(): SharedClientRegistry {
  const holder = globalThis as { [sharedClientRegistryKey]?: SharedClientRegistry };
  holder[sharedClientRegistryKey] ??= { defaults: {}, byScope: new Map() };
  return holder[sharedClientRegistryKey];
}

function addedByExtension(instance: object, key: PropertyKey): boolean {
  for (
    let owner: object | null = instance;
    owner;
    owner = Object.getPrototypeOf(owner) as object | null
  ) {
    if (Object.prototype.hasOwnProperty.call(owner, key)) return extendedInstances.has(owner);
  }
  return false;
}

function applyExtension(oms: OMSWallet, extension: OMSWalletExtension<object>): OMSWallet {
  // Read through `wallet`, not a private field: an extended instance inherits it from this one.
  // Shared clients can come from another copy of this SDK on the page, so this is not `instanceof`.
  const walletClient = oms.wallet as Partial<Pick<WalletClientImpl, 'signReservedMessage'>>;
  if (typeof walletClient.signReservedMessage !== 'function') {
    throw new OMSWalletValidationError({ message: 'This OMSWallet cannot be extended' });
  }
  const signReserved = walletClient.signReservedMessage.bind(walletClient);
  const context: OMSWalletExtensionContext = {
    signReservedMessage: (params) => signReserved(params)
  };
  const added: unknown = extension(oms, context);
  if (typeof added !== 'object' || added === null) {
    throw new OMSWalletValidationError({
      message: 'An OMSWallet extension must return an object'
    });
  }
  // Only own properties are added, so a class instance would lose the methods on its prototype.
  const prototype = Object.getPrototypeOf(added) as object | null;
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
    throw new OMSWalletValidationError({
      message: 'An OMSWallet extension must return a plain object, not a class instance'
    });
  }
  // One snapshot of the members, checked and then added, so an object cannot change in between.
  const descriptors = Object.getOwnPropertyDescriptors(added) as Record<
    PropertyKey,
    PropertyDescriptor
  >;
  const keys = Reflect.ownKeys(descriptors);
  for (const key of keys) {
    if (typeof key === 'string' && reservedMembers.has(key)) {
      throw new OMSWalletValidationError({
        message: `An OMSWallet extension cannot add "${key}"`
      });
    }
    if (key in oms) {
      throw new OMSWalletValidationError({
        message: addedByExtension(oms, key)
          ? `"${String(key)}" is already added to this OMSWallet by an extension. Add each extension once.`
          : `An OMSWallet extension cannot replace "${String(key)}"`
      });
    }
  }
  // The extended object inherits from this one, so `instanceof OMSWallet`, `wallet` and `indexer`
  // stay; the extension's members are its own, read-only properties. Getters stay getters; setters
  // are not added, since members are read-only.
  const extended = Object.create(oms) as OMSWallet;
  extendedInstances.add(extended);
  for (const key of keys) {
    const descriptor = descriptors[key]!;
    Object.defineProperty(
      extended,
      key,
      'value' in descriptor
        ? { value: descriptor.value, enumerable: true, writable: false, configurable: false }
        : { get: descriptor.get, enumerable: true, configurable: false }
    );
  }
  return extended;
}
