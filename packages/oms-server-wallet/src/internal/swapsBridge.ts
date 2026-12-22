import type { LockedEnginePrimitives } from '../engine.js';

import { WalletError } from '../errors.js';

declare const swapsConfigScope: unique symbol;
declare const swapsConfigFacet: unique symbol;

/** Internal: scope of a `trails(...)` configuration (`'wallet'` or `'service'`). Inlined in `SwapsConfig`. */
export type SwapsConfigScope = 'wallet' | 'service';

/**
 * Opaque swaps provider configuration returned by `trails(...)` from
 * `@polygonlabs/oms-server-wallet-sdk/trails`. Pass to `createServerWallet({ ..., swaps })`
 * or `createServerWalletService({ ..., swaps })`.
 */
export interface SwapsConfig<
  TScope extends 'wallet' | 'service' = 'wallet' | 'service',
  TFacet = unknown
> {
  readonly [swapsConfigScope]: TScope;
  readonly [swapsConfigFacet]: TFacet;
}

/** Package-private debit coordination gate checked under the identity executor before EVM debits. */
export interface CoordinatorGate {
  assertChainAvailableLocked(
    chainId: number,
    options?: { readonly exceptOperationId?: string }
  ): Promise<void>;
}

export interface BoundSwaps<TFacet = unknown> {
  readonly gate: CoordinatorGate;
  readonly facet: TFacet;
}

export interface SwapsBinder<TScope extends SwapsConfigScope = SwapsConfigScope, TFacet = unknown> {
  readonly scope: TScope;
  bind(primitives: LockedEnginePrimitives): BoundSwaps<TFacet>;
}

/** Internal capability registry: only `trails(...)` in this same SDK package may register binders. */
const binders = new WeakMap<object, SwapsBinder<SwapsConfigScope, unknown>>();

export function registerSwapsBinder<TScope extends SwapsConfigScope, TFacet>(
  binder: SwapsBinder<TScope, TFacet>
): SwapsConfig<TScope, TFacet> {
  const handle = Object.freeze({}) as SwapsConfig<TScope, TFacet>;
  binders.set(handle, binder);
  return handle;
}

export function resolveSwapsBinder<TScope extends SwapsConfigScope, TFacet>(
  config: SwapsConfig<TScope, TFacet>,
  expectedScope: TScope
): SwapsBinder<TScope, TFacet> {
  if (!config || typeof config !== 'object')
    throw new WalletError(
      'CONFIGURATION',
      'Invalid swaps configuration. Pass the handle returned by trails(...) from @polygonlabs/oms-server-wallet-sdk/trails.',
      503
    );
  const binder = binders.get(config);
  if (!binder)
    throw new WalletError(
      'CONFIGURATION',
      'Unrecognized swaps configuration. Import createServerWallet and trails(...) from the same @polygonlabs/oms-server-wallet-sdk installation.',
      503
    );
  if (binder.scope !== expectedScope)
    throw new WalletError(
      'CONFIGURATION',
      expectedScope === 'wallet'
        ? 'createServerWallet requires trails({ storage: { scope: "wallet", adapter, encryptionKey } }).'
        : 'createServerWalletService requires trails({ storage: { scope: "service", adapter, encryptionKey } }).',
      503
    );
  return binder as SwapsBinder<TScope, TFacet>;
}
