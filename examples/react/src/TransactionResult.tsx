import type { Network } from '@polygonlabs/oms-wallet';
import type { SendTransactionState } from '@polygonlabs/oms-wallet-react';

/** What became of a transaction. An unknown outcome may still execute, so it offers only a check. */
export function TransactionResult({
  state,
  network
}: {
  state: SendTransactionState;
  network: Network;
}) {
  if (state.status === 'idle') return null;
  const txnHash =
    state.status === 'succeeded'
      ? state.txnHash
      : state.status === 'failed'
        ? state.response?.txnHash
        : undefined;
  const id = txnHash ?? state.txnId;
  if (!id) return null;

  return (
    <div className="result-block">
      {state.status === 'failed' && <p role="alert">The transaction failed on chain.</p>}
      <p className="result labeled-result">
        <span className="result-label">{txnHash ? 'Transaction hash' : 'Transaction ID'}</span>
        <code className="result-value">{id}</code>
      </p>
      {txnHash && (
        <a
          href={`${network.explorerUrl.replace(/\/+$/, '')}/tx/${txnHash}`}
          target="_blank"
          rel="noreferrer"
        >
          View on explorer
        </a>
      )}
      {state.status === 'unknown' && (
        <>
          <p className="field-hint">The outcome is unknown. Do not send it again.</p>
          <button type="button" className="secondary" onClick={() => void state.check()}>
            Check status
          </button>
        </>
      )}
    </div>
  );
}
