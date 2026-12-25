// @vitest-environment node
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { OMSWalletProvider, useBalances, useOMSWallet } from '../src/index.js';

describe('server rendering', () => {
  it('renders as loading without a window', () => {
    function Status() {
      const { status } = useOMSWallet();
      const { isLoading } = useBalances({});
      return createElement('p', null, `${status} ${isLoading}`);
    }
    const publishableKey = 'pk_sdbx_01m2mwxcn8p59_01m2n33tshe52vt5jyjyt0kc6g';

    expect(typeof window).toBe('undefined');
    expect(
      renderToString(createElement(OMSWalletProvider, { publishableKey }, createElement(Status)))
    ).toBe('<p>loading false</p>');
  });
});
