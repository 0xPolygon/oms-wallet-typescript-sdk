import { base64UrlEncodeBytes } from '../internal/protocol/encoding.js';

export async function hashEmailAuthAnswer(challenge: string, code: string): Promise<string> {
  const encoded = new TextEncoder().encode(challenge + code);
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
  return base64UrlEncodeBytes(new Uint8Array(hashBuffer));
}
