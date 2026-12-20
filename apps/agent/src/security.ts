import { createDecipheriv, createHash } from 'node:crypto';
import type { EncryptedCredentialEnvelope } from '@databridge/shared';

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.internal',
  '100.100.100.200',
]);

function deriveKey(sharedToken: string): Buffer {
  return createHash('sha256').update(sharedToken, 'utf8').digest();
}

export function decryptTransientPassword(
  envelope: EncryptedCredentialEnvelope,
  sharedToken: string,
): string {
  if (envelope.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported credential envelope algorithm.');
  }
  const key = deriveKey(sharedToken);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  return plaintext;
}

export function isDestinationAllowed(
  host: string,
  allowedHosts: readonly string[],
): { allowed: true } | { allowed: false; reason: string } {
  const normalized = host.trim().toLowerCase();
  if (!normalized) {
    return { allowed: false, reason: 'Destination host is empty.' };
  }
  if (BLOCKED_HOSTS.has(normalized)) {
    return {
      allowed: false,
      reason: 'Destination host is blocked by agent security policy.',
    };
  }
  if (allowedHosts.length > 0 && !allowedHosts.includes(normalized)) {
    return {
      allowed: false,
      reason: `Destination host "${host}" is not in the agent allowlist.`,
    };
  }
  return { allowed: true };
}
