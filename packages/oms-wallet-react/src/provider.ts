'use client';

import type { ReactElement, ReactNode } from 'react';

import { createElement, useEffect, useRef } from 'react';

import type { OMSWalletParams } from '@polygonlabs/oms-wallet';

import { OMSWallet } from '@polygonlabs/oms-wallet';

import { OMSWalletContext } from './context.js';
import { redirectStore } from './redirect.js';

export type OMSWalletProviderProps = { children?: ReactNode } & (
  | {
      publishableKey: string;
      /** Other `OMSWallet` parameters, read when the client is created. */
      options?: Omit<OMSWalletParams, 'publishableKey'>;
      client?: never;
    }
  | { client: OMSWallet; publishableKey?: never; options?: never }
);

/**
 * Provides one `OMSWallet` to the hooks and completes a pending redirect sign-in. Pass
 * `publishableKey`, or a `client` you created.
 */
export function OMSWalletProvider(props: OMSWalletProviderProps): ReactElement {
  // A ref, not state: StrictMode runs a state initializer twice, and one client is enough.
  const held = useRef<{ source: string | OMSWallet; omsWallet: OMSWallet }>(undefined);
  const source = props.client ?? props.publishableKey;
  if (!held.current || held.current.source !== source) {
    const omsWallet =
      props.client ?? new OMSWallet({ ...props.options, publishableKey: props.publishableKey });
    held.current = { source, omsWallet };
  }
  const { omsWallet } = held.current;

  useEffect(() => {
    redirectStore(omsWallet.wallet).complete();
  }, [omsWallet]);

  return createElement(OMSWalletContext.Provider, { value: omsWallet }, props.children);
}
