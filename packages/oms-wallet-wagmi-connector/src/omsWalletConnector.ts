import type { Address } from 'viem';

import { createConnector } from '@wagmi/core';
import { getAddress, isAddress, numberToHex, SwitchChainError } from 'viem';

import { Networks } from '@polygonlabs/oms-wallet';

import type { ProviderListeners } from './provider.js';
import type {
  MaybePromise,
  OMSWalletLike,
  OMSWalletConnectorParameters,
  OMSWalletNetwork
} from './types.js';

import { OMSWalletProvider, OMSWalletProviderRpcError } from './provider.js';

omsWalletConnector.type = 'omsWallet' as const;

const supportedNetworks = Object.values(Networks);

type OMSWalletConnectorStorageItemMap = Record<`${string}.manuallyDisconnected`, boolean>;

export function omsWalletConnector(parameters: OMSWalletConnectorParameters) {
  let chainId: number | undefined;
  let provider: OMSWalletProvider | undefined;
  const sessionListeners: ProviderListeners = new Map();
  /**
   * Set exactly while this connector is connected: stops following the session, and the account last
   * reported to wagmi.
   */
  let following: { stop: () => void; account?: Address } | undefined;
  let manuallyDisconnected = false;
  let manuallyDisconnectedVersion = 0;
  const connectorId = parameters.id ?? 'omsWallet';
  const manuallyDisconnectedStorageKey =
    `${connectorId}.manuallyDisconnected` as keyof OMSWalletConnectorStorageItemMap;

  const resolveOmsWallet = async (): Promise<OMSWalletLike> =>
    typeof parameters.omsWallet === 'function'
      ? await (parameters.omsWallet as () => MaybePromise<OMSWalletLike>)()
      : parameters.omsWallet;

  const configuredNetworks = (): readonly OMSWalletNetwork[] =>
    parameters.networks ?? supportedNetworks;

  return createConnector<
    OMSWalletProvider,
    Record<string, unknown>,
    OMSWalletConnectorStorageItemMap
  >((config) => {
    const isManuallyDisconnected = async (): Promise<boolean> => {
      const readVersion = manuallyDisconnectedVersion;
      const storedValue = await config.storage?.getItem(manuallyDisconnectedStorageKey, null);
      if (
        readVersion === manuallyDisconnectedVersion &&
        storedValue !== null &&
        storedValue !== undefined
      ) {
        manuallyDisconnected = storedValue;
      }
      return manuallyDisconnected;
    };
    const setManuallyDisconnected = async (nextValue: boolean): Promise<void> => {
      manuallyDisconnectedVersion += 1;
      manuallyDisconnected = nextValue;
      if (nextValue) {
        await config.storage?.setItem(manuallyDisconnectedStorageKey, true);
      } else {
        await config.storage?.removeItem(manuallyDisconnectedStorageKey);
      }
    };
    const defaultChainId = () => chainId ?? config.chains[0].id;
    const syncChainId = (nextChainId: number): void => {
      chainId = nextChainId;
      config.emitter.emit('change', { chainId: nextChainId });
    };
    const chainById = (nextChainId: number) =>
      config.chains.find((candidate) => candidate.id === nextChainId);
    const requireConfiguredChain = (nextChainId: number) => {
      const chain = chainById(nextChainId);
      if (!chain) {
        throw new SwitchChainError(new Error(`Chain ${nextChainId} is not configured in wagmi.`));
      }
      return chain;
    };
    const requireOmsNetwork = (nextChainId: number, networks: readonly OMSWalletNetwork[]) => {
      if (!networks.some((network) => network.id === nextChainId)) {
        throw new SwitchChainError(new Error(`OMS does not support chain ${nextChainId}.`));
      }
    };
    /** The wagmi chain for `nextChainId`, if wagmi configures it and OMS supports it. */
    const requireUsableChain = (nextChainId: number) => {
      const chain = requireConfiguredChain(nextChainId);
      requireOmsNetwork(nextChainId, configuredNetworks());
      return chain;
    };
    const resolveInitialChainId = (networks: readonly OMSWalletNetwork[]): number => {
      if (parameters.initialChainId !== undefined) {
        requireConfiguredChain(parameters.initialChainId);
        requireOmsNetwork(parameters.initialChainId, networks);
        return parameters.initialChainId;
      }

      const firstSupportedChain = config.chains.find((candidate) =>
        networks.some((network) => network.id === candidate.id)
      );
      if (!firstSupportedChain) {
        throw new SwitchChainError(new Error('No wagmi chain is supported by OMS.'));
      }
      return firstSupportedChain.id;
    };

    const sessionAccounts = async (): Promise<readonly Address[]> => {
      const activeWallet = (await resolveOmsWallet()).wallet.activeWallet;
      if (!activeWallet) {
        return [];
      }
      if (activeWallet.type !== 'ethereum' || !isAddress(activeWallet.address)) {
        throw new OMSWalletProviderRpcError(
          4100,
          'The active OMS wallet is not an Ethereum wallet.'
        );
      }
      return [getAddress(activeWallet.address)];
    };

    /** The accounts a connected app sees: none once it disconnected. */
    const accounts = async (): Promise<readonly Address[]> =>
      (await isManuallyDisconnected()) ? [] : sessionAccounts();

    const unfollowSession = (): void => {
      following?.stop();
      following = undefined;
    };

    /**
     * Follows the OMS Wallet session while connected. Only the wallet after the change matters: a
     * session without an Ethereum wallet (signed out, expired, or switched to Solana or Tron)
     * disconnects, and another Ethereum wallet changes the account.
     */
    const followSession = (omsWallet: OMSWalletLike): void => {
      following ??= {
        stop: omsWallet.wallet.onSessionChange(({ activeWallet }) => {
          if (activeWallet?.type === 'ethereum' && isAddress(activeWallet.address)) {
            const address = getAddress(activeWallet.address);
            if (address === following?.account) return;
            if (following) following.account = address;
            sharedProvider().emit('accountsChanged', [address]);
            connector.onAccountsChanged([address]);
            return;
          }
          unfollowSession();
          sharedProvider().emit('accountsChanged', []);
          sharedProvider().emit(
            'disconnect',
            new OMSWalletProviderRpcError(4900, 'The OMS Wallet session ended.')
          );
          connector.onDisconnect();
        })
      };
    };

    const connectWallet = async (
      connectParameters: { isReconnecting?: boolean } = {}
    ): Promise<readonly Address[]> => {
      chainId ??= resolveInitialChainId(configuredNetworks());
      const omsWallet = await resolveOmsWallet();
      // Following before reading the account means no session change is missed in between.
      followSession(omsWallet);
      try {
        // Cleared only when there is a wallet to connect, so a failed connect changes nothing.
        if (!connectParameters.isReconnecting && (await sessionAccounts()).length) {
          await setManuallyDisconnected(false);
        }
        const nextAccounts = await accounts();
        if (!nextAccounts.length) {
          throw new OMSWalletProviderRpcError(
            4100,
            'No active OMS Wallet session. Sign in first with wallet.startEmailAuth or wallet.signInAsGuest, then connect through wagmi.'
          );
        }
        if (following) following.account = nextAccounts[0];
        sharedProvider().emit('accountsChanged', nextAccounts);
        return nextAccounts;
      } catch (error) {
        unfollowSession();
        throw error;
      }
    };

    const disconnectWallet = async (): Promise<void> => {
      await setManuallyDisconnected(true);
      sharedProvider().emit('accountsChanged', []);
    };

    const createProvider = (
      getProviderChainId: () => number,
      setProviderChainId: (nextChainId: number) => void = syncChainId
    ): OMSWalletProvider =>
      new OMSWalletProvider(parameters, {
        getOmsWallet: resolveOmsWallet,
        getChainId: getProviderChainId,
        syncChainId: setProviderChainId,
        getNetworks: configuredNetworks,
        isChainConfigured: (nextChainId) => Boolean(chainById(nextChainId)),
        connectWallet,
        accounts,
        sessionListeners
      });

    const sharedProvider = (): OMSWalletProvider => (provider ??= createProvider(defaultChainId));

    const connector = {
      id: connectorId,
      name: parameters.name ?? 'OMS Wallet',
      icon: parameters.icon,
      type: omsWalletConnector.type,
      async setup() {
        await resolveOmsWallet();
        try {
          chainId ??= resolveInitialChainId(configuredNetworks());
        } catch {
          // `setup` runs outside the user's connect call in wagmi, so defer validation
          // errors until `connect` where consumers can catch them normally.
        }
        // The session is followed from `connect` on, so a config that never connects, or is
        // dropped without disconnecting, leaves no listener on the shared wallet.
      },
      async connect<withCapabilities extends boolean = false>({
        chainId: requestedChainId,
        isReconnecting,
        withCapabilities
      }: {
        chainId?: number;
        isReconnecting?: boolean;
        withCapabilities?: withCapabilities | boolean;
      } = {}) {
        const switchTo = requestedChainId !== chainId ? requestedChainId : undefined;
        // Checked before connecting, so a refused chain leaves the connector as it was.
        if (switchTo) requireUsableChain(switchTo);
        const nextAccounts = await connectWallet({ isReconnecting });
        if (switchTo) await connector.switchChain({ chainId: switchTo });
        const nextChainId = chainId ?? requestedChainId ?? config.chains[0].id;
        return {
          accounts: (withCapabilities
            ? nextAccounts.map((address) => ({ address, capabilities: {} }))
            : nextAccounts) as withCapabilities extends true
            ? readonly { address: Address; capabilities: Record<string, unknown> }[]
            : readonly Address[],
          chainId: nextChainId
        };
      },
      async disconnect() {
        unfollowSession();
        await disconnectWallet();
      },
      async getAccounts() {
        const nextAccounts = await accounts();
        if (!nextAccounts.length) {
          throw new Error('Connector not connected.');
        }
        return nextAccounts;
      },
      async getChainId() {
        return defaultChainId();
      },
      async getProvider({ chainId: scopedChainId }: { chainId?: number } = {}) {
        if (scopedChainId !== undefined && scopedChainId !== defaultChainId()) {
          let ownChainId = scopedChainId;
          return createProvider(
            () => ownChainId,
            (nextChainId) => {
              ownChainId = nextChainId;
              syncChainId(nextChainId);
            }
          );
        }
        return sharedProvider();
      },
      async isAuthorized() {
        if (await isManuallyDisconnected()) return false;
        // Only an Ethereum active wallet can connect, as `getAccounts` requires.
        const activeWallet = (await resolveOmsWallet()).wallet.activeWallet;
        return activeWallet?.type === 'ethereum' && isAddress(activeWallet.address);
      },
      async switchChain({
        chainId: requestedChainId
      }: {
        chainId: number;
        addEthereumChainParameter?: unknown;
      }) {
        const chain = requireUsableChain(requestedChainId);
        syncChainId(requestedChainId);
        provider?.emit('chainChanged', numberToHex(requestedChainId));
        return chain;
      },
      onAccountsChanged(nextAccounts: string[]) {
        if (!nextAccounts.length) {
          connector.onDisconnect();
          return;
        }
        config.emitter.emit('change', {
          accounts: nextAccounts.map((account) => getAddress(account))
        });
      },
      onChainChanged(nextChainId: string) {
        const parsedChainId = Number(nextChainId);
        if (!Number.isSafeInteger(parsedChainId) || parsedChainId <= 0) {
          return;
        }
        chainId = parsedChainId;
        config.emitter.emit('change', { chainId: parsedChainId });
      },
      onDisconnect() {
        // Storage failing must not keep wagmi connected; the in-memory flag is already set.
        void setManuallyDisconnected(true).catch(() => {});
        config.emitter.emit('disconnect');
      }
    };

    return connector;
  });
}

export type OMSWalletConnector = ReturnType<typeof omsWalletConnector>;
