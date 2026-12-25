import { z } from 'zod';

import type { FeeOption, RemoteWallet } from '../protocol.js';
import type { StoredChainOperation } from '../state.js';
import type {
  SolanaOperation,
  SolanaTransfer,
  SolanaTransferInput,
  SubmissionMode,
  TronCallInput,
  TronNetwork,
  TronOperation,
  TronTransfer,
  TronTransferInput,
  TypedDataInput
} from '../types.js';
import type { EngineCore } from './core.js';
import type { PreparedHook, NormalizedTronCall } from './inputs.js';
import type { ChainSignRequest } from './signing.js';

import { WalletError } from '../errors.js';
import { tronToHex } from '../internal/protocol/addresses.js';
import { TRON_CHAIN_IDS } from '../internal/protocol/networks.js';
import { chainQuoteSchema } from '../protocol.js';
import { validateTronTypedData } from '../typed-data.js';
import {
  isSolanaSignature,
  isTronTxid,
  normalizeSolanaTransfer,
  normalizeTronCall,
  normalizeTronTransfer,
  requireMessage,
  requireTronNetwork,
  validateIdempotencyKey
} from './inputs.js';
import { Operations } from './operations.js';
import { projectSolanaOperation, projectTronOperation } from './projection.js';
import {
  assertNotSelfVerifying,
  authorizeTypedData,
  requestChainSignature,
  solanaMessageRequest,
  tronMessageRequest,
  tronTypedDataRequest
} from './signing.js';

interface TronLimits {
  readonly maxQuotedFee: string | undefined;
  readonly maxBurn: string | undefined;
}

function storedTronLimits({ maxQuotedFee, maxBurn }: TronLimits): Partial<StoredChainOperation> {
  return { ...(maxQuotedFee ? { maxQuotedFee } : {}), ...(maxBurn ? { maxBurn } : {}) };
}

function chainStatusSchema(family: 'solana' | 'tron') {
  const valid = family === 'solana' ? isSolanaSignature : isTronTxid;
  return z.object({
    status: z.enum(['quoted', 'pending', 'executed', 'failed']),
    txnHash: z
      .string()
      .refine(valid)
      .optional()
      .or(z.literal('').transform(() => undefined))
  });
}

function chainReviewed(op: StoredChainOperation, wallet: RemoteWallet) {
  return {
    walletAddress: wallet.address,
    network: op.network,
    fee: op.fee ?? null,
    maxBurn: op.quote!.maxBurn
  };
}

/** Solana and Tron operations: transfers, transactions, contract calls and signatures. */
export class ChainEngine {
  readonly solana: Operations<StoredChainOperation, SolanaOperation>;
  readonly tron: Operations<StoredChainOperation, TronOperation>;

  constructor(private readonly core: EngineCore) {
    this.solana = new Operations(core, {
      name: 'solana',
      quoteSchema: chainQuoteSchema,
      statusSchema: chainStatusSchema('solana'),
      project: projectSolanaOperation,
      reviewed: chainReviewed
    });
    this.tron = new Operations(core, {
      name: 'tron',
      quoteSchema: chainQuoteSchema,
      statusSchema: chainStatusSchema('tron'),
      project: projectTronOperation,
      reviewed: chainReviewed
    });
  }

  async prepareSolanaTransfer(input: SolanaTransferInput): Promise<SolanaOperation> {
    const { idempotencyKey, transfer } = normalizeSolanaTransfer(input);
    return this.core.config.executor.run(async () =>
      projectSolanaOperation(
        await this.prepareSolanaTransferInternal(idempotencyKey, transfer, 'review')
      )
    );
  }

  async sendSolanaTransfer(
    input: SolanaTransferInput,
    onPrepared?: PreparedHook
  ): Promise<SolanaOperation> {
    const { idempotencyKey, transfer } = normalizeSolanaTransfer(input);
    return this.core.config.executor.run(async () => {
      await this.prepareSolanaTransferInternal(idempotencyKey, transfer, 'immediate');
      return projectSolanaOperation(
        await this.solana.executeLocked(idempotencyKey, ['transfer'], { onPrepared })
      );
    });
  }

  async signSolanaMessage(idempotencyKey: string, message: string): Promise<SolanaOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const text = requireMessage(message, true);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'solana',
        'sign',
        { message: text },
        solanaMessageRequest(text)
      );
      return projectSolanaOperation(op);
    });
  }

  async prepareTronTransfer(input: TronTransferInput): Promise<TronOperation> {
    const { idempotencyKey, transfer, maxQuotedFee, maxBurn } = normalizeTronTransfer(input);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.prepareTronTransferInternal(
          idempotencyKey,
          transfer,
          { maxQuotedFee, maxBurn },
          'review'
        )
      )
    );
  }

  async sendTronTransfer(
    input: TronTransferInput,
    onPrepared?: PreparedHook
  ): Promise<TronOperation> {
    const { idempotencyKey, transfer, maxQuotedFee, maxBurn } = normalizeTronTransfer(input);
    return this.core.config.executor.run(async () => {
      await this.prepareTronTransferInternal(
        idempotencyKey,
        transfer,
        { maxQuotedFee, maxBurn },
        'immediate'
      );
      return projectTronOperation(
        await this.tron.executeLocked(idempotencyKey, ['transfer'], { onPrepared })
      );
    });
  }

  async prepareTronCall(input: TronCallInput): Promise<TronOperation> {
    const { idempotencyKey, network, target, maxQuotedFee, maxBurn } = normalizeTronCall(input);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.prepareTronCallInternal(
          idempotencyKey,
          network,
          target,
          { maxQuotedFee, maxBurn },
          'review'
        )
      )
    );
  }

  async sendTronCall(input: TronCallInput, onPrepared?: PreparedHook): Promise<TronOperation> {
    const { idempotencyKey, network, target, maxQuotedFee, maxBurn } = normalizeTronCall(input);
    return this.core.config.executor.run(async () => {
      await this.prepareTronCallInternal(
        idempotencyKey,
        network,
        target,
        { maxQuotedFee, maxBurn },
        'immediate'
      );
      return projectTronOperation(
        await this.tron.executeLocked(idempotencyKey, ['call'], { onPrepared })
      );
    });
  }

  async signTronMessage(idempotencyKey: string, message: string): Promise<TronOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const text = requireMessage(message, true);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'tron',
        'sign',
        { message: text },
        tronMessageRequest(text)
      );
      return projectTronOperation(op);
    });
  }

  async signTronTypedData(
    idempotencyKey: string,
    network: TronNetwork,
    input: TypedDataInput
  ): Promise<TronOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const validNetwork = requireTronNetwork(network);
    const chainId = TRON_CHAIN_IDS[validNetwork];
    const { typedData, digest } = validateTronTypedData(input, chainId);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'tron',
        'signTypedData',
        { network: validNetwork, digest },
        tronTypedDataRequest(typedData),
        { network: validNetwork },
        async (wallet) => {
          assertNotSelfVerifying(typedData, tronToHex(wallet.address));
          await authorizeTypedData(this.core, {
            family: 'tron',
            chainId,
            network: validNetwork,
            walletAddress: wallet.address,
            idempotencyKey: id,
            digest,
            typedData
          });
        }
      );
      return projectTronOperation(op);
    });
  }

  private prepareSolanaTransferInternal(
    id: string,
    transfer: SolanaTransfer,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    return this.prepareChainLocked(
      id,
      'solana',
      'transfer',
      { ...transfer },
      { network: transfer.network, transfer },
      submissionMode,
      (wallet) => {
        if (transfer.to === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The recipient cannot be the sending wallet.');
        return {
          method: 'PrepareSolanaTransfer',
          params: {
            network: transfer.network,
            walletId: wallet.id,
            asset: transfer.asset === 'native' ? 'SOL' : transfer.asset,
            recipient: { address: transfer.to },
            amount: transfer.amount,
            mode: 'relayer'
          }
        };
      },
      (op) => {
        if (op.quote?.sponsored) return undefined;
        throw new WalletError(
          'SPONSORSHIP_REQUIRED',
          'This transfer is not sponsored. Enable the Solana fee payer for this project and network.',
          409
        );
      }
    );
  }

  private prepareTronTransferInternal(
    id: string,
    transfer: TronTransfer,
    limits: TronLimits,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    const { maxQuotedFee, maxBurn } = limits;
    return this.prepareChainLocked(
      id,
      'tron',
      'transfer',
      { ...transfer, maxQuotedFee, maxBurn },
      { network: transfer.network, transfer, ...storedTronLimits(limits) },
      submissionMode,
      (wallet) => {
        if (transfer.to === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The recipient cannot be the sending wallet.');
        if (transfer.asset === 'native')
          return {
            method: 'PrepareTronTransaction',
            params: {
              network: transfer.network,
              walletId: wallet.id,
              to: transfer.to,
              value: transfer.amount,
              mode: 'native',
              ...(maxBurn ? { maxBurn } : {})
            }
          };
        if (transfer.asset === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The token contract cannot be the wallet.');
        return {
          method: 'PrepareTronContractCall',
          params: {
            network: transfer.network,
            walletId: wallet.id,
            contract: transfer.asset,
            method: 'transfer',
            args: [
              { type: 'address', value: transfer.to },
              { type: 'uint256', value: transfer.amount }
            ],
            mode: 'native',
            ...(maxBurn ? { maxBurn } : {})
          }
        };
      },
      (op) => this.selectTronFee(op)
    );
  }

  private prepareTronCallInternal(
    id: string,
    network: TronNetwork,
    target: NormalizedTronCall,
    limits: TronLimits,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    const { maxQuotedFee, maxBurn } = limits;
    const to = target.call ? target.call.to : target.transaction.to;
    return this.prepareChainLocked(
      id,
      'tron',
      'call',
      { network, ...(target.call ?? target.transaction), maxQuotedFee, maxBurn },
      { network, ...target, ...storedTronLimits(limits) },
      submissionMode,
      (wallet) => {
        if (to === wallet.address)
          throw new WalletError('INVALID_CALL', 'Calls to the wallet itself are not allowed.');
        return target.call
          ? {
              method: 'PrepareTronContractCall',
              params: {
                network,
                walletId: wallet.id,
                contract: target.call.to,
                method: target.call.method,
                args: target.call.args,
                mode: 'native',
                ...(maxBurn ? { maxBurn } : {})
              }
            }
          : {
              method: 'PrepareTronTransaction',
              params: {
                network,
                walletId: wallet.id,
                ...target.transaction,
                mode: 'native',
                ...(maxBurn ? { maxBurn } : {})
              }
            };
      },
      (op) => this.selectTronFee(op)
    );
  }

  private selectTronFee(op: StoredChainOperation): FeeOption | undefined {
    const quote = op.quote!;
    if (op.maxBurn) {
      if (quote.maxBurn === undefined)
        throw new WalletError(
          'INVALID_RESPONSE',
          'WaaS did not confirm the maxBurn cap; nothing was sent.',
          502
        );
      if (BigInt(quote.maxBurn) > BigInt(op.maxBurn))
        throw new WalletError(
          'FEE_LIMIT_EXCEEDED',
          `The transaction can burn up to ${quote.maxBurn} sun, more than maxBurn.`,
          409
        );
    }
    if (quote.sponsored) return undefined;
    if (!op.maxQuotedFee)
      throw new WalletError(
        'SPONSORSHIP_REQUIRED',
        'Delegated resources do not cover this transaction. Delegate energy and bandwidth to the wallet, or set maxQuotedFee to pay in TRX.',
        409
      );
    const options = quote.feeOptions.filter(
      (option) => option.token.symbol === 'TRX' && option.token.type.toUpperCase() === 'NATIVE'
    );
    if (options.length !== 1 || options[0].value === '0')
      throw new WalletError('INVALID_RESPONSE', 'WaaS quoted no single TRX fee.', 502);
    if (BigInt(options[0].value) > BigInt(op.maxQuotedFee))
      throw new WalletError(
        'FEE_LIMIT_EXCEEDED',
        `The quoted fee of ${options[0].value} sun exceeds maxQuotedFee.`,
        409
      );
    return options[0];
  }

  private async prepareChainLocked(
    id: string,
    family: 'solana' | 'tron',
    kind: StoredChainOperation['kind'],
    input: Record<string, unknown>,
    stored: Partial<StoredChainOperation>,
    submissionMode: SubmissionMode,
    request: (wallet: RemoteWallet) => { method: string; params: Record<string, unknown> },
    selectFee: (op: StoredChainOperation) => FeeOption | undefined
  ): Promise<StoredChainOperation> {
    const { operation, hash } = await this.core.existingAny(
      id,
      kind,
      input,
      family,
      submissionMode
    );
    if (operation) return operation as StoredChainOperation;
    const state = await this.core.load();
    await this.core.ensure(state, [family]);
    const wallet = state.wallets[family]!;
    const { method, params } = request(wallet);
    const op: StoredChainOperation = {
      id,
      family,
      kind,
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      status: 'preparing',
      submissionMode,
      submitted: false,
      ...stored
    };
    return this[family].quote(op, state, { method, params }, (quoted) => {
      const fee = selectFee(quoted);
      if (!fee) return;
      quoted.fee = fee;
      quoted.feeIndex = quoted.quote!.feeOptions.indexOf(fee);
    });
  }

  private async signChainLocked(
    id: string,
    family: 'solana' | 'tron',
    kind: 'sign' | 'signTypedData',
    input: Record<string, unknown>,
    request: ChainSignRequest,
    stored: Partial<StoredChainOperation> = {},
    authorize?: (wallet: RemoteWallet) => Promise<void>
  ): Promise<StoredChainOperation> {
    const { operation, hash } = await this.core.existingAny(id, kind, input, family, 'review');
    if (operation) return operation as StoredChainOperation;
    const state = await this.core.load();
    await this.core.ensure(state, [family]);
    await authorize?.(state.wallets[family]!);
    const op: StoredChainOperation = {
      id,
      family,
      kind,
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      status: 'preparing',
      submissionMode: 'review',
      ...stored
    };
    return this[family].sign(op, () => requestChainSignature(this.core, state, family, request));
  }
}
