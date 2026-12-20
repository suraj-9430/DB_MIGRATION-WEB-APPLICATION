import { createCipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EncryptedCredentialEnvelope } from '@databridge/shared';

function deriveKey(sharedToken: string): Buffer {
  return createHash('sha256').update(sharedToken, 'utf8').digest();
}

export function encryptTransientPassword(
  password: string,
  sharedToken: string,
): EncryptedCredentialEnvelope {
  const key = deriveKey(sharedToken);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice('Bearer '.length).trim();
  if (!provided) {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
