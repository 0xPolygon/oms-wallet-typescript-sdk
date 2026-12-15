import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  DEFAULT_SESSION_LIFETIME_SECONDS,
  Networks,
  WalletType,
  WalletImportCipherSuite,
  OmsRelayOidcProviders,
  xOAuthProvider,
  type FeeOptionSelection,
  type FeeOptionWithBalance,
  type AccessGrant,
  type LinkedAccount,
  type Network,
  type OMSWalletExpiredSession,
  type WalletAccount,
  type PendingWalletSelection,
  type WalletActivationResult,
  isOMSWalletError
} from '@polygonlabs/oms-wallet';
import './styles.css';
import {
  EmailCodeForm,
  EmailLoginForm,
  FeeOptionsPanel,
  OidcButtons,
  SessionExpiredDialog,
  SessionOptions,
  WalletSelectionPanel
} from '../../shared/example-components';
import {
  formatCount,
  formatOidcProvider,
  formatSessionAuth,
  formatSessionExpiry,
  formatWalletType,
  hasOidcCallbackParams,
  isPendingWalletSelection,
  sameAddress,
  type OidcRedirectProvider
} from '../../shared/example-utils';
import { useOMSWalletSession } from '../../shared/use-oms-wallet-session';
import { useSessionPreferences } from '../../shared/use-session-preferences';
import {
  DEMO_ENVIRONMENTS,
  SELECTED_DEMO_ENVIRONMENT,
  X_CLIENT_ID,
  selectDemoEnvironment,
  type DemoEnvironmentId
} from './config';
import { omsWallet } from './omsWallet';
import { WalletKitDollarExample } from './WalletKitDollarExample';
import { SolanaExample } from './SolanaExample';
import { TronExample } from './TronExample';

type Step = 'email' | 'code' | 'wallet-selection' | 'wallet';
type WalletTab = 'ethereum' | 'solana' | 'tron';
type FeeSelectionController = {
  resolve: (selection: FeeOptionSelection) => void;
  reject: (error: Error) => void;
};
type PrivyBackendStatus = 'checking' | 'ready' | 'unavailable';
type PrivyImportStepStatus = 'pending' | 'active' | 'complete' | 'error';
type PrivyImportStep = 'recipient' | 'export' | 'import';
type PrivyImportProgress = Record<PrivyImportStep, PrivyImportStepStatus>;

interface PrivyWalletExportResponse {
  walletId: string;
  address: string;
  ciphertext: string;
  encapsulatedKey: string;
}

const DEFAULT_MESSAGE = 'test';
const DEFAULT_TX_TO = '0xE5E8B483FfC05967FcFed58cc98D053265af6D99';
const MANUAL_WALLET_SELECTION_KEY = 'oms-demo-manual-wallet-selection';
const SESSION_LIFETIME_SECONDS_KEY = 'oms-demo-session-lifetime-seconds-v2';
const PRIVY_BACKEND_URL = 'https://oms-privy-import-example.0xsequence.workers.dev';
const PRIVY_EXPORT_URL = `${PRIVY_BACKEND_URL}/v1/disposable-wallets/export`;
const PRIVY_STATUS_URL = `${PRIVY_BACKEND_URL}/health`;
const PRIVY_IMPORT_STEP_MINIMUM_MS = 600;
const INITIAL_PRIVY_IMPORT_PROGRESS: PrivyImportProgress = {
  recipient: 'pending',
  export: 'pending',
  import: 'pending'
};
const supportedNetworks = Object.values(Networks);
const oidcProviders: OidcRedirectProvider[] = X_CLIENT_ID
  ? ['google', 'apple', 'x']
  : ['google', 'apple'];

// One object per provider kind: the SDK's params type pairs each kind with its own options.
function oidcProviderParams(provider: OidcRedirectProvider) {
  if (provider !== 'x') {
    return {
      provider: provider === 'google' ? OmsRelayOidcProviders.google : OmsRelayOidcProviders.apple
    };
  }
  if (!X_CLIENT_ID) throw new Error('X sign-in is not configured for this environment.');
  // X redirects only to the X app's registered callback URL; the example handles the return on any path.
  return {
    provider: xOAuthProvider({
      clientId: X_CLIENT_ID,
      providerRedirectUri: `${window.location.origin}/callback`
    })
  };
}

function App() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState(DEFAULT_MESSAGE);
  const [selectedNetworkId, setSelectedNetworkId] = useState<number>(Networks.amoy.id);
  const [transactionTo, setTransactionTo] = useState(DEFAULT_TX_TO);
  const [transactionValue, setTransactionValue] = useState('0');
  const [walletTab, setWalletTab] = useState<WalletTab>('ethereum');
  const [lastSignature, setLastSignature] = useState('');
  const [lastIdToken, setLastIdToken] = useState('');
  const [lastTransactionHash, setLastTransactionHash] = useState('');
  const [lastTransactionExplorerUrl, setLastTransactionExplorerUrl] = useState('');
  const [feeOptions, setFeeOptions] = useState<FeeOptionWithBalance[]>([]);
  const [managedWallets, setManagedWallets] = useState<WalletAccount[]>([]);
  const [walletInventoryLoaded, setWalletInventoryLoaded] = useState(false);
  const [walletInventoryError, setWalletInventoryError] = useState('');
  const [newWalletType, setNewWalletType] = useState<WalletType>(WalletType.Ethereum);
  const [newWalletReference, setNewWalletReference] = useState('');
  const [importWalletType, setImportWalletType] = useState<WalletType>(WalletType.Ethereum);
  const [importWalletReference, setImportWalletReference] = useState('');
  const [importPrivateKey, setImportPrivateKey] = useState('');
  const [privyWalletReference, setPrivyWalletReference] = useState('');
  const [privyWalletSetupStatus, setPrivyWalletSetupStatus] = useState('');
  const [privyBackendStatus, setPrivyBackendStatus] = useState<PrivyBackendStatus>('checking');
  const [privyImportProgress, setPrivyImportProgress] = useState<PrivyImportProgress>(
    INITIAL_PRIVY_IMPORT_PROGRESS
  );
  const [privyImportError, setPrivyImportError] = useState('');
  const [accessGrants, setAccessGrants] = useState<AccessGrant[]>([]);
  const [pendingWalletSelection, setPendingWalletSelection] =
    useState<PendingWalletSelection | null>(null);
  const [emailAuthStatus, setEmailAuthStatus] = useState('Enter an email to start.');
  const [redirectStatus, setRedirectStatus] = useState('');
  const [walletStatus, setWalletStatus] = useState('');
  const [activeWalletStatus, setActiveWalletStatus] = useState('');
  const [accessStatus, setAccessStatus] = useState('');
  const [linkedAccounts, setLinkedAccounts] = useState<LinkedAccount[]>([]);
  const [linkEmail, setLinkEmail] = useState('');
  const [linkCode, setLinkCode] = useState('');
  const [emailLinkStarted, setEmailLinkStarted] = useState(false);
  const [accountsStatus, setAccountsStatus] = useState('');
  const [sessionExpiredPrompt, setSessionExpiredPrompt] = useState<OMSWalletExpiredSession | null>(
    null
  );
  const [isBusy, setIsBusy] = useState(false);
  const oidcCallbackStarted = useRef(false);
  const feeSelection = useRef<FeeSelectionController | null>(null);

  const selectedNetwork =
    supportedNetworks.find((network) => network.id === selectedNetworkId) ?? Networks.amoy;
  // Subscribe, then read: the hook keeps both current, including changes made in other tabs.
  const { activeWallet, session } = useOMSWalletSession(omsWallet.wallet);
  const walletAddress = activeWallet?.address ?? '';
  const activeWalletType = activeWallet?.type ?? WalletType.Ethereum;
  const hasEvmWallet = managedWallets.some((wallet) => wallet.type === WalletType.Ethereum);
  const hasSolanaWallet = managedWallets.some((wallet) => wallet.type === WalletType.Solana);
  const hasTronWallet = managedWallets.some((wallet) => wallet.type === WalletType.Tron);
  const {
    useManualWalletSelection,
    setUseManualWalletSelection,
    sessionLifetimeSeconds,
    updateSessionLifetime,
    saveSessionPreferences,
    walletSelection
  } = useSessionPreferences({
    manualWalletSelectionKey: MANUAL_WALLET_SELECTION_KEY,
    sessionLifetimeSecondsKey: SESSION_LIFETIME_SECONDS_KEY,
    defaultSessionLifetimeSeconds: DEFAULT_SESSION_LIFETIME_SECONDS
  });

  useEffect(() => {
    return omsWallet.wallet.onSessionChange((event) => {
      if (event.reason === 'expired') showSessionExpired(event.expiredSession);
    });
  }, []);

  // The active wallet changes with sign-ins, wallet switches and sign-outs, here or in another tab.
  // Results of the previous wallet no longer apply; a sign-in keeps its own status message.
  const previousActiveWallet = useRef(activeWallet);
  useEffect(() => {
    if (previousActiveWallet.current) {
      clearWalletOperationResults();
      setAccessGrants([]);
      setAccessStatus('');
    }
    previousActiveWallet.current = activeWallet;
    if (activeWallet) {
      setWalletTab(activeWallet.type);
      setStep('wallet');
    } else {
      setStep((current) => (current === 'wallet' ? 'email' : current));
    }
  }, [activeWallet]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(PRIVY_STATUS_URL, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Privy export endpoint unavailable');
        const body = (await response.json()) as { ready?: unknown };
        setPrivyBackendStatus(body.ready === true ? 'ready' : 'unavailable');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setPrivyBackendStatus('unavailable');
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (omsWallet.wallet.activeWallet) {
      setWalletStatus('Wallet session restored.');
      if (hasOidcCallbackParams() && !oidcCallbackStarted.current) {
        oidcCallbackStarted.current = true;
        void completeOidcRedirectLink();
      }
      return;
    }

    if (hasOidcCallbackParams()) {
      if (oidcCallbackStarted.current) return;
      oidcCallbackStarted.current = true;
      void completeOidcRedirect();
    }
  }, [omsWallet]);

  useEffect(() => {
    if (step !== 'wallet' || !walletAddress) {
      setWalletInventoryLoaded(false);
      setWalletInventoryError('');
      return;
    }

    let cancelled = false;
    setWalletInventoryLoaded(false);
    setWalletInventoryError('');
    void omsWallet.wallet
      .listWallets()
      .then((wallets) => {
        if (cancelled) return;
        setManagedWallets(wallets);
        setWalletInventoryLoaded(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setWalletInventoryError(message);
        setActiveWalletStatus(message);
      });

    return () => {
      cancelled = true;
    };
  }, [step, walletAddress]);

  useEffect(() => {
    feeSelection.current?.reject(new Error('Network changed'));
    feeSelection.current = null;
    setFeeOptions([]);
    setLastSignature('');
    setLastIdToken('');
    setLastTransactionHash('');
    setLastTransactionExplorerUrl('');
    if (step === 'wallet') {
      setWalletStatus('');
    }
  }, [selectedNetworkId, step]);

  async function run(
    label: string,
    setActiveStatus: (message: string) => void,
    action: () => Promise<void>
  ) {
    setIsBusy(true);
    setActiveStatus(label);
    try {
      await action();
    } catch (error) {
      setActiveStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setIsBusy(false);
    }
  }

  async function startEmailAuth() {
    if (!email.trim()) return;
    await run('Sending code...', setEmailAuthStatus, async () => {
      setPendingWalletSelection(null);
      await omsWallet.wallet.startEmailAuth({
        email: email.trim(),
        sessionLifetimeSeconds
      });
      setStep('code');
      setEmailAuthStatus('Code sent. Check your email.');
    });
  }

  async function completeEmailAuth() {
    if (!code.trim()) return;
    await run('Completing sign-in...', setEmailAuthStatus, async () => {
      const result = await omsWallet.wallet.completeEmailAuth({
        code: code.trim(),
        walletSelection
      });
      handleAuthCompletion(result, 'Email login complete.');
    });
  }

  async function startOidcRedirect(provider: OidcRedirectProvider) {
    const label = formatOidcProvider(provider);
    await run(`Redirecting to ${label}...`, setRedirectStatus, async () => {
      saveSessionPreferences();
      setPendingWalletSelection(null);
      await omsWallet.wallet.signInWithOidcRedirect({
        ...oidcProviderParams(provider),
        walletSelection,
        sessionLifetimeSeconds
      });
    });
  }

  async function signInAsGuest() {
    await run('Signing in as a guest...', setEmailAuthStatus, async () => {
      setPendingWalletSelection(null);
      const result = await omsWallet.wallet.signInAsGuest();
      handleAuthCompletion(result, 'Guest sign-in complete.');
    });
  }

  async function completeOidcRedirect() {
    await run('Completing redirect sign-in...', setRedirectStatus, async () => {
      const result = await omsWallet.wallet.completeOidcRedirectAuth();
      if (result) {
        handleAuthCompletion(result, 'Redirect login complete.');
        return;
      }

      setWalletStatus(omsWallet.wallet.activeWallet ? 'Wallet ready.' : '');
    });
  }

  function handleAuthCompletion(
    result: PendingWalletSelection | WalletActivationResult,
    status: string
  ) {
    if (isPendingWalletSelection(result)) {
      setPendingWalletSelection(result);
      setStep('wallet-selection');
      setEmailAuthStatus('');
      setRedirectStatus('');
      return;
    }

    setPendingWalletSelection(null);
    setLastIdToken('');
    clearManagementState();
    setWalletStatus(status);
  }

  function showSessionExpired(event: OMSWalletExpiredSession) {
    feeSelection.current?.reject(new Error('Session expired'));
    feeSelection.current = null;
    setFeeOptions([]);
    setPendingWalletSelection(null);
    setLastSignature('');
    setLastIdToken('');
    setLastTransactionHash('');
    setLastTransactionExplorerUrl('');
    clearManagementState();
    setCode('');
    setStep('email');
    setEmailAuthStatus(
      event.session.auth?.email
        ? `Session expired for ${event.session.auth.email}.`
        : 'Session expired. Enter an email to continue.'
    );
    setRedirectStatus('');
    setWalletStatus('');
    if (event.session.auth?.email) {
      setEmail(event.session.auth.email);
    }
    setSessionExpiredPrompt(event);
  }

  async function reauthenticateExpiredSession() {
    if (!sessionExpiredPrompt) return;

    const expiredSession = sessionExpiredPrompt.session;
    const auth = expiredSession.auth;
    if (auth?.type === 'oidc' && auth.provider === 'google') {
      await run('Redirecting to Google...', setRedirectStatus, async () => {
        setSessionExpiredPrompt(null);
        saveSessionPreferences();
        setPendingWalletSelection(null);
        await omsWallet.wallet.signInWithOidcRedirect({
          provider: OmsRelayOidcProviders.google,
          walletSelection,
          sessionLifetimeSeconds
        });
      });
      return;
    }

    if (auth?.type === 'oidc' && auth.provider === 'apple') {
      await run('Redirecting to Apple...', setRedirectStatus, async () => {
        setSessionExpiredPrompt(null);
        saveSessionPreferences();
        setPendingWalletSelection(null);
        await omsWallet.wallet.signInWithOidcRedirect({
          provider: OmsRelayOidcProviders.apple,
          walletSelection,
          sessionLifetimeSeconds
        });
      });
      return;
    }

    if (auth?.type === 'email' && auth.email) {
      const email = auth.email;
      await run('Sending code...', setEmailAuthStatus, async () => {
        setSessionExpiredPrompt(null);
        setPendingWalletSelection(null);
        setEmail(email);
        await omsWallet.wallet.startEmailAuth({ email });
        setStep('code');
        setEmailAuthStatus('Code sent. Check your email.');
      });
      return;
    }

    setSessionExpiredPrompt(null);
    setStep('email');
    setEmailAuthStatus('Enter an email to start.');
  }

  function dismissSessionExpiredPrompt() {
    setSessionExpiredPrompt(null);
    setStep('email');
  }

  function changeDemoEnvironment(id: DemoEnvironmentId) {
    if (id === SELECTED_DEMO_ENVIRONMENT.id) return;
    selectDemoEnvironment(id);
    window.location.reload();
  }

  async function selectPendingWallet(wallet: WalletAccount) {
    if (!pendingWalletSelection) return;
    await run('Selecting wallet...', setEmailAuthStatus, async () => {
      const result = await pendingWalletSelection.selectWallet({ walletId: wallet.id });
      handleAuthCompletion(result, 'Wallet selected.');
    });
  }

  async function createPendingWallet() {
    if (!pendingWalletSelection) return;
    await run('Creating wallet...', setEmailAuthStatus, async () => {
      const result = await pendingWalletSelection.createAndSelectWallet({ reference: 'main' });
      handleAuthCompletion(result, 'Wallet created.');
    });
  }

  async function cancelPendingWalletSelection() {
    await run('Cancelling wallet selection...', setEmailAuthStatus, async () => {
      await omsWallet.wallet.signOut();
      setPendingWalletSelection(null);
      setCode('');
      setStep('email');
      setEmailAuthStatus('Enter an email to start.');
    });
  }

  async function signMessage() {
    await run('Signing message...', setWalletStatus, async () => {
      const signature = await omsWallet.wallet.signMessage({
        network: selectedNetwork,
        message
      });
      setLastSignature(signature);
      setWalletStatus('Message signed.');
    });
  }

  async function sendTransaction() {
    await run('Sending transaction...', setWalletStatus, async () => {
      setFeeOptions([]);
      setLastTransactionExplorerUrl('');
      try {
        const tx = await omsWallet.wallet.sendTransaction({
          network: selectedNetwork,
          to: transactionTo as `0x${string}`,
          value: BigInt(transactionValue || '0'),
          selectFeeOption: waitForFeeOptionSelection
        });
        setLastTransactionHash(tx.txnHash ?? tx.txnId);
        setLastTransactionExplorerUrl(
          tx.txnHash ? transactionExplorerUrl(selectedNetwork, tx.txnHash) : ''
        );
        setWalletStatus('Transaction sent.');
      } finally {
        feeSelection.current = null;
        setFeeOptions([]);
      }
    });
  }

  async function loadManagedWallets() {
    setWalletInventoryError('');
    await run('Loading wallets...', setActiveWalletStatus, async () => {
      try {
        const wallets = await omsWallet.wallet.listWallets();
        setManagedWallets(wallets);
        setWalletInventoryLoaded(true);
        setActiveWalletStatus(`Loaded ${formatCount(wallets.length, 'wallet')}.`);
      } catch (error) {
        setWalletInventoryError(error instanceof Error ? error.message : String(error));
        throw error;
      }
    });
  }

  async function useManagedWallet(wallet: WalletAccount) {
    await run('Switching wallet...', setActiveWalletStatus, async () => {
      const result = await omsWallet.wallet.useWallet({ walletId: wallet.id });
      setManagedWallets((current) =>
        current.map((item) => (item.id === result.wallet.id ? result.wallet : item))
      );
      setActiveWalletStatus(
        `Using ${result.wallet.reference ?? formatWalletType(result.wallet.type)}.`
      );
    });
  }

  async function createManagedWallet(type: WalletType) {
    await run(`Creating ${formatWalletType(type)} wallet...`, setActiveWalletStatus, async () => {
      const reference = newWalletReference.trim();
      const result = await omsWallet.wallet.createWallet({
        walletType: type,
        reference: reference || undefined
      });
      setManagedWallets((current) => {
        const withoutCreated = current.filter((wallet) => wallet.id !== result.wallet.id);
        return [...withoutCreated, result.wallet];
      });
      setWalletInventoryLoaded(true);
      setNewWalletReference('');
      setActiveWalletStatus(
        `Created and activated ${result.wallet.reference ?? formatWalletType(result.wallet.type)}.`
      );
    });
  }

  async function importManagedWallet() {
    if (!importPrivateKey.trim()) return;
    await run(
      `Importing ${formatWalletType(importWalletType)} wallet...`,
      setActiveWalletStatus,
      async () => {
        const result = await omsWallet.wallet.importWallet({
          type: importWalletType,
          privateKey: importPrivateKey.trim(),
          reference: importWalletReference.trim() || undefined
        });
        setManagedWallets((current) => [
          ...current.filter((wallet) => wallet.id !== result.wallet.id),
          result.wallet
        ]);
        setWalletInventoryLoaded(true);
        setImportPrivateKey('');
        setImportWalletReference('');
        setActiveWalletStatus(
          `Imported and activated ${result.wallet.reference ?? formatWalletType(result.wallet.type)}.`
        );
      }
    );
  }

  async function importPrivyWallet() {
    if (privyBackendStatus !== 'ready') return;

    let activeStep: PrivyImportStep = 'recipient';
    setPrivyImportError('');
    setPrivyWalletSetupStatus('');
    setPrivyImportProgress({
      recipient: 'active',
      export: 'pending',
      import: 'pending'
    });
    const progressTimeline = createPrivyImportProgressTimeline(setPrivyImportProgress);

    await run('Importing Privy wallet...', setActiveWalletStatus, async () => {
      try {
        const recipient = await omsWallet.wallet.getWalletImportRecipientKey({
          cipherSuite: WalletImportCipherSuite.P256Sha256ChaCha20Poly1305
        });
        activeStep = 'export';
        progressTimeline.show({
          recipient: 'complete',
          export: 'active',
          import: 'pending'
        });

        const encryptedWallet = await createAndExportPrivyWallet(recipient.publicKey);
        activeStep = 'import';
        progressTimeline.show(
          {
            recipient: 'complete',
            export: 'complete',
            import: 'active'
          },
          () =>
            setPrivyWalletSetupStatus(
              `Created ${encryptedWallet.address} in Privy and received its encrypted export.`
            )
        );

        const result = await omsWallet.wallet.importEncryptedWallet({
          walletType: WalletType.Ethereum,
          reference: privyWalletReference.trim() || undefined,
          keyMaterial: {
            keyId: recipient.keyId,
            cipherSuite: recipient.cipherSuite,
            encapsulatedKey: encryptedWallet.encapsulatedKey,
            ciphertext: encryptedWallet.ciphertext
          }
        });
        if (!sameAddress(result.wallet.address, encryptedWallet.address)) {
          throw new Error('The imported OMS wallet address does not match the Privy wallet.');
        }
        progressTimeline.show({
          recipient: 'complete',
          export: 'complete',
          import: 'complete'
        });
        await progressTimeline.finished();
        setManagedWallets((current) => [
          ...current.filter((wallet) => wallet.id !== result.wallet.id),
          result.wallet
        ]);
        setWalletInventoryLoaded(true);
        setPrivyWalletReference('');
        setActiveWalletStatus(
          `Imported and activated ${result.wallet.reference ?? 'Privy wallet'}.`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        progressTimeline.show((current) => ({ ...current, [activeStep]: 'error' }));
        await progressTimeline.finished();
        setPrivyImportError(message);
        throw error;
      }
    });
  }

  async function activateWalletType(type: WalletType) {
    await run(`Activating ${formatWalletType(type)} wallet...`, setActiveWalletStatus, async () => {
      const wallets = await omsWallet.wallet.listWallets();
      const existing = wallets.find((wallet) => wallet.type === type);
      const result = existing
        ? await omsWallet.wallet.useWallet({ walletId: existing.id })
        : await omsWallet.wallet.createWallet({ walletType: type });
      setManagedWallets(
        existing
          ? wallets
          : [...wallets.filter((wallet) => wallet.id !== result.wallet.id), result.wallet]
      );
      setWalletInventoryLoaded(true);
      setActiveWalletStatus(
        existing
          ? `Using ${existing.reference ?? formatWalletType(existing.type)}.`
          : `Created and activated ${formatWalletType(result.wallet.type)} wallet.`
      );
    });
  }

  function selectWalletTab(tab: WalletTab) {
    setWalletTab(tab);
    setActiveWalletStatus('');
  }

  async function loadAccess() {
    await run('Loading access...', setAccessStatus, async () => {
      const grants = await omsWallet.wallet.listAccess();
      setAccessGrants(grants);
      setAccessStatus(`Loaded ${formatCount(grants.length, 'access grant')}.`);
    });
  }

  async function revokeAccess(grant: AccessGrant) {
    if (grant.isCaller) {
      setAccessStatus('The current session access grant cannot be revoked here.');
      return;
    }

    await run('Revoking access...', setAccessStatus, async () => {
      await omsWallet.wallet.revokeAccess({ credentialId: grant.credentialId });
      setAccessGrants((current) =>
        current.filter((item) => item.credentialId !== grant.credentialId)
      );
      setAccessStatus('Access grant revoked.');
    });
  }

  async function runAccounts(label: string, action: () => Promise<void>) {
    await run(label, setAccountsStatus, async () => {
      try {
        await action();
      } catch (error) {
        if (isOMSWalletError(error) && error.code === 'OMS_STEP_UP_REQUIRED') {
          throw new Error(
            'Step-up required: the sign-in is more than 10 minutes old. Sign in again, then retry.'
          );
        }
        throw error;
      }
    });
  }

  async function loadAccounts() {
    await runAccounts('Loading linked accounts...', async () => {
      const accounts = await omsWallet.wallet.listAccounts();
      setLinkedAccounts(accounts);
      setAccountsStatus(`Loaded ${formatCount(accounts.length, 'linked account')}.`);
    });
  }

  async function unlinkAccount(account: LinkedAccount) {
    await runAccounts('Unlinking account...', async () => {
      await omsWallet.wallet.unlinkAccount({ identity: account.identity });
      setLinkedAccounts(await omsWallet.wallet.listAccounts());
      setAccountsStatus('Account unlinked.');
    });
  }

  async function startEmailLink() {
    if (!linkEmail.trim()) return;
    await runAccounts('Sending link code...', async () => {
      await omsWallet.wallet.startEmailLink({ email: linkEmail.trim() });
      setEmailLinkStarted(true);
      setAccountsStatus('Code sent. Enter it to link the email.');
    });
  }

  async function completeEmailLink() {
    if (!linkCode.trim()) return;
    await runAccounts('Linking email...', async () => {
      await omsWallet.wallet.completeEmailLink({ code: linkCode.trim() });
      setEmailLinkStarted(false);
      setLinkEmail('');
      setLinkCode('');
      setLinkedAccounts(await omsWallet.wallet.listAccounts());
      setAccountsStatus('Email linked.');
    });
  }

  async function startOidcRedirectLink(provider: OidcRedirectProvider) {
    await runAccounts(`Redirecting to ${formatOidcProvider(provider)}...`, async () => {
      const { authorizationUrl } = await omsWallet.wallet.startOidcRedirectLink(
        oidcProviderParams(provider)
      );
      window.location.assign(authorizationUrl);
    });
  }

  async function completeOidcRedirectLink() {
    await runAccounts('Completing account link...', async () => {
      if (!(await omsWallet.wallet.completeOidcRedirectLink())) {
        setAccountsStatus('');
        return;
      }
      setLinkedAccounts(await omsWallet.wallet.listAccounts());
      setAccountsStatus('Account linked.');
      setWalletStatus('Account linked. See Linked accounts.');
    });
  }

  async function getIdToken() {
    await run('Getting ID token...', setWalletStatus, async () => {
      const idToken = await omsWallet.wallet.getIdToken();
      setLastIdToken(idToken);
      setWalletStatus('ID token issued.');
    });
  }

  function waitForFeeOptionSelection(
    options: FeeOptionWithBalance[]
  ): Promise<FeeOptionSelection | undefined> {
    if (options.length === 0) {
      setWalletStatus('Transaction fee sponsored. Sending transaction...');
      return Promise.resolve(undefined);
    }

    setFeeOptions(options);
    setWalletStatus('Choose a fee token to continue.');
    return new Promise((resolve, reject) => {
      feeSelection.current = { resolve, reject };
    });
  }

  function chooseFeeOption(option: FeeOptionWithBalance) {
    feeSelection.current?.resolve(option.selection);
    feeSelection.current = null;
    setFeeOptions([]);
    setWalletStatus(`Selected ${option.feeOption.token.symbol}. Sending transaction...`);
  }

  function cancelFeeSelection() {
    feeSelection.current?.reject(new Error('Fee option selection cancelled'));
    feeSelection.current = null;
    setFeeOptions([]);
  }

  async function signOut() {
    await signOutWith(() => omsWallet.wallet.signOut());
  }

  async function deleteGuestAccount() {
    await signOutWith(() => omsWallet.wallet.deleteGuestAccount());
  }

  async function signOutWith(end: () => Promise<void>) {
    await run('Signing out...', setWalletStatus, async () => {
      await end();
      setCode('');
      setPendingWalletSelection(null);
      setLastSignature('');
      setLastIdToken('');
      setLastTransactionHash('');
      setLastTransactionExplorerUrl('');
      setFeeOptions([]);
      clearManagementState();
      setStep('email');
      setEmailAuthStatus('Enter an email to start.');
      setRedirectStatus('');
      setWalletStatus('');
    });
  }

  function clearWalletOperationResults() {
    feeSelection.current?.reject(new Error('Active wallet changed'));
    feeSelection.current = null;
    setFeeOptions([]);
    setLastSignature('');
    setLastIdToken('');
    setLastTransactionHash('');
    setLastTransactionExplorerUrl('');
    setWalletStatus('');
  }

  function clearManagementState() {
    setManagedWallets([]);
    setWalletInventoryLoaded(false);
    setWalletInventoryError('');
    setAccessGrants([]);
    setActiveWalletStatus('');
    setAccessStatus('');
    setLinkedAccounts([]);
    setLinkEmail('');
    setLinkCode('');
    setEmailLinkStarted(false);
    setAccountsStatus('');
  }

  return (
    <main className="shell">
      <section className="panel">
        <header>
          <p className="eyebrow">OMS Wallet TypeScript SDK</p>
          <h1>Wallet Demo</h1>
          {step === 'wallet' && (
            <span className="environment-badge">{SELECTED_DEMO_ENVIRONMENT.label}</span>
          )}
          {step === 'email' && (
            <>
              <label className="environment-option">
                Environment
                <span className="select-control">
                  <select
                    aria-label="Environment"
                    value={SELECTED_DEMO_ENVIRONMENT.id}
                    onChange={(event) =>
                      changeDemoEnvironment(event.target.value as DemoEnvironmentId)
                    }
                    disabled={isBusy}
                  >
                    {DEMO_ENVIRONMENTS.map((environment) => (
                      <option key={environment.id} value={environment.id}>
                        {environment.label}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <SessionOptions
                useManualWalletSelection={useManualWalletSelection}
                sessionLifetimeSeconds={sessionLifetimeSeconds}
                disabled={isBusy}
                onManualWalletSelectionChange={setUseManualWalletSelection}
                onSessionLifetimeChange={updateSessionLifetime}
              />
            </>
          )}
        </header>

        {step === 'email' && (
          <div className="stack">
            <h2 className="section-title">Login Options</h2>
            <OidcButtons
              providers={oidcProviders}
              disabled={isBusy}
              status={redirectStatus}
              onStart={(provider) => void startOidcRedirect(provider)}
            />
            <div className="divider">or</div>
            <EmailLoginForm
              email={email}
              disabled={isBusy}
              status={emailAuthStatus}
              onEmailChange={setEmail}
              onSubmit={() => void startEmailAuth()}
            />
            <div className="divider">or</div>
            <button
              type="button"
              className="secondary"
              onClick={() => void signInAsGuest()}
              disabled={isBusy}
            >
              Continue as guest
            </button>
          </div>
        )}

        {step === 'code' && (
          <EmailCodeForm
            code={code}
            disabled={isBusy}
            status={emailAuthStatus}
            onCodeChange={setCode}
            onSubmit={() => void completeEmailAuth()}
            onBack={() => setStep('email')}
          />
        )}

        {step === 'wallet-selection' && pendingWalletSelection && (
          <WalletSelectionPanel
            pendingWalletSelection={pendingWalletSelection}
            authStatus={emailAuthStatus}
            disabled={isBusy}
            onSelectWallet={(wallet) => void selectPendingWallet(wallet)}
            onCreateWallet={() => void createPendingWallet()}
            onCancel={() => void cancelPendingWalletSelection()}
          />
        )}

        {step === 'wallet' && (
          <div className="stack">
            <div className="wallet">
              <span>Wallet</span>
              <code>{walletAddress}</code>
            </div>

            <div className="session-info">
              <div>
                <span>Auth</span>
                <strong>{formatSessionAuth(session?.auth)}</strong>
              </div>
              <div>
                <span>Account</span>
                <strong>
                  {session?.auth.email ??
                    (session?.auth.type === 'guest' ? 'Guest (this device)' : '—')}
                </strong>
              </div>
              <div>
                <span>Expires</span>
                <strong>{formatSessionExpiry(session?.expiresAt)}</strong>
              </div>
            </div>

            <div className="wallet-tabs" role="tablist" aria-label="Wallet operations">
              <button
                type="button"
                role="tab"
                aria-selected={walletTab === 'ethereum'}
                className={walletTab === 'ethereum' ? 'wallet-tab wallet-tab-active' : 'wallet-tab'}
                onClick={() => selectWalletTab('ethereum')}
                disabled={isBusy}
              >
                EVM
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={walletTab === 'solana'}
                className={walletTab === 'solana' ? 'wallet-tab wallet-tab-active' : 'wallet-tab'}
                onClick={() => selectWalletTab('solana')}
                disabled={isBusy}
              >
                Solana
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={walletTab === 'tron'}
                className={walletTab === 'tron' ? 'wallet-tab wallet-tab-active' : 'wallet-tab'}
                onClick={() => selectWalletTab('tron')}
                disabled={isBusy}
              >
                Tron
              </button>
            </div>

            {walletTab === 'ethereum' && activeWalletType !== WalletType.Ethereum && (
              <WalletTypePrompt
                label="EVM"
                hasWallet={hasEvmWallet}
                inventoryLoaded={walletInventoryLoaded}
                inventoryError={walletInventoryError}
                isBusy={isBusy}
                status={activeWalletStatus}
                onActivate={() => void activateWalletType(WalletType.Ethereum)}
                onLoadWallets={() => void loadManagedWallets()}
              />
            )}

            {walletTab === 'ethereum' && activeWalletType === WalletType.Ethereum && (
              <>
                <section className="tool network-tool">
                  <div className="tool-header">
                    <h2>Network</h2>
                    <span className="network-meta">{selectedNetwork.nativeTokenSymbol}</span>
                  </div>
                  <span className="select-control">
                    <select
                      aria-label="Network"
                      value={selectedNetworkId}
                      onChange={(event) => setSelectedNetworkId(Number(event.target.value))}
                      disabled={isBusy}
                    >
                      {supportedNetworks.map((network) => (
                        <option key={network.id} value={network.id}>
                          {network.displayName} ({network.id})
                        </option>
                      ))}
                    </select>
                  </span>
                </section>

                <section className="tool">
                  <h2>Sign message</h2>
                  <label>
                    Message
                    <input value={message} onChange={(event) => setMessage(event.target.value)} />
                  </label>
                  <button type="button" onClick={signMessage} disabled={isBusy || !message.trim()}>
                    Sign message
                  </button>
                  {lastSignature && (
                    <p className="result labeled-result">
                      <span className="result-label">Signature</span>
                      <code className="result-value">{lastSignature}</code>
                    </p>
                  )}
                </section>

                <section className="tool">
                  <h2>Send transaction</h2>
                  <label>
                    To
                    <input
                      value={transactionTo}
                      onChange={(event) => setTransactionTo(event.target.value)}
                    />
                  </label>
                  <label>
                    Value
                    <input
                      inputMode="numeric"
                      value={transactionValue}
                      onChange={(event) => setTransactionValue(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={sendTransaction}
                    disabled={isBusy || !transactionTo.trim()}
                  >
                    Send transaction
                  </button>
                  {lastTransactionHash && (
                    <div className="result-block">
                      <p className="result labeled-result">
                        <span className="result-label">
                          {lastTransactionExplorerUrl ? 'Transaction hash' : 'Transaction ID'}
                        </span>
                        <code className="result-value">{lastTransactionHash}</code>
                      </p>
                      {lastTransactionExplorerUrl && (
                        <a href={lastTransactionExplorerUrl} target="_blank" rel="noreferrer">
                          View on explorer
                        </a>
                      )}
                    </div>
                  )}
                </section>

                {selectedNetwork.id === Networks.amoy.id && (
                  <details className="tool collapsible-tool">
                    <summary>ERC20 example</summary>
                    <div className="collapsible-content">
                      <WalletKitDollarExample key={walletAddress} />
                    </div>
                  </details>
                )}
              </>
            )}

            {walletTab === 'solana' && activeWalletType !== WalletType.Solana && (
              <WalletTypePrompt
                label="Solana"
                hasWallet={hasSolanaWallet}
                inventoryLoaded={walletInventoryLoaded}
                inventoryError={walletInventoryError}
                isBusy={isBusy}
                status={activeWalletStatus}
                onActivate={() => void activateWalletType(WalletType.Solana)}
                onLoadWallets={() => void loadManagedWallets()}
              />
            )}

            {walletTab === 'solana' && activeWalletType === WalletType.Solana && (
              <SolanaExample key={walletAddress} walletAddress={walletAddress} />
            )}

            {walletTab === 'tron' && activeWalletType !== WalletType.Tron && (
              <WalletTypePrompt
                label="Tron"
                hasWallet={hasTronWallet}
                inventoryLoaded={walletInventoryLoaded}
                inventoryError={walletInventoryError}
                isBusy={isBusy}
                status={activeWalletStatus}
                onActivate={() => void activateWalletType(WalletType.Tron)}
                onLoadWallets={() => void loadManagedWallets()}
              />
            )}

            {walletTab === 'tron' && activeWalletType === WalletType.Tron && (
              <TronExample key={walletAddress} walletAddress={walletAddress} />
            )}

            <details className="tool collapsible-tool">
              <summary>Wallet management</summary>
              <div className="collapsible-content">
                <div className="actions">
                  <button type="button" onClick={loadManagedWallets} disabled={isBusy}>
                    Load wallets
                  </button>
                </div>

                {managedWallets.length > 0 ? (
                  <div className="management-list">
                    {managedWallets.map((wallet) => {
                      const isActiveWallet = sameAddress(wallet.address, walletAddress);

                      return (
                        <article
                          key={wallet.id}
                          className={
                            isActiveWallet
                              ? 'management-card management-card-active'
                              : 'management-card'
                          }
                        >
                          <div className="management-card-header">
                            <span>
                              <strong>{wallet.reference ?? 'Unlabeled wallet'}</strong>
                              <small>
                                {formatWalletType(wallet.type)} · {formatWalletKeyOrigin(wallet)} ·{' '}
                                {wallet.id}
                              </small>
                            </span>
                            {isActiveWallet ? (
                              <span className="metadata-pill">Active</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void useManagedWallet(wallet)}
                                disabled={isBusy}
                              >
                                Use
                              </button>
                            )}
                          </div>
                          <code>{wallet.address}</code>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <p className="field-hint">
                    Load wallets to switch or create another wallet for this account.
                  </p>
                )}

                <section className="management-action-card">
                  <div className="management-action-copy">
                    <h3>Create wallet</h3>
                    <p>Create and activate another wallet for the signed-in account.</p>
                  </div>
                  <div className="management-form-grid">
                    <label>
                      Wallet type
                      <span className="select-control">
                        <select
                          value={newWalletType}
                          onChange={(event) => setNewWalletType(event.target.value as WalletType)}
                          disabled={isBusy}
                        >
                          <option value={WalletType.Ethereum}>Ethereum</option>
                          <option value={WalletType.Solana}>Solana</option>
                          <option value={WalletType.Tron}>Tron</option>
                        </select>
                      </span>
                    </label>
                    <label>
                      Wallet reference
                      <input
                        value={newWalletReference}
                        onChange={(event) => setNewWalletReference(event.target.value)}
                        placeholder="Optional label"
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary management-form-action"
                      onClick={() => void createManagedWallet(newWalletType)}
                      disabled={isBusy}
                    >
                      Create wallet
                    </button>
                  </div>
                </section>

                <section className="management-action-card">
                  <div className="management-action-copy">
                    <h3>Import a private key</h3>
                    <p>The SDK verifies the OMS enclave and encrypts the key before sending it.</p>
                  </div>
                  <div className="management-form-grid">
                    <label>
                      Wallet type
                      <span className="select-control">
                        <select
                          value={importWalletType}
                          onChange={(event) =>
                            setImportWalletType(event.target.value as WalletType)
                          }
                          disabled={isBusy}
                        >
                          <option value={WalletType.Ethereum}>Ethereum</option>
                          <option value={WalletType.Solana}>Solana</option>
                          <option value={WalletType.Tron}>Tron</option>
                        </select>
                      </span>
                    </label>
                    <label>
                      Wallet reference
                      <input
                        value={importWalletReference}
                        onChange={(event) => setImportWalletReference(event.target.value)}
                        placeholder="Optional label"
                      />
                    </label>
                    <label className="management-form-wide">
                      Test private key
                      <input
                        type="password"
                        value={importPrivateKey}
                        onChange={(event) => setImportPrivateKey(event.target.value)}
                        placeholder="Hex or base58 private key"
                        autoComplete="off"
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary management-form-action"
                      onClick={() => void importManagedWallet()}
                      disabled={isBusy || !importPrivateKey.trim()}
                    >
                      Import private key
                    </button>
                  </div>
                  <p className="field-hint">
                    Development trusts a debug enclave measurement. Use only a disposable test key.
                  </p>
                </section>

                <section className="management-action-card privy-import-card">
                  <div className="management-action-heading">
                    <div className="management-action-copy">
                      <h3>Import from Privy</h3>
                      <p>
                        Create a disposable Ethereum server wallet and import it without exposing
                        its private key to the browser.
                      </p>
                    </div>
                    <span className="metadata-pill">{privyBackendLabel(privyBackendStatus)}</span>
                  </div>

                  <div className="management-form-grid">
                    <label className="management-form-wide">
                      OMS wallet reference
                      <input
                        value={privyWalletReference}
                        onChange={(event) => setPrivyWalletReference(event.target.value)}
                        placeholder="Optional label"
                      />
                    </label>
                    <button
                      type="button"
                      className="management-form-action"
                      onClick={() => void importPrivyWallet()}
                      disabled={isBusy || privyBackendStatus !== 'ready'}
                    >
                      Create and import test wallet
                    </button>
                  </div>

                  {privyWalletSetupStatus && <output>{privyWalletSetupStatus}</output>}

                  {privyBackendStatus === 'unavailable' && (
                    <p className="field-hint">
                      The deployed Privy test backend is unavailable. Try again later.
                    </p>
                  )}

                  <ol className="import-progress" aria-label="Privy wallet import progress">
                    <PrivyImportProgressItem
                      number="1"
                      title="Verify OMS recipient key"
                      detail="The SDK checks the enclave attestation before accepting its public key."
                      status={privyImportProgress.recipient}
                    />
                    <PrivyImportProgressItem
                      number="2"
                      title="Create and export Privy wallet"
                      detail="The test backend creates a disposable wallet and asks Privy to encrypt it to that public key."
                      status={privyImportProgress.export}
                    />
                    <PrivyImportProgressItem
                      number="3"
                      title="Import and activate in OMS"
                      detail="The browser sends only Privy's HPKE ciphertext to OMS."
                      status={privyImportProgress.import}
                    />
                  </ol>

                  {privyImportError && <output className="import-error">{privyImportError}</output>}

                  <details className="technical-details">
                    <summary>Technical details</summary>
                    <p>
                      Uses P-256, SHA-256, and ChaCha20-Poly1305. Privy credentials stay in the
                      Cloudflare Worker; the browser receives only ciphertext and the encapsulated
                      key.
                    </p>
                  </details>
                </section>

                {activeWalletStatus && <output>{activeWalletStatus}</output>}
              </div>
            </details>

            <details className="tool collapsible-tool">
              <summary>Linked accounts</summary>
              <div className="collapsible-content">
                <p className="field-hint">
                  {session?.auth.type === 'guest'
                    ? 'Link an email or Google account to keep this guest wallet. The session then signs in as that account.'
                    : 'Every linked account can sign in to this wallet with full owner rights.'}
                </p>
                <div className="actions">
                  <button type="button" onClick={loadAccounts} disabled={isBusy}>
                    Show linked accounts
                  </button>
                  {oidcProviders.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      onClick={() => void startOidcRedirectLink(provider)}
                      disabled={isBusy}
                    >
                      Link {formatOidcProvider(provider)}
                    </button>
                  ))}
                </div>

                {linkedAccounts.length > 0 && (
                  <div className="management-list">
                    {linkedAccounts.map((account) => (
                      <article
                        key={`${account.identity.type}:${account.identity.issuer ?? ''}:${account.identity.subject}`}
                        className={
                          account.isCaller
                            ? 'management-card management-card-active'
                            : 'management-card'
                        }
                      >
                        <div className="management-card-header">
                          <span>
                            <strong>
                              {account.email ??
                                (account.identity.type === 'device'
                                  ? 'Guest (this device)'
                                  : account.identity.type)}
                            </strong>
                            <small>
                              {account.identity.type}
                              {account.identity.issuer ? ` · ${account.identity.issuer}` : ''}
                            </small>
                          </span>
                          {account.isCaller ? (
                            <span className="metadata-pill">Signed in</span>
                          ) : (
                            <button
                              type="button"
                              className="danger"
                              onClick={() => void unlinkAccount(account)}
                              disabled={isBusy}
                            >
                              Unlink
                            </button>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                )}

                <div className="management-form-grid">
                  <label className="management-form-wide">
                    Link an email
                    <input
                      type="email"
                      value={linkEmail}
                      onChange={(event) => setLinkEmail(event.target.value)}
                      placeholder="name@example.com"
                    />
                  </label>
                  {emailLinkStarted && (
                    <label className="management-form-wide">
                      Code
                      <input
                        inputMode="numeric"
                        value={linkCode}
                        onChange={(event) => setLinkCode(event.target.value)}
                      />
                    </label>
                  )}
                </div>
                <div className="actions">
                  {emailLinkStarted ? (
                    <button type="button" onClick={completeEmailLink} disabled={isBusy}>
                      Link email
                    </button>
                  ) : (
                    <button type="button" onClick={startEmailLink} disabled={isBusy}>
                      Send link code
                    </button>
                  )}
                </div>
                {accountsStatus && <output>{accountsStatus}</output>}
              </div>
            </details>

            <details className="tool collapsible-tool">
              <summary>Access management</summary>
              <div className="collapsible-content">
                <div className="actions">
                  <button type="button" onClick={loadAccess} disabled={isBusy}>
                    Show access grants
                  </button>
                </div>

                {accessGrants.length > 0 ? (
                  <div className="management-list">
                    {accessGrants.map((grant) => (
                      <article
                        key={grant.credentialId}
                        className={
                          grant.isCaller
                            ? 'management-card management-card-active'
                            : 'management-card'
                        }
                      >
                        <div className="management-card-header">
                          <span>
                            <strong>
                              {grant.isCaller ? 'Current session grant' : 'Access grant'}
                            </strong>
                            <small>Credential ID: {grant.credentialId}</small>
                          </span>
                          {grant.isCaller ? (
                            <span className="metadata-pill">Caller</span>
                          ) : (
                            <button
                              type="button"
                              className="danger"
                              onClick={() => void revokeAccess(grant)}
                              disabled={isBusy}
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                        <dl className="management-meta">
                          <div>
                            <dt>Expires</dt>
                            <dd>{formatSessionExpiry(grant.expiresAt)}</dd>
                          </div>
                        </dl>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="field-hint">
                    Show access grants to review or revoke grants for other credentials.
                  </p>
                )}
                {accessStatus && <output>{accessStatus}</output>}
              </div>
            </details>

            <details className="tool collapsible-tool">
              <summary>Other operations</summary>
              <div className="collapsible-content">
                <button type="button" onClick={getIdToken} disabled={isBusy}>
                  Get ID token
                </button>
                {lastIdToken && <code className="result">{lastIdToken}</code>}
              </div>
            </details>

            <button type="button" className="secondary" onClick={signOut} disabled={isBusy}>
              Sign out
            </button>
            {session?.auth.type === 'guest' && (
              <button
                type="button"
                className="secondary"
                onClick={() => void deleteGuestAccount()}
                disabled={isBusy}
              >
                Delete guest account
              </button>
            )}
          </div>
        )}

        {step === 'wallet' && walletStatus && <output>{walletStatus}</output>}
      </section>

      {feeOptions.length > 0 && (
        <FeeOptionsPanel
          feeOptions={feeOptions}
          onCancel={cancelFeeSelection}
          onChoose={chooseFeeOption}
        />
      )}

      {sessionExpiredPrompt && (
        <SessionExpiredDialog
          event={sessionExpiredPrompt}
          disabled={isBusy}
          onReauthenticate={() => void reauthenticateExpiredSession()}
          onDismiss={dismissSessionExpiredPrompt}
        />
      )}
    </main>
  );
}

function WalletTypePrompt(props: {
  label: string;
  hasWallet: boolean;
  inventoryLoaded: boolean;
  inventoryError: string;
  isBusy: boolean;
  status: string;
  onActivate: () => void;
  onLoadWallets: () => void;
}) {
  const article = /^[AEIOU]/.test(props.label) ? 'an' : 'a';
  return (
    <section className="tool wallet-type-prompt">
      <h2>
        {!props.inventoryLoaded
          ? props.inventoryError
            ? 'Unable to load wallets'
            : 'Loading wallets'
          : props.hasWallet
            ? `Use ${article} ${props.label} wallet`
            : `Create ${article} ${props.label} wallet`}
      </h2>
      <button
        type="button"
        onClick={props.inventoryLoaded ? props.onActivate : props.onLoadWallets}
        disabled={props.isBusy || (!props.inventoryLoaded && !props.inventoryError)}
      >
        {!props.inventoryLoaded
          ? props.inventoryError
            ? 'Retry loading wallets'
            : 'Loading wallets...'
          : props.hasWallet
            ? `Use ${props.label} wallet`
            : `Create ${props.label} wallet`}
      </button>
      {props.status && <output>{props.status}</output>}
    </section>
  );
}

function formatWalletKeyOrigin(wallet: WalletAccount): string {
  return wallet.keyOrigin === 'imported' ? 'Imported key' : 'Enclave key';
}

function PrivyImportProgressItem(props: {
  number: string;
  title: string;
  detail: string;
  status: PrivyImportStepStatus;
}) {
  return (
    <li data-status={props.status} aria-current={props.status === 'active' ? 'step' : undefined}>
      <span className="import-progress-marker" aria-hidden="true">
        {props.status === 'complete' ? (
          '✓'
        ) : props.status === 'error' ? (
          '!'
        ) : props.status === 'active' ? (
          <span className="import-progress-spinner" />
        ) : (
          props.number
        )}
      </span>
      <span>
        <strong>{props.title}</strong>
        <small>{props.detail}</small>
      </span>
    </li>
  );
}

function createPrivyImportProgressTimeline(
  setProgress: React.Dispatch<React.SetStateAction<PrivyImportProgress>>
) {
  let activeSince = Date.now();
  let timeline = Promise.resolve();

  return {
    show(
      progress: PrivyImportProgress | ((current: PrivyImportProgress) => PrivyImportProgress),
      onShown?: () => void
    ) {
      timeline = timeline.then(async () => {
        const remaining = PRIVY_IMPORT_STEP_MINIMUM_MS - (Date.now() - activeSince);
        if (remaining > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, remaining));
        }
        setProgress(progress);
        onShown?.();
        activeSince = Date.now();
      });
    },
    finished() {
      return timeline;
    }
  };
}

function privyBackendLabel(status: PrivyBackendStatus): string {
  switch (status) {
    case 'ready':
      return 'Test backend ready';
    case 'unavailable':
      return 'Backend unavailable';
    default:
      return 'Checking backend';
  }
}

async function createAndExportPrivyWallet(
  recipientPublicKey: string
): Promise<PrivyWalletExportResponse> {
  const response = await fetch(PRIVY_EXPORT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipientPublicKey })
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      isRecord(body) && typeof body.error === 'string'
        ? body.error
        : `Privy test wallet export failed with status ${response.status}.`;
    throw new Error(message);
  }

  if (
    !isRecord(body) ||
    typeof body.walletId !== 'string' ||
    typeof body.address !== 'string' ||
    typeof body.ciphertext !== 'string' ||
    typeof body.encapsulatedKey !== 'string'
  ) {
    throw new Error('The Privy test backend returned an invalid encrypted wallet.');
  }

  return {
    walletId: body.walletId,
    address: body.address,
    ciphertext: body.ciphertext,
    encapsulatedKey: body.encapsulatedKey
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

function transactionExplorerUrl(network: Network, txnHash: string): string {
  return `${network.explorerUrl.replace(/\/+$/, '')}/tx/${txnHash}`;
}
