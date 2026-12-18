import { createHash } from 'node:crypto';

import { vi } from 'vitest';

import { jsonResponse, waasErrorResponse } from './helpers.js';

type WaasError = NonNullable<Parameters<typeof waasErrorResponse>[0]>;
type Body = Record<string, any>;
type Identity = { type: string; iss?: string; sub: string };

export type FakeWaasRequest = { method: string; body: Body; credentialId: string | undefined };

/** Answers `method` instead of the fake; return undefined to let the fake answer. */
export type FakeWaasOverride = (
  request: FakeWaasRequest
) => Response | Promise<Response> | undefined;

type Wallet = {
  id: string;
  networkFamily: string;
  keyOrigin: string;
  address: string;
  type?: string;
};
type Owner = { identity: Identity; email?: string; linkedAt: string };
type Credential = {
  credentialId: string;
  identity: Identity;
  email?: string;
  expiresAt: string;
  revoked?: boolean;
};
type Commitment = {
  identityType: string;
  authMode: string;
  purpose: string;
  challenge: string;
  email?: string;
  callerKeyHash?: string;
  iss?: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function identityKey(identity: Identity): string {
  return `${identity.type}|${identity.iss ?? ''}|${identity.sub}`;
}

function sha256Hex(value: string): string {
  return '0x' + createHash('sha256').update(value).digest('hex');
}

function decodeJwtPayload(token: string): Body {
  const payload = token.split('.')[1];
  if (!payload) throw new Error('not a JWT');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Body;
}

/**
 * An in-memory WaaS that keeps the server's auth rules: an email OTP answer is
 * sha256(challenge + code) base64url; a guest signs in with CommitVerifier and CompleteAuth on its
 * own device key and an empty answer; a caller reaches only wallets its identity owns; device
 * callers cannot unlink; nobody unlinks their own identity; a revoked or expired credential is
 * refused. `install` routes the global `fetch` to it.
 */
export class FakeWaas {
  readonly requests: FakeWaasRequest[] = [];
  /** The OTP last sent to each email. */
  readonly sentCodes = new Map<string, string>();
  /** Credential lifetime from sign-in, in ms. */
  credentialLifetimeMs = 180 * DAY_MS;
  /** Wallets per page of `CompleteAuth` and `ListWallets`; unlimited by default. */
  walletPageSize = Infinity;

  private readonly stepUpRequired = new Set<string>();
  private readonly wallets = new Map<string, Wallet>();
  private readonly owners = new Map<string, Owner[]>();
  private readonly credentials = new Map<string, Credential>();
  private readonly commitments = new Map<string, Commitment>();
  private readonly overrides = new Map<string, FakeWaasOverride[]>();
  private counter = 0;

  /** Routes the global `fetch` to this fake and returns the mock. */
  install(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      this.handle(input.toString(), init)
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  /** The methods requested so far, in order. */
  methods(): string[] {
    return this.requests.map((request) => request.method);
  }

  /** Requests of `method` so far. */
  requestsOf(method: string): FakeWaasRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  /** Answers `method` with `override` until it is removed, ahead of the fake's own rules. */
  on(method: string, override: FakeWaasOverride): void {
    const list = this.overrides.get(method) ?? [];
    list.push(override);
    this.overrides.set(method, list);
  }

  /** Fails the next `times` requests of `method` with the WaaS error `name`. */
  fail(method: string, name: WaasError, times = 1): void {
    let left = times;
    this.on(method, () => {
      if (left <= 0) return undefined;
      left -= 1;
      return waasErrorResponse(name);
    });
  }

  /** Adds a wallet owned by `identity`. */
  addWallet(identity: Identity, wallet: Partial<Wallet> = {}, email?: string): Wallet {
    this.counter += 1;
    const created: Wallet = {
      id: wallet.id ?? `wallet-${this.counter}`,
      networkFamily: wallet.networkFamily ?? 'evm',
      keyOrigin: wallet.keyOrigin ?? 'enclave',
      address: wallet.address ?? '0x' + this.counter.toString(16).padStart(40, '0'),
      ...(wallet.type ? { type: wallet.type } : {})
    };
    this.wallets.set(created.id, created);
    this.owners.set(created.id, [{ identity, email, linkedAt: new Date().toISOString() }]);
    return created;
  }

  /** The identity of an email address. */
  emailIdentity(email: string): Identity {
    return { type: 'email', sub: email.toLowerCase() };
  }

  /** The identities that can reach `walletId`. */
  ownersOf(walletId: string): Identity[] {
    return (this.owners.get(walletId) ?? []).map((owner) => owner.identity);
  }

  /** The credential WaaS holds for a signer's credential ID (its public key). */
  credentialOf(signerCredentialId: string): Credential | undefined {
    return this.credentials.get(sha256Hex(signerCredentialId));
  }

  /** Makes a signer's next link or unlink need a fresh sign-in (`StepUpRequired`). */
  requireStepUp(signerCredentialId: string): void {
    this.stepUpRequired.add(sha256Hex(signerCredentialId));
  }

  /** Expires the credential of a signer's credential ID now. */
  expireCredential(signerCredentialId: string): void {
    const credential = this.credentialOf(signerCredentialId);
    if (credential) credential.expiresAt = new Date(Date.now() - 1000).toISOString();
  }

  private async handle(url: string, init?: RequestInit): Promise<Response> {
    const method = url.split('/').pop()!;
    const body = init?.body ? (JSON.parse(init.body as string) as Body) : {};
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const credentialId = /cred="([^"]+)"/.exec(headers.get('OMS-Wallet-Signature') ?? '')?.[1];
    const request = { method, body, credentialId };
    this.requests.push(request);
    for (const override of this.overrides.get(method) ?? []) {
      const answered = override(request);
      if (answered) return answered;
    }
    return this.answer(request);
  }

  private answer({ method, body, credentialId }: FakeWaasRequest): Response {
    const keyHash = credentialId ? sha256Hex(credentialId) : undefined;
    switch (method) {
      case 'CommitVerifier':
        return this.commitVerifier(body, keyHash);
      case 'CompleteAuth':
        return this.completeAuth(body, keyHash);
    }
    const caller = keyHash ? this.credentials.get(keyHash) : undefined;
    if (!caller || caller.revoked) return waasErrorResponse('KeyNotFound');
    if (Date.parse(caller.expiresAt) <= Date.now()) return waasErrorResponse('KeyExpired');

    switch (method) {
      case 'GetCredential':
        return jsonResponse({ credential: this.credentialInfo(caller, true) });
      case 'ListWallets':
        return jsonResponse(this.walletPage(caller.identity, body.page?.cursor));
      case 'CreateWallet': {
        const wallet = this.addWallet(caller.identity, { type: body.type }, caller.email);
        return jsonResponse({ wallet });
      }
      case 'UseWallet': {
        const wallet = this.reachable(caller, body.walletId);
        return wallet ? jsonResponse({ wallet }) : waasErrorResponse('AccountNotFound');
      }
      case 'ClaimWallet': {
        const wallet = this.reachable(caller, body.walletId);
        return wallet ? jsonResponse({ wallet }) : waasErrorResponse('Unauthorized');
      }
      case 'SignMessage':
      case 'SignTypedData':
        return this.reachable(caller, body.walletId)
          ? jsonResponse({ signature: '0x' + 'ab'.repeat(65) })
          : waasErrorResponse('Unauthorized');
      case 'ListAccounts': {
        if (!this.reachable(caller, body.walletId)) return waasErrorResponse('Unauthorized');
        const accounts = (this.owners.get(body.walletId) ?? []).map((owner) => ({
          identity: owner.identity,
          walletId: body.walletId,
          ...(owner.email ? { email: owner.email } : {}),
          linkedAt: owner.linkedAt,
          isCaller: identityKey(owner.identity) === identityKey(caller.identity)
        }));
        return jsonResponse({ accounts });
      }
      case 'LinkAccount':
      case 'LinkAndSwitchAccount':
        return this.link(method, body, caller);
      case 'UnlinkAccount':
        return this.unlink(body, caller);
      case 'RevokeAccess': {
        if (!this.reachable(caller, body.walletId)) return waasErrorResponse('Unauthorized');
        if (body.sessionId === undefined) {
          const target = this.credentials.get(body.targetCredentialId);
          if (!target) return waasErrorResponse('KeyNotFound');
          target.revoked = true;
        }
        return jsonResponse({ ok: true });
      }
      case 'RevokeCredential': {
        caller.revoked = true;
        return jsonResponse({ ok: true });
      }
      default:
        throw new Error(`FakeWaas has no answer for ${method}`);
    }
  }

  private commitVerifier(body: Body, keyHash: string | undefined): Response {
    this.counter += 1;
    const verifier = `verifier-${this.counter}`;
    const commitment: Commitment = {
      identityType: body.identityType,
      authMode: body.authMode,
      purpose: body.purpose ?? 'authenticate',
      challenge: `challenge-${this.counter}`,
      iss: body.metadata?.iss
    };
    if (body.identityType === 'device') {
      if (body.authMode !== 'device' || !keyHash) return waasErrorResponse('InvalidRequest');
      // The device verifier is the key itself: there is nothing to answer.
      this.commitments.set(keyHash, { ...commitment, challenge: '', callerKeyHash: keyHash });
      return jsonResponse({ verifier: keyHash, challenge: '' });
    }
    if (body.identityType === 'email') {
      const email = String(body.handle ?? '').toLowerCase();
      if (!email) return waasErrorResponse('InvalidRequest');
      this.sentCodes.set(email, String(100000 + this.counter).slice(-6));
      commitment.email = email;
    }
    this.commitments.set(verifier, commitment);
    return jsonResponse({ verifier, challenge: commitment.challenge });
  }

  /** The identity a commitment's answer proves, or the WaaS error for a wrong answer. */
  private verify(
    body: Body,
    keyHash: string | undefined
  ): { identity: Identity; email?: string; commitment: Commitment } | WaasError {
    const commitment = this.commitments.get(body.verifier);
    if (!commitment || commitment.identityType !== body.identityType) return 'InvalidRequest';
    if (commitment.identityType === 'device') {
      if (body.answer !== '' || commitment.callerKeyHash !== keyHash) return 'InvalidRequest';
      this.commitments.delete(body.verifier);
      return { identity: { type: 'device', sub: keyHash! }, commitment };
    }
    if (commitment.identityType === 'email') {
      const code = this.sentCodes.get(commitment.email!);
      const expected = createHash('sha256')
        .update(commitment.challenge + code)
        .digest('base64url');
      if (body.answer !== expected) return 'InvalidRequest';
      this.commitments.delete(body.verifier);
      return {
        identity: this.emailIdentity(commitment.email!),
        email: commitment.email,
        commitment
      };
    }
    this.commitments.delete(body.verifier);
    if (commitment.authMode === 'id-token') {
      const claims = decodeJwtPayload(body.answer);
      return {
        identity: { type: commitment.identityType, iss: claims.iss, sub: claims.sub },
        email: claims.email,
        commitment
      };
    }
    // An authorization code names its subject directly.
    return {
      identity: { type: commitment.identityType, iss: commitment.iss, sub: body.answer },
      commitment
    };
  }

  private completeAuth(body: Body, keyHash: string | undefined): Response {
    if (!keyHash) return waasErrorResponse('InvalidRequest');
    const proof = this.verify(body, keyHash);
    if (typeof proof === 'string') return waasErrorResponse(proof);
    if (proof.commitment.purpose === 'link') return waasErrorResponse('InvalidRequest');
    const credential = this.bind(keyHash, proof.identity, proof.email, body.lifetime);
    return jsonResponse({
      identity: proof.identity,
      ...this.walletPage(proof.identity),
      ...(proof.email ? { email: proof.email } : {}),
      credential: this.credentialInfo(credential, true)
    });
  }

  private link(method: string, body: Body, caller: Credential): Response {
    if (this.stepUpRequired.has(caller.credentialId)) return waasErrorResponse('StepUpRequired');
    const walletIds: string[] = body.walletIds ?? [];
    if (walletIds.some((walletId) => !this.reachable(caller, walletId))) {
      return waasErrorResponse('Unauthorized');
    }
    const proof = this.verify(body, caller.credentialId);
    if (typeof proof === 'string') return waasErrorResponse(proof);
    if (proof.commitment.purpose !== 'link') return waasErrorResponse('InvalidRequest');
    for (const walletId of walletIds) {
      const owners = this.owners.get(walletId)!;
      if (!owners.some((owner) => identityKey(owner.identity) === identityKey(proof.identity))) {
        owners.push({
          identity: proof.identity,
          email: proof.email,
          linkedAt: new Date().toISOString()
        });
      }
    }
    if (method === 'LinkAccount') return jsonResponse({ ok: true });
    // The caller's key now signs in as the linked identity.
    const credential = this.bind(caller.credentialId, proof.identity, proof.email, body.lifetime);
    return jsonResponse({
      identity: proof.identity,
      wallets: this.walletsOf(proof.identity),
      ...(proof.email ? { email: proof.email } : {}),
      credential: this.credentialInfo(credential, true)
    });
  }

  private unlink(body: Body, caller: Credential): Response {
    if (this.stepUpRequired.has(caller.credentialId)) return waasErrorResponse('StepUpRequired');
    if (!this.reachable(caller, body.walletId)) return waasErrorResponse('Unauthorized');
    if (caller.identity.type === 'device') return waasErrorResponse('InvalidRequest');
    if (identityKey(body.identity) === identityKey(caller.identity)) {
      return waasErrorResponse('InvalidRequest');
    }
    const owners = this.owners.get(body.walletId)!;
    const index = owners.findIndex(
      (owner) => identityKey(owner.identity) === identityKey(body.identity)
    );
    if (index < 0) return waasErrorResponse('InvalidRequest');
    owners.splice(index, 1);
    return jsonResponse({ ok: true });
  }

  private bind(
    keyHash: string,
    identity: Identity,
    email: string | undefined,
    lifetimeSeconds: number | undefined
  ): Credential {
    const lifetimeMs = lifetimeSeconds ? lifetimeSeconds * 1000 : this.credentialLifetimeMs;
    const credential: Credential = {
      credentialId: keyHash,
      identity,
      email,
      expiresAt: new Date(Date.now() + lifetimeMs).toISOString()
    };
    this.credentials.set(keyHash, credential);
    this.stepUpRequired.delete(keyHash);
    return credential;
  }

  private walletPage(identity: Identity, cursor?: string) {
    const all = this.walletsOf(identity);
    const start = cursor ? Number(cursor) : 0;
    const end = start + this.walletPageSize;
    return {
      wallets: all.slice(start, end),
      page: end < all.length ? { cursor: String(end) } : {}
    };
  }

  private walletsOf(identity: Identity): Wallet[] {
    return [...this.wallets.values()].filter((wallet) =>
      this.ownersOf(wallet.id).some((owner) => identityKey(owner) === identityKey(identity))
    );
  }

  private reachable(caller: Credential, walletId: string): Wallet | undefined {
    return this.walletsOf(caller.identity).find((wallet) => wallet.id === walletId);
  }

  private credentialInfo(credential: Credential, isCaller: boolean) {
    return {
      type: 'direct',
      credentialId: credential.credentialId,
      expiresAt: credential.expiresAt,
      isCaller,
      identity: credential.identity
    };
  }
}
