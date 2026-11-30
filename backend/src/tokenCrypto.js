// Page access-token encryption at rest (AES-256-GCM).
// The token can publish as the Page, so it must not sit in plaintext in
// the VM's JSON file or in the Oracle/Neon databases. The key comes from
// the TOKEN_ENCRYPTION_KEY env var (64 hex chars = 32 bytes). If it is
// missing or malformed, tokens are stored as-is (plaintext) and a warning
// is logged at startup — the backend keeps working, but the operator
// should set the key. Encrypted values carry an "enc:v1:" prefix, so
// encrypt is idempotent and decrypt passes through legacy plaintext
// tokens (already stored before this change) untouched — migration is
// automatic: the next upsert of a Page encrypts its token.
const crypto = require('crypto');

const PREFIX = 'enc:v1:';
let KEY = null;
let warned = false;

function getKey() {
  if (KEY !== null) return KEY;
  const hex = (process.env.TOKEN_ENCRYPTION_KEY || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(hex)) {
    KEY = Buffer.from(hex, 'hex');
  } else {
    KEY = false;
    if (!warned) {
      warned = true;
      console.warn('[tokenCrypto] TOKEN_ENCRYPTION_KEY is not set (or not 64 hex chars) — Page tokens are stored in plaintext. Set it to a 32-byte hex key to encrypt tokens at rest.');
    }
  }
  return KEY;
}

function encryptToken(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') return plaintext;
  if (plaintext.startsWith(PREFIX)) return plaintext; // already encrypted
  const key = getKey();
  if (!key) return plaintext; // no key — store as-is (see warning above)
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decryptToken(value) {
  if (!value || typeof value !== 'string') return value;
  if (!value.startsWith(PREFIX)) return value; // legacy plaintext — pass through
  const key = getKey();
  if (!key) return value; // cannot decrypt without the key; return as-is
  try {
    const buf = Buffer.from(value.slice(PREFIX.length), 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Corrupt / wrong-key ciphertext — return as-is rather than crashing
    // the caller; the token will simply fail at Facebook.
    return value;
  }
}

module.exports = { encryptToken, decryptToken };
