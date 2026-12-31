// Same scrambling the Worker uses: PBKDF2-SHA256, stored as pbkdf2$<iter>$<salt>$<hash>.
import crypto from 'node:crypto';

export const ITERATIONS = 20000;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  return `pbkdf2$${ITERATIONS}$${b64url(salt)}$${b64url(hash)}`;
}
