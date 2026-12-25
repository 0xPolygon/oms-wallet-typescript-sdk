import { expect } from 'vitest';

/** The mixed-case addresses of the EIP-55 specification. */
export const CHECKSUMMED_ADDRESSES = [
  '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
  '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
  '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
  '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb'
] as const;

/** The first of them with the case of one letter flipped. */
export const BAD_CHECKSUM_ADDRESS = '0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';

export const checksumError = (field: string) => ({
  code: 'OMS_VALIDATION_ERROR',
  operation: expect.stringMatching(/^wallet|^remote/i),
  message: `${field} is not a valid address: the checksum of ${BAD_CHECKSUM_ADDRESS} does not match. Copy the address again from its source.`
});
