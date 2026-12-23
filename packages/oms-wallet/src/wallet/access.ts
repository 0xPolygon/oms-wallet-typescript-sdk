import type { ListAccessRequest } from '../generated/waas.gen.js';
import type { Network } from '../networks.js';
import type {
  AccessGrant,
  AccessGrantPage,
  AuthorizedRemoteAccess,
  AuthorizeRemoteAccessParams,
  ListAccessPageParams,
  ListAccessParams,
  RemoteAccessSession,
  RemoteCredentialMetadata,
  RevokeAccessParams,
  SmartSessionGrantUsage
} from '../types/accessGrant.js';
import type { LinkedAccount, UnlinkAccountParams } from '../types/accounts.js';
import type { GetIdTokenParams } from '../wallet.js';
import type { WaasApi } from './api.js';
import type { WalletCalls } from './calls.js';
import type { Sessions } from './sessions.js';
import type { Session } from './state.js';

import { OMSWalletValidationError, unconfirmedUnlessRefused } from '../errors.js';
import { CredentialType } from '../generated/waas.gen.js';
import { WalletOperation } from '../operations.js';
import { WalletType } from '../types/waas.js';
import {
  fromGeneratedRemoteAccessSession,
  fromGeneratedSmartSessionGrantUsages,
  toGeneratedSmartSessionGrant
} from '../utils/accessGrant.js';
import { fromGeneratedAccount, toGeneratedIdentity } from '../utils/accounts.js';
import { invalidResponseError, requireList } from '../utils/invalidResponse.js';
import { requireNetworkId } from '../utils/requireInput.js';
import {
  fromGeneratedAccessGrant,
  fromGeneratedRemoteCredentialMetadata
} from '../utils/walletResponse.js';
import { jsonCopy } from './calls.js';

/**
 * Who can use the active wallet (linked accounts, its own credentials and remote access), and the
 * ID token that proves who is signed in.
 */
export class Access {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly calls: WalletCalls,
    private readonly projectId: string
  ) {}

  listAccounts(): Promise<LinkedAccount[]> {
    const operation = WalletOperation.listAccounts;
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      const walletId = at.wallet!.id;
      const accounts: LinkedAccount[] = [];
      let cursor: string | undefined;
      do {
        const response = await this.api.waas(at).listAccounts({
          walletId,
          ...(cursor ? { page: { cursor } } : {})
        });
        await this.calls.requireStill(at, walletId, operation);
        if (!Array.isArray(response.accounts)) {
          throw invalidResponseError('ListAccounts response is missing accounts');
        }
        accounts.push(...response.accounts.map(fromGeneratedAccount));
        cursor = response.page?.cursor || undefined;
      } while (cursor);
      return accounts;
    });
  }

  unlinkAccount(params: UnlinkAccountParams): Promise<void> {
    return this.calls.run(WalletOperation.unlinkAccount, undefined, () => {
      const identity = toGeneratedIdentity(params.identity);
      return async ({ waas, walletId }) => {
        await waas.unlinkAccount({ walletId, identity });
      };
    });
  }

  getIdToken(params: GetIdTokenParams): Promise<string> {
    return this.calls.run(WalletOperation.getIdToken, undefined, () => {
      const fields = {
        ttlSeconds: params.ttlSeconds,
        customClaims: jsonCopy(params.customClaims, 'customClaims')
      };
      return async ({ waas, walletId }) => (await waas.getIDToken({ ...fields, walletId })).idToken;
    });
  }

  inspectRemoteCredential(params: { credentialId: string }): Promise<RemoteCredentialMetadata> {
    return this.sessions.run(WalletOperation.inspectRemoteCredential, async () => {
      const response = await this.api.public.inspectCredential({
        scope: this.projectId,
        credentialId: params.credentialId
      });
      return fromGeneratedRemoteCredentialMetadata(response.metadata);
    });
  }

  authorizeRemoteAccess(params: AuthorizeRemoteAccessParams): Promise<AuthorizedRemoteAccess> {
    const operation = WalletOperation.authorizeRemoteAccess;
    return this.calls.run(operation, WalletType.Ethereum, () => {
      const fields = {
        credentialId: params.credentialId,
        grants: { entries: jsonCopy(params.grants.map(toGeneratedSmartSessionGrant), 'grants') },
        expiry: params.expiresAt,
        chainId: requireNetworkId(params.network).toString(),
        sessionId: params.sessionId
      };
      return async ({ at, waas, walletId }) => {
        const authorized = await unconfirmedUnlessRefused(
          operation,
          'WaaS may have authorized the access. Before trying again, call listAccess and revoke the entry you do not recognise.',
          async (signal) => {
            const response = await waas.authorizeRemoteAccess(
              { ...fields, walletId },
              undefined,
              signal
            );
            if (typeof response.sessionId !== 'string' || !response.expiry) {
              throw invalidResponseError('AuthorizeRemoteAccess response names no access');
            }
            return { walletId, sessionId: response.sessionId, expiresAt: response.expiry };
          }
        );
        await this.calls.requireStill(at, walletId, operation);
        return authorized;
      };
    });
  }

  listAccess(params: ListAccessParams): Promise<AccessGrant[]> {
    return this.sessions.run(WalletOperation.listAccess, async () => {
      const grants: AccessGrant[] = [];
      for await (const page of this.pages(params, WalletOperation.listAccess)) {
        grants.push(...page.grants);
      }
      return grants;
    });
  }

  listAccessPage(params: ListAccessPageParams): Promise<AccessGrantPage> {
    const operation = WalletOperation.listAccessPage;
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      return this.page(at, at.wallet!.id, params, params.cursor || undefined, operation);
    });
  }

  async *listAccessPages(params: ListAccessParams): AsyncIterable<AccessGrantPage> {
    const at = this.sessions.current;
    try {
      yield* this.pages(params, WalletOperation.listAccessPages);
    } catch (error) {
      throw await this.sessions.operationError(error, WalletOperation.listAccessPages, at);
    }
  }

  getRemoteAccessSession(params: { sessionId: string }): Promise<RemoteAccessSession> {
    const operation = WalletOperation.getRemoteAccessSession;
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = at.wallet!.id;
      const response = await this.api.waas(at).getSession({ sessionId: params.sessionId });
      await this.calls.requireStill(at, walletId, operation);
      const session = fromGeneratedRemoteAccessSession(response.session);
      if (session.walletId !== walletId) {
        throw new Error('Session does not belong to the active wallet');
      }
      return session;
    });
  }

  getRemoteAccessSessionUsage(params: {
    sessionId: string;
    network: Network;
  }): Promise<SmartSessionGrantUsage[]> {
    const operation = WalletOperation.getRemoteAccessSessionUsage;
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = at.wallet!.id;
      const response = await this.api.waas(at).getSessionUsage({
        sessionId: params.sessionId,
        network: requireNetworkId(params.network).toString()
      });
      await this.calls.requireStill(at, walletId, operation);
      return fromGeneratedSmartSessionGrantUsages(response.entries);
    });
  }

  revokeAccess(params: RevokeAccessParams): Promise<void> {
    const operation = WalletOperation.revokeAccess;
    return this.calls.run(operation, undefined, () => {
      const { credentialId, sessionId } = params;
      return async ({ at, waas, walletId }) => {
        // A guest wallet's only direct binding is the guest key's own; revoking it loses the wallet.
        if (at.signIn.auth.type === 'guest' && sessionId === undefined) {
          throw new OMSWalletValidationError({
            operation,
            message:
              'A guest cannot revoke its own access: the guest wallet would be lost. Use signOut to keep it or deleteGuestAccount to discard it.'
          });
        }
        await waas.revokeAccess({ targetCredentialId: credentialId, walletId, sessionId });
      };
    });
  }

  private async *pages(
    params: ListAccessParams,
    operation: WalletOperation
  ): AsyncIterable<AccessGrantPage> {
    const at = await this.sessions.require(operation);
    const walletId = at.wallet!.id;

    let cursor: string | undefined;
    do {
      const page = await this.page(at, walletId, params, cursor, operation);
      cursor = page.page?.cursor;
      yield page;
    } while (cursor);
  }

  private async page(
    at: Session,
    walletId: string,
    { pageSize, type }: ListAccessParams,
    cursor: string | undefined,
    operation: WalletOperation
  ): Promise<AccessGrantPage> {
    await this.calls.requireStill(at, walletId, operation);
    const request: ListAccessRequest = {
      walletId,
      page:
        pageSize === undefined && cursor === undefined ? undefined : { limit: pageSize, cursor },
      type:
        type === undefined
          ? undefined
          : type === 'direct'
            ? CredentialType.Direct
            : CredentialType.Remote
    };
    const response = await this.api.waas(at).listAccess(request);
    await this.calls.requireStill(at, walletId, operation);

    const grants = requireList(response.credentials, 'credentials').map(fromGeneratedAccessGrant);
    const limit = response.page?.limit;
    const nextCursor = response.page?.cursor || undefined;
    if (limit === undefined && nextCursor === undefined) return { grants };
    return {
      grants,
      page: {
        ...(limit === undefined ? {} : { limit }),
        ...(nextCursor === undefined ? {} : { cursor: nextCursor })
      }
    };
  }
}
