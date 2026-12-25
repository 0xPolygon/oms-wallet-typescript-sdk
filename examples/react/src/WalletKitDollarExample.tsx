import { useEffect, useMemo, useState } from 'react';
import { Networks } from '@polygonlabs/oms-wallet';
import { useOMSWallet, useSendTransaction } from '@polygonlabs/oms-wallet-react';
import { createPublicClient, formatUnits, http, isAddress, parseUnits } from 'viem';
import type { Address } from 'viem';
import { TransactionResult } from './TransactionResult';
import { walletKitDollarAbi } from './walletKitDollarContract';

const AMOY_RPC_URL = 'https://polygon-amoy.drpc.org';
const WKUSD_CONTRACT_ADDRESS =
  '0x4Ef29925C9C72b860447A6DA628cc78f785b27b5' as const satisfies Address;
const BURN_ADDRESS = '0x000000000000000000000000000000000000dEaD' as const satisfies Address;
const WALLET_KIT_DOLLAR = {
  name: 'WalletKit Dollar',
  symbol: 'WKUSD',
  decimals: 6
} as const;
const MINT_AMOUNT = 10n * 10n ** BigInt(WALLET_KIT_DOLLAR.decimals);

export function WalletKitDollarExample() {
  const walletAddress = useOMSWallet().wallet?.address ?? '';
  const transaction = useSendTransaction();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('1');
  const [sendToBurn, setSendToBurn] = useState(false);
  const [status, setStatus] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const publicClient = useMemo(
    () =>
      createPublicClient({
        transport: http(AMOY_RPC_URL)
      }),
    []
  );

  useEffect(() => {
    if (isAddress(walletAddress)) void refreshBalance(walletAddress);
  }, [walletAddress]);

  useEffect(() => {
    if (sendToBurn) {
      setTo(BURN_ADDRESS);
    }
  }, [sendToBurn]);

  async function run(label: string, action: () => Promise<void>) {
    setIsBusy(true);
    setStatus(label);
    try {
      await action();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setIsBusy(false);
    }
  }

  async function mint() {
    await run('Minting WKUSD...', async () => {
      const activeWallet = requireWalletAddress();
      const tx = await transaction.send({
        network: Networks.amoy,
        to: WKUSD_CONTRACT_ADDRESS,
        abi: walletKitDollarAbi,
        functionName: 'mint',
        args: [activeWallet, MINT_AMOUNT],
        statusPolling: {
          timeoutMs: 120_000
        }
      });

      await refreshBalance(activeWallet);
      setStatus(tx.status === 'executed' ? `Minted 10 ${WALLET_KIT_DOLLAR.name}.` : '');
    });
  }

  async function send() {
    await run('Sending WKUSD...', async () => {
      const activeWallet = requireWalletAddress();
      const recipient = to.trim();
      if (!isAddress(recipient)) {
        throw new Error('Enter a valid recipient address.');
      }

      const transferAmount = parseUnits(amount || '0', WALLET_KIT_DOLLAR.decimals);
      if (transferAmount <= 0n) {
        throw new Error('Send amount must be greater than zero.');
      }

      const tx = await transaction.send({
        network: Networks.amoy,
        to: WKUSD_CONTRACT_ADDRESS,
        abi: walletKitDollarAbi,
        functionName: 'transfer',
        args: [recipient as Address, transferAmount],
        statusPolling: {
          timeoutMs: 120_000
        }
      });

      await refreshBalance(activeWallet);
      setStatus(tx.status === 'executed' ? `Sent ${amount} ${WALLET_KIT_DOLLAR.symbol}.` : '');
    });
  }

  async function refreshBalance(address: Address) {
    const nextBalance = await publicClient.readContract({
      address: WKUSD_CONTRACT_ADDRESS,
      abi: walletKitDollarAbi,
      functionName: 'balanceOf',
      args: [address]
    });
    setBalance(nextBalance);
  }

  function requireWalletAddress(): Address {
    if (!isAddress(walletAddress)) {
      throw new Error('Active wallet address is not a valid EVM address.');
    }
    return walletAddress;
  }

  return (
    <section className="example-block">
      <div className="tool-header">
        <h2>WalletKit Dollar</h2>
        <span className="metadata-pill">{WALLET_KIT_DOLLAR.symbol}</span>
      </div>
      <div className="balance-panel">
        <span>Your Balance</span>
        <strong>{formatTokenBalance(balance)}</strong>
      </div>
      <button
        type="button"
        onClick={mint}
        disabled={isBusy || transaction.state.status === 'unknown'}
      >
        Mint 10 WalletKit Dollar
      </button>
      <div className="field-stack">
        <label>
          Send to
          <input
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
              setSendToBurn(event.target.value === BURN_ADDRESS);
            }}
            disabled={sendToBurn}
          />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={sendToBurn}
            onChange={(event) => setSendToBurn(event.target.checked)}
          />
          <span>Send to burn address</span>
        </label>
        <label>
          Amount
          <input
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
      </div>
      <button
        type="button"
        className={sendToBurn ? 'burn-button burn-button-active' : 'burn-button'}
        onClick={send}
        disabled={isBusy || !to.trim() || !amount.trim() || transaction.state.status === 'unknown'}
      >
        <span className="button-label">Send WKUSD</span>
      </button>
      <TransactionResult state={transaction.state} network={Networks.amoy} />
      {status && <output>{status}</output>}
    </section>
  );
}

function formatTokenBalance(value: bigint | null): string {
  if (value === null) return 'Loading...';
  return `${formatUnits(value, WALLET_KIT_DOLLAR.decimals)} ${WALLET_KIT_DOLLAR.symbol}`;
}
