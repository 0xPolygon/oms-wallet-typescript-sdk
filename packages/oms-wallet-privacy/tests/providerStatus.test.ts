import { describe, expect, it, vi } from 'vitest';

import {
  MemoryStorageManager,
  type OMSWallet,
  type OMSWalletExtensionContext
} from '@polygonlabs/oms-wallet';

import { privacy } from '../src/index.js';

/** The provider clients built so far; only destroying one releases its timer and subscription. */
const clients = vi.hoisted(() => [] as { destroyed: boolean }[]);

vi.mock('../src/internal/hinkal/load.js', () => ({
  loadProvider: async () => ({
    Hinkal: class {
      destroyed = false;
      constructor() {
        clients.push(this);
      }
      async checkSendTransactionStatus(deliveryId: string) {
        if (deliveryId === 'unreadable') throw new Error('service down');
        return { transactions: [{ status: 'completed' }] };
      }
      async destroy() {
        this.destroyed = true;
      }
    }
  })
}));

describe('getDeliveryStatus over the provider', () => {
  it('destroys the client of each read, whether it answers or fails', async () => {
    const { privacy: actions } = privacy({ storage: new MemoryStorageManager() })(
      {} as OMSWallet,
      {} as OMSWalletExtensionContext
    );

    await expect(actions.getDeliveryStatus({ deliveryId: 'delivery-1' })).resolves.toEqual({
      status: 'delivered'
    });
    await expect(actions.getDeliveryStatus({ deliveryId: 'unreadable' })).rejects.toMatchObject({
      code: 'OMS_PRIVACY_SERVICE_ERROR'
    });
    expect(clients.map((client) => client.destroyed)).toEqual([true, true]);
  });
});
