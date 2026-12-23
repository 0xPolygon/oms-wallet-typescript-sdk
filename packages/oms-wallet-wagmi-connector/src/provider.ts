import type { Address, Hex } from 'viem';

import {
  getAddress,
  hexToBigInt,
  hexToBytes,
  isAddress,
  isHex,
  numberToHex,
  stringToHex
} from 'viem';

import { OMSWalletTransactionError, TransactionStatus } from '@polygonlabs/oms-wallet';

import type {
  MaybePromise,
  OMSWalletConnectorParameters,
  OMSWalletNetwork,
  OMSWalletSendTransactionResponse,
  OMSWalletProviderTransactionRequest,
  OMSWalletTransactionOptions,
  OMSWalletLike
} from './types.js';

type ProviderEvent = 'accountsChanged' | 'chainChanged' | 'connect' | 'disconnect' | 'message';
type ProviderListener = (...args: unknown[]) => void;
export type ProviderListeners = Map<ProviderEvent, Set<ProviderListener>>;

export class OMSWalletProviderRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown
  ) {
    super(message);
    this.name = 'OMSWalletProviderRpcError';
  }
}

/** What the provider takes from the connector that creates it. */
interface OMSWalletProviderHost {
  getOmsWallet: () => MaybePromise<OMSWalletLike>;
  getChainId: () => number;
  syncChainId: (chainId: number) => void;
  getNetworks: () => readonly OMSWalletNetwork[];
  isChainConfigured: (chainId: number) => boolean;
  connectWallet: (parameters?: { isReconnecting?: boolean }) => Promise<readonly Address[]>;
  accounts: () => Promise<readonly Address[]>;
  /** Shared by the connector's providers, so each of them reports the session. */
  sessionListeners: ProviderListeners;
}

export class OMSWalletProvider {
  readonly #chainListeners = new Set<ProviderListener>();

  // Real private fields: code holding the provider cannot reach the wallet through them.
  readonly #params: OMSWalletConnectorParameters;
  readonly #host: OMSWalletProviderHost;

  constructor(params: OMSWalletConnectorParameters, host: OMSWalletProviderHost) {
    this.#params = params;
    this.#host = host;
  }

  on(event: ProviderEvent, listener: ProviderListener): this {
    this.listenersFor(event).add(listener);
    return this;
  }

  removeListener(event: ProviderEvent, listener: ProviderListener): this {
    this.listenersFor(event).delete(listener);
    return this;
  }

  emit(event: ProviderEvent, ...args: unknown[]): void {
    for (const listener of this.listenersFor(event)) {
      listener(...args);
    }
  }

  async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    switch (method) {
      case 'eth_chainId':
        return numberToHex(this.#host.getChainId());
      case 'net_version':
        return String(this.#host.getChainId());
      case 'eth_accounts':
        return this.#host.accounts();
      case 'eth_requestAccounts':
        return this.#host.connectWallet();
      case 'personal_sign':
        return this.signMessage(params);
      case 'eth_sign':
        throw unsupportedMethod(method);
      case 'eth_signTypedData':
        throw unsupportedMethod(method);
      case 'eth_signTypedData_v4':
        return this.signTypedData(params);
      case 'eth_sendTransaction':
      case 'wallet_sendTransaction':
        return this.sendTransaction(params);
      case 'wallet_switchEthereumChain':
        return this.switchEthereumChain(params);
      case 'wallet_getCapabilities':
        return {};
      default:
        throw unsupportedMethod(method);
    }
  }

  private async requireAccount(): Promise<Address> {
    const [account] = await this.#host.accounts();
    if (!account) {
      throw new OMSWalletProviderRpcError(
        4100,
        'No active OMS Wallet session. Sign in first with wallet.startEmailAuth or wallet.signInAsGuest.'
      );
    }
    return account;
  }

  private async signMessage(params: unknown): Promise<string> {
    const [message, account] = paramsAsTuple(params, 'personal_sign');
    const signer = await this.requireMatchingAccount(account, 'personal_sign');
    const omsWallet = await this.#host.getOmsWallet();
    const input = { network: this.currentNetwork(), message: normalizeMessage(message) };
    requireStillActive(omsWallet, signer, 'personal_sign');
    return omsWallet.wallet.signMessage(input);
  }

  private async signTypedData(params: unknown): Promise<string> {
    const [account, typedData] = paramsAsTuple(params, 'eth_signTypedData_v4');
    const signer = await this.requireMatchingAccount(account, 'eth_signTypedData_v4');
    const omsWallet = await this.#host.getOmsWallet();
    const input = {
      network: this.currentNetwork(),
      typedData: requireJsonTypedData(typedData)
    };
    if (namesAsVerifyingContract(input.typedData, signer)) {
      throw invalidParams(
        'eth_signTypedData_v4 is refused when domain.verifyingContract is the connected account: ' +
          'such a signature can act for the wallet itself.'
      );
    }
    requireStillActive(omsWallet, signer, 'eth_signTypedData_v4');
    return omsWallet.wallet.signTypedData(input);
  }

  private async sendTransaction(params: unknown): Promise<Hex> {
    const [request] = paramsAsTuple(params, 'eth_sendTransaction') as [
      OMSWalletProviderTransactionRequest
    ];
    if (!request || typeof request !== 'object') {
      throw invalidParams('eth_sendTransaction requires a transaction object.');
    }
    assertKnownTransactionFields(request);
    const sender = await this.requireMatchingAccount(request.from, 'eth_sendTransaction');
    if (!request.to || !isAddress(request.to, { strict: false })) {
      throw unsupportedMethod(
        'eth_sendTransaction without a recipient address; contract deployment is not supported by the current OMS Wallet SDK'
      );
    }

    const omsWallet = await this.#host.getOmsWallet();
    const transactionChainId =
      request.chainId === undefined ? this.#host.getChainId() : normalizeChainId(request.chainId);
    const network = this.requireNetwork(transactionChainId);
    const transactionOptions = await this.resolveTransactionOptions(request, transactionChainId);
    if ((transactionOptions as { waitForStatus?: unknown } | undefined)?.waitForStatus === false) {
      throw invalidParams(
        'waitForStatus: false is not supported by the OMS Wallet wagmi connector because wagmi sendTransaction must return an EVM transaction hash.'
      );
    }
    const transfer = {
      network,
      // A wrong checksum must reach the SDK, which refuses it.
      to: isAddress(request.to) ? getAddress(request.to) : request.to,
      ...transactionOptions,
      waitForStatus: true,
      value: request.value === undefined ? 0n : normalizeValue(request.value)
    } as const;
    requireStillActive(omsWallet, sender, 'eth_sendTransaction');
    let response: OMSWalletSendTransactionResponse;
    try {
      // Two calls because `sendTransaction` is overloaded on whether there is `data`.
      response =
        request.data === undefined
          ? await omsWallet.wallet.sendTransaction(transfer)
          : await omsWallet.wallet.sendTransaction({ ...transfer, data: request.data });
    } catch (error) {
      throw transactionFailed(error);
    }

    if (!response.txnHash || !isHex(response.txnHash)) {
      throw new OMSWalletProviderRpcError(
        -32603,
        missingTransactionHashMessage(response),
        response.status === TransactionStatus.Failed ? response : unconfirmed(response.txnId)
      );
    }

    return response.txnHash;
  }

  private async switchEthereumChain(params: unknown): Promise<null> {
    const [request] = paramsAsTuple(params, 'wallet_switchEthereumChain') as [
      { chainId?: Hex | number | string }
    ];
    const chainId = normalizeChainId(request?.chainId);
    if (!this.#host.isChainConfigured(chainId)) {
      throw new OMSWalletProviderRpcError(4901, `Chain ${chainId} is not configured in wagmi.`);
    }
    this.requireNetwork(chainId);
    this.#host.syncChainId(chainId);
    this.emit('chainChanged', numberToHex(chainId));
    return null;
  }

  private currentNetwork(): OMSWalletNetwork {
    return this.requireNetwork(this.#host.getChainId());
  }

  private requireNetwork(chainId: number): OMSWalletNetwork {
    const network = this.#host.getNetworks().find((candidate) => candidate.id === chainId);
    if (!network) {
      throw new OMSWalletProviderRpcError(4901, `OMS does not support chain ${chainId}.`);
    }
    return network;
  }

  private async resolveTransactionOptions(
    request: OMSWalletProviderTransactionRequest,
    chainId: number
  ): Promise<OMSWalletTransactionOptions | undefined> {
    const options = this.#params.transactionOptions;
    if (typeof options === 'function') {
      return options({ chainId, request });
    }
    return options;
  }

  private listenersFor(event: ProviderEvent): Set<ProviderListener> {
    if (event === 'chainChanged') return this.#chainListeners;
    let listeners = this.#host.sessionListeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.#host.sessionListeners.set(event, listeners);
    }
    return listeners;
  }

  private async requireMatchingAccount(account: unknown, method: string): Promise<Address> {
    const activeAccount = await this.requireAccount();
    if (account === undefined || account === null) {
      return activeAccount;
    }
    if (typeof account !== 'string' || !isAddress(account)) {
      throw invalidParams(`${method} requires a valid account address.`);
    }

    const requestedAccount = getAddress(account);
    if (requestedAccount !== activeAccount) {
      throw new OMSWalletProviderRpcError(
        4100,
        `${method} requested ${requestedAccount}, but the active OMS Wallet is ${activeAccount}.`
      );
    }

    return activeAccount;
  }
}

const supportedTransactionFields = new Set(['from', 'to', 'value', 'data', 'chainId']);
const ignoredTransactionFields = new Set([
  'gas',
  'gasPrice',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'nonce',
  'type',
  'accessList'
]);

function paramsAsTuple(params: unknown, method: string): unknown[] {
  if (!Array.isArray(params)) {
    throw invalidParams(`${method} requires positional parameters.`);
  }
  return params;
}

function assertKnownTransactionFields(request: OMSWalletProviderTransactionRequest): void {
  const unsupportedFields = Object.keys(request).filter(
    (field) =>
      !supportedTransactionFields.has(field) &&
      !ignoredTransactionFields.has(field) &&
      request[field] !== undefined
  );
  if (unsupportedFields.length > 0) {
    throw unsupportedMethod(
      `eth_sendTransaction with unsupported fields: ${unsupportedFields.join(', ')}`
    );
  }
}

function normalizeMessage(message: unknown): string {
  if (typeof message !== 'string') {
    throw invalidParams('Signing message must be a string.');
  }
  if (!isHex(message)) {
    return message;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(message));
  } catch {
    throw invalidParams(
      'Signing raw byte messages is not supported by OMS Wallet; pass a UTF-8 string message.'
    );
  }
}

/** A string is checked, not parsed: parsing would round integers above 2^53. */
function requireJsonTypedData(typedData: unknown): unknown {
  if (typeof typedData === 'string') {
    try {
      JSON.parse(typedData);
    } catch {
      throw invalidParams('Typed data must be JSON when passed as a string.');
    }
  }
  return typedData;
}

/**
 * WaaS matches JSON keys ignoring case and merges repeated ones, so every
 * `domain.verifyingContract` in the text counts, not only the one `JSON.parse` would keep.
 */
function namesAsVerifyingContract(typedData: unknown, account: Address): boolean {
  const json =
    typeof typedData === 'string'
      ? typedData
      : JSON.stringify(typedData, (_key, value: unknown) =>
          typeof value === 'bigint' ? value.toString() : value
        );
  /** The key of each enclosing object or array. */
  const path: string[] = [];
  let key = '';
  let text = '';
  for (const [token] of (json ?? '').matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g)) {
    if (token === '{' || token === '[') {
      path.push(key);
      key = '';
    } else if (token === '}' || token === ']') {
      path.pop();
    } else if (token === ':') {
      key = text.toLowerCase();
    } else if (token === ',') {
      key = '';
    } else {
      text = JSON.parse(token) as string;
      if (
        key === 'verifyingcontract' &&
        path.length === 2 &&
        path[1] === 'domain' &&
        text.toLowerCase() === account.toLowerCase()
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The SDK call acts for the wallet active when it is made, so this runs with no `await` between it
 * and that call.
 */
function requireStillActive(omsWallet: OMSWalletLike, account: Address, method: string): void {
  const active = omsWallet.wallet.activeWallet;
  if (
    active?.type !== 'ethereum' ||
    !isAddress(active.address) ||
    getAddress(active.address) !== account
  ) {
    throw new OMSWalletProviderRpcError(
      4100,
      `The active OMS Wallet changed while ${method} was being prepared.`
    );
  }
}

function normalizeValue(value: unknown): bigint {
  if (!isQuantity(value)) {
    throw invalidParams('Transaction value must be a JSON-RPC quantity hex string.');
  }
  return hexToBigInt(value);
}

function missingTransactionHashMessage(response: { txnId?: unknown }): string {
  const suffix =
    typeof response.txnId === 'string' ? ` OMS transaction id: ${response.txnId}.` : '';
  return `OMS transaction did not produce the EVM transaction hash required by wagmi sendTransaction.${suffix}`;
}

function unconfirmed(txnId: string): OMSWalletTransactionError {
  return new OMSWalletTransactionError({
    code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
    operation: 'wallet.sendTransaction',
    txnId,
    retryable: false,
    message:
      'The transaction has no hash yet and may still execute. Do not send it again; check ' +
      'getTransactionStatus with its txnId.'
  });
}

function transactionFailed(error: unknown): OMSWalletProviderRpcError {
  if (error instanceof OMSWalletProviderRpcError) {
    return error;
  }
  const message =
    error instanceof Error && error.message ? error.message : 'OMS Wallet transaction failed.';
  return new OMSWalletProviderRpcError(-32603, message, error);
}

function isQuantity(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/iu.test(value);
}

function normalizeChainId(chainId: Hex | bigint | number | string | undefined): number {
  let normalized: number;
  if (typeof chainId === 'number') {
    normalized = chainId;
  } else if (typeof chainId === 'bigint') {
    normalized = Number(chainId);
  } else if (typeof chainId === 'string' && isHex(chainId)) {
    normalized = Number(hexToBigInt(chainId));
  } else if (typeof chainId === 'string') {
    normalized = Number(chainId);
  } else {
    throw invalidParams('Chain ID is required.');
  }

  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw invalidParams('Chain ID must be a positive safe integer.');
  }
  return normalized;
}

function invalidParams(message: string): OMSWalletProviderRpcError {
  return new OMSWalletProviderRpcError(-32602, message);
}

function unsupportedMethod(method: string): OMSWalletProviderRpcError {
  return new OMSWalletProviderRpcError(4200, `Unsupported OMS provider method: ${method}.`);
}

export function stringToPersonalSignHex(message: string): Hex {
  return stringToHex(message);
}
