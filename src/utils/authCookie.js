import crypto from 'node:crypto';

export const ADMIN_COOKIE_NAME = 'tracker_admin';

function sha256(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest();
}

function hmacSign(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
}

/**
 * Constant-time credential check safe against varying input lengths.
 */
export function verifyAdminCredentials(username, password, expectedUser, expectedPass) {
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return false;
  }
  const userMatch = crypto.timingSafeEqual(sha256(username), sha256(expectedUser));
  const passMatch = crypto.timingSafeEqual(sha256(password), sha256(expectedPass));
  return userMatch && passMatch;
}

/**
 * Create a stateless HMAC-SHA256 signed session cookie value.
 */
export function signSessionCookie(username, secret, ttlSeconds = 12 * 3600, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const sid = crypto.randomBytes(16).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ u: username, exp, sid }), 'utf8').toString('base64url');
  const sig = hmacSign(payload, secret);
  return `${payload}.${sig}`;
}

/**
 * Derive a stateless HMAC-SHA256 CSRF token bound to the current session token.
 */
export function createCsrfToken(sessionToken, secret) {
  if (typeof sessionToken !== 'string' || !sessionToken || typeof secret !== 'string' || !secret) {
    return '';
  }
  return hmacSign(`csrf:${sessionToken}`, secret);
}

/**
 * Verify a submitted CSRF token against the active session token in constant time.
 */
export function verifyCsrfToken(token, sessionToken, secret) {
  if (
    typeof token !== 'string' ||
    !token ||
    typeof sessionToken !== 'string' ||
    !sessionToken ||
    typeof secret !== 'string' ||
    !secret
  ) {
    return false;
  }
  const expected = createCsrfToken(sessionToken, secret);
  const tokenBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return tokenBuf.length === expectedBuf.length && crypto.timingSafeEqual(tokenBuf, expectedBuf);
}

/**
 * Verify a stateless signed cookie token, returning `{ username }` or `null`.
 */
export function verifySessionCookie(token, secret, nowMs = Date.now()) {
  if (typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [payload, sig] = parts;
  if (!payload || !sig) {
    return null;
  }

  const expectedSig = hmacSign(payload, secret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.u !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Math.floor(nowMs / 1000) > parsed.exp) {
      return null;
    }
    return { username: parsed.u };
  } catch {
    return null;
  }
}
