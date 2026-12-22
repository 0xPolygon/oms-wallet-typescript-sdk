import { z } from 'zod';

import type { ApiAccess } from '../apiAccess.js';
import type { CoordinatorGate } from '../internal/swapsBridge.js';
import type { NetworkFamily, RemoteWallet } from '../protocol.js';
import type { TransactionStatus } from '../settlement.js';
import type {
  OperationIndexBucket,
  State,
  StoredChainOperation,
  StoredEvmOperation,
  StoredOperationRecord
} from '../state.js';
import type { ExclusiveExecutor, StateStore } from '../storage.js';
import type { RpcTransport } from '../transport.js';
import type {
  OperationPage,
  ResolveReconciliationInput,
  IdentityWallet,
  SubmissionMode,
  TypedDataSigningRequest,
  WalletOperation,
  WalletSnapshot
} from '../types.js';

import { sha256 } from '../encoding.js';
import { UpstreamError, WalletError } from '../errors.js';
import { nextWalletNonce } from '../internal/protocol/requestSigning.js';
import { WaasErrorCode } from '../internal/protocol/waasErrors.js';
import { canonicalJson } from '../json.js';
import {
  authSchema,
  generateCredential,
  isWalletAddress,
  listSchema,
  NETWORK_FAMILIES,
  sameAddress,
  walletFamily,
  walletSchema
} from '../protocol.js';
import { isExecuteOutcomeUnknown, settleExecuteError } from '../settlement.js';
import {
  OPERATION_INDEX_BUCKETS,
  OPERATION_INDEX_CHUNK_SIZE,
  parseOpenOperationIndex,
  parseOperationIndexChunk,
  parseOperationIndexMeta,
  parseStoredOperation,
  readState,
  writeState
} from '../state.js';
import { parseWaas } from '../validation.js';
import {
  isInternalEvmOperation,
  okSchema,
  credentialRejectedCodes,
  isTransientFailure,
  OPEN_STATUSES,
  validateIdempotencyKey
} from './inputs.js';
import { paginate } from './projection.js';

export interface WalletEngineConfig {
  readonly namespace: string;
  readonly subject: string;
  readonly issuer: string;
  readonly audience: string;
  readonly getIdToken: () => Promise<{ readonly token: string; readonly expiresAt: number }>;
  readonly sessionLifetimeSeconds?: number;
  readonly store: StateStore;
  readonly executor: ExclusiveExecutor;
  readonly transport: RpcTransport;
  readonly clock?: () => number;
  /**
   * Whether a missing family wallet may be created with CreateWallet (default true). In-memory
   * handles set false: they keep no record of an uncertain create across restarts, so wallet
   * creation is explicit through `create()`.
   */
  readonly createWallets?: boolean;
  /**
   * Waits before each re-check of the identity's wallets after a `CreateWallet` call whose outcome
   * is unknown (default 1, 2 and 4 seconds). Tests shorten it.
   */
  readonly creationRecheckDelaysMs?: readonly number[];
  /**
   * Waits before each resend of an `Execute` whose outcome is unknown (default 1, 2 and 4
   * seconds). Tests shorten it.
   */
  readonly executeResendDelaysMs?: readonly number[];
  /** `signing.authorizeTypedData`, bound to its options object; absent when not configured. */
  readonly authorizeTypedData?: (request: TypedDataSigningRequest) => boolean | Promise<boolean>;
}

/**
 * Refusals WaaS returns before creating a wallet, proving nothing was created. Any other failure
 * (5xx, network, timeout, malformed response) leaves wallet creation uncertain, and so does
 * `PreconditionFailed`: WaaS stores the wallet before it grants the credential access, and that
 * grant can fail with it.
 */
const PRE_CREATE_REFUSALS: ReadonlySet<number> = new Set([
  WaasErrorCode.DataIntegrityError,
  WaasErrorCode.InvalidRequest,
  WaasErrorCode.InvalidSignature,
  WaasErrorCode.KeyNotFound,
  WaasErrorCode.KeyExpired,
  WaasErrorCode.UsageLimitExceeded,
  WaasErrorCode.Unauthorized,
  WaasErrorCode.UnsupportedNetwork,
  WaasErrorCode.UnsupportedTransactionMode
]);

/**
 * How long after an unanswered `CreateWallet` its outcome is settled. The SDK gives up on a request
 * after 20 seconds; past that, the load balancer in front of WaaS closes a request that is still
 * silent after its 60-second idle timeout, and the WaaS proxy cancels the enclave handler when its
 * connection closes. By two minutes the request has ended, so a wallet list without the wallet
 * proves nothing was created.
 */
const CREATE_SETTLED_MS = 120_000;

/**
 * Identity, credential and operation-store core shared by the EVM and Solana/Tron engines.
 * Every method assumes the caller already holds the identity executor, except the lifecycle
 * methods, which acquire it themselves.
 */
export class EngineCore {
  gate?: CoordinatorGate;

  readonly now: () => number;

  constructor(readonly config: WalletEngineConfig) {
    if (typeof config.subject !== 'string' || !config.subject || config.subject.length > 128)
      throw new WalletError(
        'INVALID_IDENTITY',
        'Wallet identifiers must contain 1–128 characters.'
      );
    this.now = config.clock ?? (() => Date.now());
  }

  inspect(): Promise<WalletSnapshot> {
    return this.config.executor.run(async () => this.snapshot(await this.load()));
  }

  /** Snapshot one family's initialized address under lock, then release before external I/O. */
  async snapshotAddress(family: NetworkFamily): Promise<string | undefined> {
    return this.config.executor.run(async () => (await this.load()).wallets[family]?.address);
  }

  async createOrRestore(
    families: readonly NetworkFamily[] = ['evm'],
    selection?: unknown
  ): Promise<WalletSnapshot> {
    const requested = validateFamilies(families);
    const pins = validateSelection(selection);
    return this.config.executor.run(async () => {
      const state = await this.load();
      await this.ensure(state, requested, { pins });
      return this.snapshot(state);
    });
  }

  /**
   * Every wallet WaaS holds for this identity, signing in if needed. Unlike restore, it never
   * fails when a family has more than one wallet or an uncertain create, so an operator can
   * inspect them and choose which one to use.
   */
  listWallets(): Promise<readonly IdentityWallet[]> {
    return this.config.executor.run(async () => {
      const state = await this.load();
      if (state.disabled) throw new WalletError('WALLET_DISABLED', 'This wallet is disabled.', 409);
      let all: RemoteWallet[];
      if (!this.credentialValid(state)) {
        all = await this.signInForListing(state);
      } else {
        try {
          all = await this.listAll(state, [], '');
        } catch (error) {
          if (!(error instanceof UpstreamError) || !credentialRejectedCodes.has(error.upstreamCode))
            throw error;
          state.credential = undefined;
          await this.save(state);
          all = await this.signInForListing(state);
        }
      }
      return all.flatMap((wallet) => {
        const family = walletFamily(wallet);
        return family ? [{ family, id: wallet.id, address: wallet.address }] : [];
      });
    });
  }

  rotateCredential(): Promise<WalletSnapshot> {
    return this.config.executor.run(async () => {
      const state = await this.load();
      if (state.disabled)
        throw new WalletError('WALLET_DISABLED', 'Enable the wallet before rotating.', 409);
      await this.revoke(state);
      await this.ensure(state, this.held(state));
      return this.snapshot(state);
    });
  }

  disable(): Promise<WalletSnapshot> {
    return this.config.executor.run(async () => {
      const state = await this.load();
      state.disabled = true;
      await this.save(state);
      await this.revoke(state);
      return this.snapshot(state);
    });
  }

  enable(): Promise<WalletSnapshot> {
    return this.config.executor.run(async () => {
      const state = await this.load();
      await this.revoke(state);
      state.disabled = false;
      await this.save(state);
      await this.ensure(state, this.held(state));
      return this.snapshot(state);
    });
  }

  /**
   * Mark a quoted operation whose quote has expired as `expired` (`provenUnsent`) without throwing,
   * so a refresh can report the expiry before anyone calls `execute`. Returns whether it expired.
   */
  async expireIfStale(op: StoredOperationRecord): Promise<boolean> {
    if (op.status !== 'quoted' || !op.quote || Date.parse(op.quote.expiresAt) > this.now())
      return false;
    op.status = 'expired';
    op.error = 'QUOTE_EXPIRED';
    op.preSubmitExpired = true;
    await this.writeOperation(op);
    return true;
  }

  /**
   * Cancel an operation that has not been submitted: `preparing` or `quoted` becomes terminal
   * `cancelled`, and `execute` refuses it from then on. Cancelling again is a no-op. Any other
   * status may already have been sent, so it is refused.
   */
  async cancelOperation(op: StoredOperationRecord): Promise<void> {
    if (op.status === 'cancelled') return;
    if (op.status !== 'preparing' && op.status !== 'quoted')
      throw new WalletError(
        'INVALID_STATE',
        `Only a preparing or quoted operation can be cancelled; this one is ${op.status}.`,
        409
      );
    op.status = 'cancelled';
    op.error = 'OPERATION_CANCELLED';
    await this.writeOperation(op);
  }

  /** The operation `execute` was asked for: refuses a missing, other-kind or cancelled one. */
  executable<T extends StoredOperationRecord>(op: T | null, kinds: readonly string[]): T {
    if (!op || !kinds.includes(op.kind))
      throw new WalletError('NOT_FOUND', 'Prepared transaction not found.', 404);
    if (op.status === 'cancelled')
      throw new WalletError('OPERATION_CANCELLED', 'This operation was cancelled.', 409);
    return op;
  }

  /**
   * The credential must outlive a quote for the same credential to execute it, so preparing
   * renews one with less than this left (16 minutes: quotes last up to about 15), or half the
   * configured session lifetime when that is shorter.
   */
  prepareLifetimeMs(): number {
    return Math.min(16 * 60_000, (this.lifetimeSeconds() * 1000) / 2);
  }

  /**
   * Whether the credential has more than `marginMs` left. By default the margin is a minute, or a
   * quarter of the session lifetime when that is shorter, so a short session is not renewed on
   * every call.
   */
  credentialValid(state: State, marginMs = Math.min(60_000, (this.lifetimeSeconds() * 1000) / 4)) {
    const expiresAt = state.credential?.expiresAt;
    return !!expiresAt && Date.parse(expiresAt) > this.now() + marginMs;
  }

  private lifetimeSeconds() {
    return this.config.sessionLifetimeSeconds ?? 21_600;
  }

  /**
   * Whether a quoted operation may be sent now. A disabled wallet refuses it with nothing written.
   * Only the unexpired credential that prepared it can execute it, so any other credential, or an
   * expired quote, ends it as proven unsent (`CREDENTIAL_CHANGED` or `QUOTE_EXPIRED`).
   */
  async assertSubmittable(state: State, op: StoredOperationRecord): Promise<void> {
    if (state.disabled) throw new WalletError('WALLET_DISABLED', 'This wallet is disabled.', 409);
    if (
      !op.credentialId ||
      state.credential?.credentialId !== op.credentialId ||
      !this.credentialValid(state, 0)
    ) {
      op.status = 'failed';
      op.error = 'CREDENTIAL_CHANGED';
      op.preClaimRefused = true;
      await this.writeOperation(op);
      throw new WalletError(
        'CREDENTIAL_CHANGED',
        'The credential that prepared this transaction has expired or been replaced, and only it can execute it; nothing was sent. Prepare it again.',
        409
      );
    }
    if (await this.expireIfStale(op))
      throw new WalletError(
        'QUOTE_EXPIRED',
        'The quote expired before submission; nothing was sent. Prepare a new operation.',
        409
      );
  }

  /**
   * Send a quoted operation with its preparing credential: check it, run `beforeSubmit` (the
   * caller's `onPrepared`), check again, journal `submitting`, then Execute and settle the answer.
   */
  async submit(
    state: State,
    op: StoredOperationRecord,
    params: Record<string, unknown>,
    schema: z.ZodType<TransactionStatus>,
    readStatus: () => Promise<TransactionStatus>,
    beforeSubmit?: () => unknown
  ): Promise<void> {
    // API access comes first, so a token outage leaves the operation unsent and a slow exchange
    // cannot outlast the quote and credential checks below.
    const access = await this.config.transport.authorize();
    this.assertProject(state, access);
    await this.assertSubmittable(state, op);
    if (beforeSubmit) {
      await beforeSubmit();
      await this.assertSubmittable(state, op);
    }
    op.status = 'submitting';
    op.submitted = true;
    await this.writeOperation(op);
    // Execute is idempotent per txnId, so an answer that leaves the outcome unknown is sent again
    // with the same txnId; WaaS never executes it twice.
    const delays = this.config.executeResendDelaysMs ?? [1000, 2000, 4000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = parseWaas(schema, await this.call(state, 'Execute', params, access));
        op.status = result.status === 'quoted' ? 'unknown' : result.status;
        if (result.txnHash) op.txnHash = result.txnHash;
        break;
      } catch (error) {
        if (attempt < delays.length && isExecuteOutcomeUnknown(error)) {
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        await settleExecuteError(op, error, readStatus, { afterEarlierSend: attempt > 0 });
        break;
      }
    }
    await this.writeOperation(op);
  }

  async computeReviewId(params: Record<string, unknown>): Promise<string> {
    return sha256(canonicalJson({ v: 1, ...params }));
  }

  validateResolveInput(input: ResolveReconciliationInput): {
    idempotencyKey: string;
    txnId: string;
  } {
    if (!input || typeof input !== 'object')
      throw new WalletError(
        'INVALID_INPUT',
        'Provide idempotencyKey, txnId, and resolution: "not-broadcast".'
      );
    const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
    if (typeof input.txnId !== 'string' || !input.txnId.trim())
      throw new WalletError('INVALID_INPUT', 'Provide the operation quote txnId to resolve.');
    if (input.resolution !== 'not-broadcast')
      throw new WalletError('INVALID_INPUT', 'Only resolution: "not-broadcast" is supported.');
    return { idempotencyKey, txnId: input.txnId };
  }

  load(): Promise<State> {
    return readState(this.config.store);
  }

  save(state: State) {
    return writeState(this.config.store, state);
  }

  snapshot(state: State): WalletSnapshot {
    return {
      wallets: { ...state.wallets },
      disabled: state.disabled,
      expiresAt: state.credential?.expiresAt,
      credentialId: state.credential?.credentialId,
      creationUncertain: Object.keys(state.creating).length > 0
    };
  }

  /** Stored state is used only with a secret key of the project it was recorded under. */
  private assertProject(state: State, access: ApiAccess): void {
    if (state.projectId !== undefined && state.projectId !== access.projectId)
      throw new WalletError(
        'CONFIGURATION',
        `This wallet's stored state belongs to ${state.projectId}, but the secret key is for ${access.projectId}. Give each project its own storage.`,
        503
      );
  }

  private async call(
    state: State,
    method: string,
    params: Record<string, unknown>,
    authorized?: ApiAccess
  ): Promise<unknown> {
    if (!state.credential) throw new WalletError('NO_CREDENTIAL', 'Credential unavailable.');
    const access = authorized ?? (await this.config.transport.authorize());
    this.assertProject(state, access);
    state.projectId = access.projectId;
    state.credential.nonce = nextWalletNonce(BigInt(state.credential.nonce), this.now()).toString();
    await this.save(state);
    return this.config.transport.request(method, params, state.credential, access);
  }

  async activeCall(
    state: State,
    method: string,
    params: Record<string, unknown>,
    families: readonly NetworkFamily[] = ['evm'],
    options: {
      /** Renew a credential with less than this left (default: see `credentialValid`). */
      readonly minLifetimeMs?: number;
    } = {}
  ): Promise<unknown> {
    await this.ensure(state, families, { minLifetimeMs: options.minLifetimeMs });
    try {
      return await this.call(state, method, params);
    } catch (error) {
      if (!(error instanceof UpstreamError) || !credentialRejectedCodes.has(error.upstreamCode))
        throw error;
      state.credential = undefined;
      await this.save(state);
      try {
        await this.ensure(state, families);
      } catch {
        // Preserve the original pre-claim credential rejection so settlement never treats an
        // unsent Execute as SUBMISSION_UNCERTAIN during an IdP outage.
        throw error;
      }
      return this.call(state, method, params);
    }
  }

  private held(state: State): NetworkFamily[] {
    const families = NETWORK_FAMILIES.filter((family) => state.wallets[family]);
    return families.length ? families : ['evm'];
  }

  private async authenticate(state: State) {
    const idToken = await this.config.getIdToken();
    if (
      !idToken ||
      typeof idToken !== 'object' ||
      typeof idToken.token !== 'string' ||
      !idToken.token.trim() ||
      typeof idToken.expiresAt !== 'number' ||
      !Number.isFinite(idToken.expiresAt)
    )
      throw new WalletError(
        'CONFIGURATION',
        'oidc.getIdToken must return { token, expiresAt }.',
        503
      );
    const { token, expiresAt } = idToken;
    state.credential = await generateCredential();
    await this.save(state);
    const handle = await sha256(token);
    const committed = parseWaas(
      z.object({ verifier: z.string() }),
      await this.call(state, 'CommitVerifier', {
        identityType: 'oidc',
        authMode: 'id-token',
        handle,
        metadata: {
          iss: this.config.issuer,
          aud: this.config.audience,
          exp: String(expiresAt)
        }
      })
    );
    const authenticated = parseWaas(
      authSchema,
      await this.call(state, 'CompleteAuth', {
        identityType: 'oidc',
        authMode: 'id-token',
        verifier: committed.verifier,
        answer: token,
        lifetime: this.config.sessionLifetimeSeconds ?? 21_600
      })
    );
    if (
      authenticated.identity.sub !== this.config.subject ||
      authenticated.identity.iss.replace(/\/$/, '') !== this.config.issuer.replace(/\/$/, '') ||
      authenticated.credential.credentialId.toLowerCase() !== state.credential.credentialId
    )
      throw new WalletError(
        'IDENTITY_MISMATCH',
        'WaaS returned a different identity or credential.',
        502
      );
    return authenticated;
  }

  private async signIn(
    state: State,
    discoverFamilies: readonly NetworkFamily[],
    pins: WalletPins = {}
  ): Promise<void> {
    const authenticated = await this.authenticate(state);
    await this.discover(
      state,
      discoverFamilies,
      authenticated.wallets,
      authenticated.page?.cursor || undefined,
      pins
    );
    state.credential!.expiresAt = authenticated.credential.expiresAt;
    await this.save(state);
  }

  /**
   * Sign in and list every wallet without running `discover` on `state.creating` or failing on
   * duplicates. Re-binds any already-stored wallets that are present so the new credential remains
   * usable for subsequent calls.
   */
  private async signInForListing(state: State): Promise<RemoteWallet[]> {
    const authenticated = await this.authenticate(state);
    const all = await this.listAll(
      state,
      authenticated.wallets,
      authenticated.page?.cursor || undefined
    );
    let allStoredBound = true;
    for (const family of NETWORK_FAMILIES) {
      const stored = state.wallets[family];
      if (!stored) continue;
      const match = all.find(
        (wallet) =>
          walletFamily(wallet) === family &&
          wallet.id === stored.id &&
          sameAddress(family, wallet.address, stored.address)
      );
      if (!match) {
        allStoredBound = false;
        continue;
      }
      await this.call(state, 'UseWallet', { walletId: match.id });
    }
    if (allStoredBound) {
      state.credential!.expiresAt = authenticated.credential.expiresAt;
      await this.save(state);
    }
    return all;
  }

  private async discoverWithRefresh(
    state: State,
    discoverFamilies: readonly NetworkFamily[],
    pins: WalletPins = {}
  ): Promise<void> {
    try {
      await this.discover(state, discoverFamilies, [], '', pins);
      await this.save(state);
    } catch (error) {
      if (!(error instanceof UpstreamError) || !credentialRejectedCodes.has(error.upstreamCode))
        throw error;
      state.credential = undefined;
      await this.save(state);
      await this.signIn(state, discoverFamilies, pins);
    }
  }

  async ensure(
    state: State,
    families: readonly NetworkFamily[],
    options: {
      readonly bindAllExisting?: boolean;
      /** Whether a missing wallet may be created; defaults to `config.createWallets !== false`. */
      readonly create?: boolean;
      readonly pins?: WalletPins;
      /** Renew a credential with less than this left (default: see `credentialValid`). */
      readonly minLifetimeMs?: number;
    } = {}
  ): Promise<void> {
    const pins = options.pins ?? {};
    // A selected wallet is always bound, even for a family the caller did not list.
    const wanted = [
      ...new Set([...families, ...NETWORK_FAMILIES.filter((family) => pins[family])])
    ];
    if (state.disabled) throw new WalletError('WALLET_DISABLED', 'This wallet is disabled.', 409);
    const discoverFamilies = options.bindAllExisting ? NETWORK_FAMILIES : wanted;
    let discovered = false;
    if (!this.credentialValid(state, options.minLifetimeMs)) {
      await this.signIn(state, discoverFamilies, pins);
      discovered = true;
    }
    const unboundPin = NETWORK_FAMILIES.some((family) => pins[family] && !state.wallets[family]);
    if ((options.bindAllExisting || unboundPin) && !discovered) {
      await this.discoverWithRefresh(state, discoverFamilies, pins);
      discovered = true;
    }
    for (const family of NETWORK_FAMILIES) {
      const stored = state.wallets[family];
      if (pins[family] && stored && !sameAddress(family, stored.address, pins[family]))
        throw new WalletError(
          'WALLET_MISMATCH',
          `This identity is bound to ${family} wallet ${stored.address}, not ${pins[family]}.`,
          409
        );
    }
    for (const family of wanted) {
      if (state.wallets[family]) continue;
      if (!discovered) {
        await this.discoverWithRefresh(state, discoverFamilies, pins);
        discovered = true;
        if (state.wallets[family]) continue;
      }
      if (pins[family])
        throw new WalletError(
          'WALLET_MISMATCH',
          `The selected ${family} wallet ${pins[family]} does not belong to this identity.`,
          409
        );
      if (!(options.create ?? this.config.createWallets !== false))
        throw new WalletError(
          'WALLET_NOT_INITIALIZED',
          `No ${family} wallet exists for this identity yet. Call create() to create it.`,
          409
        );
      // The wallet list above has no wallet for this family. After an unanswered create, that only
      // proves nothing was created once the request can no longer be running (see
      // `CREATE_SETTLED_MS`); until then a second create could give the identity two wallets.
      const pending = state.creating[family];
      if (pending && Date.parse(pending) + CREATE_SETTLED_MS > this.now())
        throw new WalletError(
          'CREATION_UNCERTAIN',
          'A previous create request has an unknown outcome. Try again in two minutes; no duplicate wallet will be created.',
          409
        );
      // A token outage must not mark a create as sent.
      const access = await this.config.transport.authorize();
      this.assertProject(state, access);
      state.creating[family] = new Date(this.now()).toISOString();
      await this.save(state);
      let answered = false;
      try {
        const response = await this.call(
          state,
          'CreateWallet',
          { networkFamily: family, reference: this.config.subject },
          access
        );
        answered = true;
        const { wallet } = parseWaas(z.object({ wallet: walletSchema }), response);
        if (walletFamily(wallet) !== family || !isWalletAddress(family, wallet.address))
          throw new WalletError(
            'INVALID_RESPONSE',
            'WaaS created a different kind of wallet.',
            502
          );
        state.wallets[family] = wallet;
        delete state.creating[family];
        await this.save(state);
      } catch (error) {
        // WaaS answers only after its handler has finished, and it writes a wallet in one
        // transaction, so after an attested answer the wallet either exists or never will. A
        // refusal that comes before that write proves nothing was created. Any other answer is
        // settled by re-checking the wallet list (which can lag a moment behind the write). Without
        // an answer (timeout, dropped connection) the request may still be running, so the
        // uncertain create blocks a second one until the wallet shows up.
        answered ||= error instanceof UpstreamError;
        const refusedBeforeCreate =
          error instanceof UpstreamError && PRE_CREATE_REFUSALS.has(error.upstreamCode);
        if (!refusedBeforeCreate && (await this.recheckCreated(state, family))) continue;
        if (answered) {
          delete state.creating[family];
          await this.save(state);
          throw error;
        }
        await this.save(state);
        throw new WalletError(
          'CREATION_UNCERTAIN',
          `Creating the ${family} wallet has an unknown outcome. Call restore() later instead of creating again: a second create would give this identity two wallets.`,
          409,
          { cause: error }
        );
      }
    }
  }

  /** After an unknown `CreateWallet` outcome, list the identity's wallets a few times. */
  private async recheckCreated(state: State, family: NetworkFamily): Promise<boolean> {
    for (const delay of this.config.creationRecheckDelaysMs ?? [1000, 2000, 4000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        await this.discoverWithRefresh(state, [family]);
      } catch (error) {
        if (error instanceof WalletError && error.code === 'WALLET_MISMATCH') throw error;
        continue;
      }
      if (state.wallets[family]) {
        await this.save(state);
        return true;
      }
    }
    return false;
  }

  private async listAll(
    state: State,
    wallets: RemoteWallet[],
    from: string | undefined
  ): Promise<RemoteWallet[]> {
    const all = [...wallets];
    const seen = new Set<string>();
    let cursor = from;
    while (cursor !== undefined) {
      if (seen.has(cursor) || seen.size >= 100)
        throw new WalletError('INVALID_RESPONSE', 'Wallet pagination did not terminate.', 502);
      seen.add(cursor);
      const page = parseWaas(
        listSchema,
        await this.call(state, 'ListWallets', {
          page: cursor ? { cursor, limit: 100 } : { limit: 100 }
        })
      );
      all.push(...page.wallets);
      cursor = page.page?.cursor || undefined;
    }
    return all;
  }

  private async discover(
    state: State,
    families: readonly NetworkFamily[],
    wallets: RemoteWallet[],
    from: string | undefined,
    pins: WalletPins = {}
  ): Promise<void> {
    const all = await this.listAll(state, wallets, from);
    for (const family of NETWORK_FAMILIES) {
      const stored = state.wallets[family];
      const pinned = pins[family];
      if (!stored && !pinned && !families.includes(family) && !state.creating[family]) continue;
      const found = all.filter((wallet) => walletFamily(wallet) === family);
      // The wallet this identity is bound to (stored), or the one the caller selected, decides
      // which wallet is used when the identity has more than one.
      const chosen = stored ?? (pinned ? { address: pinned } : undefined);
      const candidates = chosen
        ? found.filter(
            (wallet) =>
              sameAddress(family, wallet.address, chosen.address) &&
              (!stored || wallet.id === stored.id)
          )
        : found;
      if (stored && candidates.length !== 1)
        throw new WalletError(
          'WALLET_MISMATCH',
          'Identity does not map to the expected single wallet.',
          409
        );
      if (!chosen && found.length > 1)
        throw new WalletError(
          'WALLET_MISMATCH',
          `This identity has ${found.length} ${family} wallets. Choose one with listWallets() and pass it as wallets.${family}.`,
          409
        );
      if (candidates.length !== 1) continue;
      const bound = parseWaas(
        walletSchema,
        parseWaas(
          z.object({ wallet: walletSchema }),
          await this.call(state, 'UseWallet', { walletId: candidates[0].id })
        ).wallet
      );
      if (
        bound.id !== candidates[0].id ||
        !sameAddress(family, bound.address, candidates[0].address) ||
        !isWalletAddress(family, bound.address)
      )
        throw new WalletError(
          'WALLET_MISMATCH',
          'Wallet binding returned a different wallet.',
          502
        );
      state.wallets[family] = bound;
      delete state.creating[family];
    }
  }

  /**
   * Revoke the current credential unless it has already expired, then forget it. A credential
   * without `expiresAt` (sign-in or wallet creation failed part way) is revoked too, since WaaS may
   * have registered it; a credential WaaS rejects counts as revoked.
   */
  async revoke(state: State): Promise<void> {
    const credential = state.credential;
    if (credential && (!credential.expiresAt || Date.parse(credential.expiresAt) > this.now())) {
      try {
        parseWaas(
          okSchema,
          await this.call(state, 'RevokeCredential', {
            credentialId: credential.credentialId
          })
        );
      } catch (error) {
        if (!(error instanceof UpstreamError) || !credentialRejectedCodes.has(error.upstreamCode))
          throw error;
      }
    }
    state.credential = undefined;
    await this.save(state);
  }

  /**
   * Sign in if needed and bind wallets that already exist on WaaS, without creating any. With
   * `families`, each must exist; without, every existing family is bound and at least one must
   * exist. Throws `WALLET_NOT_INITIALIZED` otherwise.
   */
  async restoreExisting(
    state: State,
    families?: readonly NetworkFamily[],
    pins?: WalletPins
  ): Promise<void> {
    await this.ensure(state, families ?? [], { bindAllExisting: !families, create: false, pins });
    if (!NETWORK_FAMILIES.some((family) => state.wallets[family]))
      throw new WalletError(
        'WALLET_NOT_INITIALIZED',
        'No wallet exists for this identity yet. Call create() to create it.',
        409
      );
  }

  /**
   * A `TransactionStatus` read by `txnId`. WaaS answers it only for a credential with a wallet
   * bound, so a handle that holds none first binds the identity's existing wallets (never
   * creating one; `WALLET_NOT_INITIALIZED` if there are none).
   */
  async statusCall(state: State, txnId: string): Promise<unknown> {
    if (!NETWORK_FAMILIES.some((family) => state.wallets[family]))
      await this.restoreExisting(state);
    const held = NETWORK_FAMILIES.filter((family) => state.wallets[family]);
    return this.activeCall(state, 'TransactionStatus', { txnId }, held);
  }

  async readOperation(id: string): Promise<StoredOperationRecord | null> {
    const value = await this.config.store.read(`operation:${id}`);
    return value === null ? null : parseStoredOperation(value);
  }

  async readEvmOperation(id: string): Promise<StoredEvmOperation | null> {
    const op = await this.readOperation(id);
    return op && !('family' in op) ? op : null;
  }

  async readChainOperation(
    id: string,
    family: 'solana' | 'tron'
  ): Promise<StoredChainOperation | null> {
    const op = await this.readOperation(id);
    return op && 'family' in op && op.family === family ? op : null;
  }

  private indexMetaKey(bucket: OperationIndexBucket): string {
    return `operationIndex:${bucket}:meta`;
  }

  private indexChunkKey(bucket: OperationIndexBucket, chunkIndex: number): string {
    return `operationIndex:${bucket}:${chunkIndex}`;
  }

  private bucketFor(op: StoredOperationRecord): OperationIndexBucket {
    if ('family' in op) return op.family;
    return isInternalEvmOperation(op) ? 'internal' : 'evm';
  }

  /**
   * The committed entries of a chunk. Slicing to `total` lets a crash after writing a chunk and
   * before bumping the meta self-heal.
   */
  private async readIndexChunk(
    bucket: OperationIndexBucket,
    chunkIdx: number,
    total: number
  ): Promise<string[]> {
    const chunk = parseOperationIndexChunk(
      await this.config.store.read(this.indexChunkKey(bucket, chunkIdx))
    );
    const expectedLen = Math.min(
      OPERATION_INDEX_CHUNK_SIZE,
      total - chunkIdx * OPERATION_INDEX_CHUNK_SIZE
    );
    if (chunk.length < expectedLen)
      throw new WalletError('STORAGE_INTEGRITY', 'Stored operation index chunk is truncated.', 500);
    return chunk.slice(0, expectedLen);
  }

  /** Append `id` to the bucket's history index and return its position (its existing one if it is already in the last chunk). */
  private async appendToIndex(bucket: OperationIndexBucket, id: string): Promise<number> {
    const metaKey = this.indexMetaKey(bucket);
    const meta = parseOperationIndexMeta(await this.config.store.read(metaKey));
    if (meta.chunks > 0) {
      const lastIdx = meta.chunks - 1;
      const tailKey = this.indexChunkKey(bucket, lastIdx);
      const committedTail = await this.readIndexChunk(bucket, lastIdx, meta.total);
      const existing = committedTail.indexOf(id);
      if (existing !== -1) return lastIdx * OPERATION_INDEX_CHUNK_SIZE + existing;
      if (committedTail.length < OPERATION_INDEX_CHUNK_SIZE) {
        await this.config.store.write(tailKey, JSON.stringify([...committedTail, id]));
        await this.config.store.write(
          metaKey,
          JSON.stringify({ v: 1, chunks: meta.chunks, total: meta.total + 1 })
        );
        return meta.total;
      }
    }
    const nextIdx = meta.chunks;
    await this.config.store.write(this.indexChunkKey(bucket, nextIdx), JSON.stringify([id]));
    await this.config.store.write(
      metaKey,
      JSON.stringify({ v: 1, chunks: meta.chunks + 1, total: meta.total + 1 })
    );
    return meta.total;
  }

  private observer?: (op: StoredOperationRecord) => Promise<void>;

  /** Run `task` with `observe` told of every operation record before it is written. */
  async mirrored<T>(
    observe: (op: StoredOperationRecord) => Promise<void>,
    task: () => Promise<T>
  ): Promise<T> {
    this.observer = observe;
    try {
      return await task();
    } finally {
      this.observer = undefined;
    }
  }

  /**
   * Run the request that completes a `preparing` operation. A transient failure leaves it
   * `preparing`, holding nothing of the request, so repeating the key runs it again; any other
   * failure is final. Either outcome is written before the error reaches the caller.
   */
  async attempt(op: StoredOperationRecord, request: () => Promise<void>): Promise<void> {
    try {
      await request();
    } catch (error) {
      op.signature = undefined;
      op.verified = undefined;
      if (isTransientFailure(error)) {
        op.status = 'preparing';
        op.quote = undefined;
        op.reviewId = undefined;
        if ('family' in op) {
          op.fee = undefined;
          op.feeIndex = undefined;
        }
      } else {
        op.status = 'failed';
        op.error = (error as WalletError).code;
      }
      await this.writeOperation(op);
      throw error;
    }
  }

  async writeOperation(op: StoredOperationRecord) {
    await this.observer?.(op);
    const isOpen = OPEN_STATUSES.has(op.status);
    if (isOpen) await this.addOpenOperation(op.id);
    // The index entry is written before the record, so a crash in between leaves an entry whose
    // record does not name its position; listing skips it, and the retry appends a new one.
    if (op.indexPos === undefined)
      op.indexPos =
        (await this.readOperation(op.id))?.indexPos ??
        (await this.appendToIndex(this.bucketFor(op), op.id));
    await this.config.store.write(`operation:${op.id}`, JSON.stringify(op));
    if (!isOpen) await this.removeOpenOperation(op.id);
  }

  private writeOpenIndex(ids: string[]) {
    return this.config.store.write('openOperationIndex', JSON.stringify({ v: 1, ids }));
  }

  private async addOpenOperation(id: string): Promise<void> {
    const stored = parseOpenOperationIndex(await this.config.store.read('openOperationIndex'));
    const ids = stored ? stored.ids : await this.rebuildOpenIds();
    if (!ids.includes(id)) await this.writeOpenIndex([...ids, id]);
    else if (!stored) await this.writeOpenIndex(ids);
  }

  private async removeOpenOperation(id: string): Promise<void> {
    const stored = parseOpenOperationIndex(await this.config.store.read('openOperationIndex'));
    if (!stored || !stored.ids.includes(id)) return;
    await this.writeOpenIndex(stored.ids.filter((entry) => entry !== id));
  }

  async pruneOpenOperations(settledIds: readonly string[]): Promise<void> {
    if (!settledIds.length) return;
    const stored = parseOpenOperationIndex(await this.config.store.read('openOperationIndex'));
    if (!stored) return;
    const drop = new Set(settledIds);
    const next = stored.ids.filter((id) => !drop.has(id));
    if (next.length !== stored.ids.length) await this.writeOpenIndex(next);
  }

  private async rebuildOpenIds(): Promise<string[]> {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const bucket of OPERATION_INDEX_BUCKETS) {
      const meta = parseOperationIndexMeta(await this.config.store.read(this.indexMetaKey(bucket)));
      for (let chunkIdx = 0; chunkIdx < meta.chunks; chunkIdx++) {
        for (const id of await this.readIndexChunk(bucket, chunkIdx, meta.total)) {
          if (seen.has(id)) continue;
          seen.add(id);
          const op = await this.readOperation(id);
          if (!op || OPEN_STATUSES.has(op.status)) ids.push(id);
        }
      }
    }
    return ids;
  }

  async openOperationIds(): Promise<string[]> {
    const stored = parseOpenOperationIndex(await this.config.store.read('openOperationIndex'));
    if (stored) return stored.ids;
    const ids = await this.rebuildOpenIds();
    await this.writeOpenIndex(ids);
    return ids;
  }

  /** Page through a family's chunked history index in O(limit) store reads. */
  async listIndexedOperations<T extends WalletOperation>(
    bucket: 'evm' | 'solana' | 'tron',
    offset: number,
    limit: number,
    project: (op: StoredOperationRecord) => T | null
  ): Promise<OperationPage<T>> {
    const meta = parseOperationIndexMeta(await this.config.store.read(this.indexMetaKey(bucket)));
    if (offset >= meta.total) return { items: [] };
    const items: T[] = [];
    let pos = offset;
    let nextCursor: string | undefined;
    let loadedChunkIdx = -1;
    let loadedChunk: string[] = [];

    while (pos < meta.total) {
      const chunkIdx = Math.floor(pos / OPERATION_INDEX_CHUNK_SIZE);
      if (chunkIdx !== loadedChunkIdx) {
        loadedChunk = await this.readIndexChunk(bucket, chunkIdx, meta.total);
        loadedChunkIdx = chunkIdx;
      }
      const record = await this.readOperation(loadedChunk[pos % OPERATION_INDEX_CHUNK_SIZE]);
      // An entry its record does not point back to was left by a write that crashed before the
      // record was saved, and appended again on retry.
      const op = record?.indexPos === pos ? project(record) : null;
      if (op) {
        if (items.length < limit) {
          items.push(op);
        } else {
          nextCursor = String(pos);
          break;
        }
      }
      pos++;
    }
    return { items, ...(nextCursor !== undefined ? { nextCursor } : {}) };
  }

  /**
   * Page through open operations. `project` returns the public view of a record, or null for a
   * record another family or an internal flow owns. Runs under the identity lock, so a missing
   * record (a crash before its first write) and a settled one are both pruned from the open index.
   */
  async listOpenOperations<T extends WalletOperation>(
    offset: number,
    limit: number,
    project: (op: StoredOperationRecord) => T | null
  ): Promise<OperationPage<T>> {
    const ids = await this.openOperationIds();
    const operations: T[] = [];
    const stale: string[] = [];
    for (const id of ids) {
      const op = await this.readOperation(id);
      if (!op || !OPEN_STATUSES.has(op.status)) {
        stale.push(id);
        continue;
      }
      const view = project(op);
      if (view) operations.push(view);
    }
    await this.pruneOpenOperations(stale);
    return paginate(operations, offset, limit);
  }

  async existingEvm(
    id: string,
    kind: StoredEvmOperation['kind'],
    input: unknown,
    submissionMode: SubmissionMode = 'review',
    allowSwapsPrefix = false
  ): Promise<{ operation: StoredEvmOperation | null; hash: string }> {
    return this.existingAny(id, kind, input, 'evm', submissionMode, allowSwapsPrefix) as Promise<{
      operation: StoredEvmOperation | null;
      hash: string;
    }>;
  }

  async existingAny(
    id: string,
    kind: string,
    input: unknown,
    family: NetworkFamily,
    submissionMode: SubmissionMode,
    allowSwapsPrefix = false
  ): Promise<{ operation: StoredOperationRecord | null; hash: string }> {
    validateIdempotencyKey(id, allowSwapsPrefix);
    const hash = await sha256(JSON.stringify(input));
    const stored = await this.readOperation(id);
    if (stored) {
      const storedFamily: NetworkFamily = 'family' in stored ? stored.family : 'evm';
      if (stored.inputHash !== hash || stored.kind !== kind || storedFamily !== family)
        throw new WalletError(
          'IDEMPOTENCY_CONFLICT',
          'This operation ID was already used with different input.',
          409
        );
      // Compare the persisted submission mode before resuming an interrupted prepare or reusing a quote.
      if (stored.submissionMode !== submissionMode) {
        if (submissionMode === 'immediate')
          throw new WalletError(
            'APPROVAL_REQUIRED',
            'This operation was prepared for manual review and cannot be executed via immediate send.',
            409
          );
        throw new WalletError(
          'IDEMPOTENCY_CONFLICT',
          'This operation ID was already created in immediate mode.',
          409
        );
      }
      if (stored.status === 'preparing') return { operation: null, hash };
      return { operation: stored, hash };
    }
    return { operation: null, hash };
  }
}

/** Wallets the caller selected per family, by address. */
export type WalletPins = Partial<Record<NetworkFamily, string>>;

export function validateFamilies(families: unknown): NetworkFamily[] {
  if (
    !Array.isArray(families) ||
    !families.length ||
    families.some((family) => !NETWORK_FAMILIES.includes(family))
  )
    throw new WalletError('INVALID_FAMILY', 'Request one or more of: evm, solana, tron.');
  return [...new Set(families as NetworkFamily[])];
}

export function validateSelection(selection: unknown): WalletPins {
  if (selection === undefined) return {};
  if (!selection || typeof selection !== 'object' || Array.isArray(selection))
    throw new WalletError('INVALID_INPUT', 'Pass wallets as { evm?, solana?, tron? } addresses.');
  const pins: WalletPins = {};
  for (const [family, address] of Object.entries(selection)) {
    if (address === undefined) continue;
    if (!NETWORK_FAMILIES.includes(family as NetworkFamily))
      throw new WalletError('INVALID_FAMILY', `Unknown wallet family "${family}".`);
    if (typeof address !== 'string' || !isWalletAddress(family as NetworkFamily, address))
      throw new WalletError('INVALID_ADDRESS', `Provide a valid ${family} wallet address.`);
    pins[family as NetworkFamily] = address;
  }
  return pins;
}
