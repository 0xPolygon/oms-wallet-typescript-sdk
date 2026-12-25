import { describe, expect, it } from 'vitest';

import { DEBUG_PCR0, routePublishableKey, routeSecretKey } from '../src/publishableKey.js';

describe('publishable keys', () => {
  it.each([
    ['pk_local_sdbx_p1_s1', 'https://sandbox-api.local.polygon-dev.technology', 'local', 'sdbx'],
    ['pk_local_live_p1_s1', 'https://api.local.polygon-dev.technology', 'local', 'live'],
    ['pk_dev_sdbx_p1_s1', 'https://sandbox-api.dev.polygon-dev.technology', 'dev', 'sdbx'],
    ['pk_dev_live_p1_s1', 'https://api.dev.polygon-dev.technology', 'dev', 'live'],
    ['pk_stg_sdbx_p1_s1', 'https://sandbox-api.stg.polygon-dev.technology', 'stg', 'sdbx'],
    ['pk_stg_live_p1_s1', 'https://api.stg.polygon-dev.technology', 'stg', 'live'],
    ['pk_sdbx_p1_s1', 'https://sandbox-api.polygon.technology', 'production', 'sdbx'],
    ['pk_live_p1_s1', 'https://api.polygon.technology', 'production', 'live']
  ])('routes %s', (key, apiUrl, stage, mode) => {
    expect(routePublishableKey(key)).toMatchObject({ projectId: 'prj_p1', apiUrl, stage, mode });
  });

  it('accepts a secret with hyphens', () => {
    expect(routePublishableKey('pk_live_p1_a-b')?.projectId).toBe('prj_p1');
  });

  const stagingPcr0 =
    '982d091f57a360e79219dfdd5fcb469318766702127cc546eee8bd7b5e275c99ab12ebc3dba91d01e8de6bc862761485';
  const productionPcr0 =
    'c2f51e0dfe9032b98e6d8ce242aeafde599bb10b3814a1b399c50c30700cd09632da5f9f097f2c4626f8a1a2f66905a9';

  // Pinned so an edit cannot change what an environment trusts without changing this test.
  it.each([
    ['local_sdbx', DEBUG_PCR0],
    ['local_live', DEBUG_PCR0],
    ['dev_sdbx', DEBUG_PCR0],
    ['dev_live', DEBUG_PCR0],
    ['stg_sdbx', stagingPcr0],
    ['stg_live', stagingPcr0],
    ['sdbx', productionPcr0],
    ['live', productionPcr0]
  ])('trusts only its own enclave measurement for %s keys', (prefix, pcr0) => {
    expect(routePublishableKey(`pk_${prefix}_p_s`)?.trustedPcr0s).toEqual([pcr0]);
    expect(routeSecretKey(`sk_${prefix}_k`)?.trustedPcr0s).toEqual([pcr0]);
  });

  // Pinned so an edit cannot loosen an environment without changing this test. No endorsement key
  // exists yet, so the lists are empty; adding keys must leave the thresholds and suffixes alone.
  it('fixes the endorsement threshold and release suffix', () => {
    for (const key of ['pk_sdbx_p_s', 'pk_live_p_s']) {
      expect(routePublishableKey(key)?.endorsement).toEqual({
        ttps: [],
        threshold: 2,
        releaseSuffix: ''
      });
    }
    for (const key of ['pk_stg_sdbx_p_s', 'pk_stg_live_p_s']) {
      expect(routePublishableKey(key)?.endorsement).toEqual({
        ttps: [],
        threshold: 1,
        releaseSuffix: '+next'
      });
    }
    for (const key of [
      'pk_local_sdbx_p_s',
      'pk_local_live_p_s',
      'pk_dev_sdbx_p_s',
      'pk_dev_live_p_s'
    ]) {
      expect(routePublishableKey(key)?.endorsement).toBeUndefined();
    }
    expect(routeSecretKey('sk_live_s')?.endorsement).toEqual(
      routePublishableKey('pk_live_p_s')?.endorsement
    );
    expect(routeSecretKey('sk_stg_live_s')?.endorsement).toEqual(
      routePublishableKey('pk_stg_live_p_s')?.endorsement
    );
    expect(routeSecretKey('sk_dev_live_s')?.endorsement).toBeUndefined();
  });

  it.each([
    '',
    'pk_live_',
    'pk_live_p',
    'pk_live_p_',
    'pk_live__s',
    'pk_live_p_s_x',
    'pk_test_p_s',
    'sk_live_p_s',
    'pk_dev_live_x"\n_key',
    'pk_live_p.q_s',
    'pk_live_p_s/t'
  ])('rejects %j', (key) => {
    expect(routePublishableKey(key)).toBeUndefined();
  });
});

describe('secret keys', () => {
  it.each([
    ['sk_local_sdbx_k1', 'https://sandbox-api.local.polygon-dev.technology', 'local', 'sdbx'],
    ['sk_local_live_k1', 'https://api.local.polygon-dev.technology', 'local', 'live'],
    [
      'sk_dev_sdbx_01m8rs0r5cefrsgjxavbv4ypsr',
      'https://sandbox-api.dev.polygon-dev.technology',
      'dev',
      'sdbx'
    ],
    ['sk_dev_live_k1', 'https://api.dev.polygon-dev.technology', 'dev', 'live'],
    ['sk_stg_sdbx_k1', 'https://sandbox-api.stg.polygon-dev.technology', 'stg', 'sdbx'],
    ['sk_stg_live_k1', 'https://api.stg.polygon-dev.technology', 'stg', 'live'],
    ['sk_sdbx_k1', 'https://sandbox-api.polygon.technology', 'production', 'sdbx'],
    ['sk_live_k1', 'https://api.polygon.technology', 'production', 'live']
  ])('routes %s', (key, apiUrl, stage, mode) => {
    const route = routeSecretKey(key);
    expect(route).toMatchObject({ apiUrl, stage, mode });
    expect(route).not.toHaveProperty('projectId');
  });

  it.each([
    '',
    'sk_live_',
    'sk_live_p_s',
    'sk_test_k',
    'pk_live_p_s',
    'sk_live_k-1',
    'sk_dev_live_k"\n'
  ])('rejects %j', (key) => {
    expect(routeSecretKey(key)).toBeUndefined();
  });
});
