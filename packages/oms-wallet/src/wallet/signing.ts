import type { Network } from '../networks.js';
import type { SignMessageParams, SignTypedDataParams } from '../wallet.js';
import type { WaasApi } from './api.js';
import type { WalletCalls } from './calls.js';
import type { Sessions } from './sessions.js';

import { OMSWalletValidationError } from '../errors.js';
import { WalletOperation } from '../operations.js';
import { isReservedMessage, RESERVED_MESSAGE_PREFIX } from '../reservedMessages.js';
import { WalletType } from '../types/waas.js';
import { requireEvmWalletAddress, requireNetworkId } from '../utils/requireInput.js';
import { typedDataJson } from '../utils/typedDataJson.js';
import { toGeneratedNetworkFamily } from '../utils/waasTypes.js';

/** What a signature verification asks about. Only Ethereum takes a network. */
interface Signed {
  network?: Network;
  walletAddress?: string;
  signature: string;
}

/** Signatures by the active wallet, and WaaS's public verification of signatures. */
export class Signing {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly calls: WalletCalls
  ) {}

  async signMessage(input: SignMessageParams): Promise<string> {
    // Copied before the check: the request must sign exactly the message that was checked.
    const params = { network: input.network, message: input.message };
    if (isReservedMessage(params.message)) {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: `Messages that start with "${RESERVED_MESSAGE_PREFIX}" are reserved for OMS Wallet extensions`
      });
    }
    return this.message(WalletOperation.signMessage, WalletType.Ethereum, params);
  }

  async signReservedMessage(input: SignMessageParams): Promise<string> {
    const params = { network: input.network, message: input.message };
    if (!isReservedMessage(params.message)) {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: `Reserved messages must start with "${RESERVED_MESSAGE_PREFIX}"`
      });
    }
    if (this.sessions.session?.auth.type === 'guest') {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: 'A guest session cannot sign OMS Wallet extension messages'
      });
    }
    return this.message(WalletOperation.signMessage, WalletType.Ethereum, params);
  }

  message(
    operation: WalletOperation,
    type: WalletType,
    params: { network?: Network; message: string }
  ): Promise<string> {
    return this.calls.run(operation, type, () => {
      const network =
        type === WalletType.Ethereum ? requireNetworkId(params.network!).toString() : '';
      const message = params.message;
      return async ({ waas, walletId }) =>
        (await waas.signMessage({ network, walletId, message })).signature;
    });
  }

  typedData(
    operation: WalletOperation,
    type: WalletType,
    params: { network?: Network; typedData: SignTypedDataParams['typedData'] }
  ): Promise<string> {
    return this.calls.run(operation, type, () => {
      const network =
        type === WalletType.Ethereum ? requireNetworkId(params.network!).toString() : '';
      const typedData = typedDataJson(params.typedData);
      return async ({ waas, walletId }) =>
        (await waas.signTypedData({ network, walletId, typedData })).signature;
    });
  }

  verifyMessage(
    operation: WalletOperation,
    type: WalletType,
    params: Signed & { message: string }
  ): Promise<boolean> {
    return this.sessions.run(operation, async () => {
      const response = await this.api.public.isValidMessageSignature({
        ...(await this.subject(operation, type, params)),
        message: params.message,
        signature: params.signature
      });
      return response.isValid;
    });
  }

  verifyTypedData(
    operation: WalletOperation,
    type: WalletType,
    params: Signed & { typedData: unknown }
  ): Promise<boolean> {
    return this.sessions.run(operation, async () => {
      const response = await this.api.public.isValidTypedDataSignature({
        ...(await this.subject(operation, type, params)),
        typedData: typedDataJson(params.typedData),
        signature: params.signature
      });
      return response.isValid;
    });
  }

  /** Whose signature a verification request asks about. */
  private async subject(
    operation: WalletOperation,
    type: WalletType,
    params: { network?: Network; walletAddress?: string }
  ) {
    return {
      network:
        type === WalletType.Ethereum
          ? params.network && requireNetworkId(params.network).toString()
          : undefined,
      networkFamily: toGeneratedNetworkFamily(type),
      walletAddress: await this.address(operation, type, params.walletAddress)
    };
  }

  /**
   * Returns the address a signature is verified against: `walletAddress` when given (no session is
   * needed for the public verification request), otherwise the active wallet's address. A given
   * but empty or whitespace-only `walletAddress` is rejected rather than treated as omitted.
   */
  private async address(
    operation: WalletOperation,
    type: WalletType,
    walletAddress: string | undefined
  ): Promise<string> {
    if (walletAddress !== undefined && walletAddress !== null) {
      if (!walletAddress.trim()) {
        throw new OMSWalletValidationError({
          operation,
          message: 'walletAddress must not be empty'
        });
      }
      if (type === WalletType.Ethereum) requireEvmWalletAddress(walletAddress);
      return walletAddress;
    }

    // The public verification request needs no credential, only the active wallet's address.
    await this.sessions.require(operation, { credential: false });
    this.calls.requireType(type);
    return this.sessions.activeWallet!.address;
  }
}
