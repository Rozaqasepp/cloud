import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { detectImageType } from '../src/utils/imageValidator.js';
import {
  ADMIN_COOKIE_NAME,
  createCsrfToken,
  verifyAdminCredentials,
  signSessionCookie,
  verifyCsrfToken,
  verifySessionCookie,
} from '../src/utils/authCookie.js';
import { verifyTurnstileToken } from '../src/utils/turnstile.js';

describe('loadConfig', () => {
  it('parses required env vars and strips trailing slash from URLs', () => {
    const cfg = loadConfig({
      PORT: '3000',
      TRUST_PROXY: '1',
      NODE_ENV: 'production',
      APP_BASE_URL: 'https://app.demo.qzz.io/',
      PUBLIC_STORAGE_BASE_URL: 'https://cdn.demo.qzz.io/',
      DATABASE_URL: 'postgres://u:p@postgres:5432/db',
      S3_ENDPOINT: 'http://rustfs:9000',
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'issues',
      S3_ACCESS_KEY: 'key',
      S3_SECRET_KEY: 'secret',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'strongpassword',
      COOKIE_SECRET: 'a'.repeat(32),
    });
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.trustProxy, 1);
    assert.equal(cfg.isProd, true);
    assert.equal(cfg.appBaseUrl, 'https://app.demo.qzz.io');
    assert.equal(cfg.publicStorageBaseUrl, 'https://cdn.demo.qzz.io');
  });

  it('throws if COOKIE_SECRET is shorter than 32 chars', () => {
    assert.throws(
      () =>
        loadConfig({
          DATABASE_URL: 'postgres://u:p@postgres:5432/db',
          S3_ENDPOINT: 'http://rustfs:9000',
          S3_ACCESS_KEY: 'key',
          S3_SECRET_KEY: 'secret',
          ADMIN_USERNAME: 'admin',
          ADMIN_PASSWORD: 'strongpassword',
          COOKIE_SECRET: 'short',
        }),
      /COOKIE_SECRET/,
    );
  });

  it('throws if required env vars are missing', () => {
    assert.throws(() => loadConfig({ COOKIE_SECRET: 'a'.repeat(32) }), /DATABASE_URL/);
  });

  it('parses optional Turnstile keys and rejects partial configuration', () => {
    const baseEnv = {
      DATABASE_URL: 'postgres://u:p@postgres:5432/db',
      S3_ACCESS_KEY: 'key',
      S3_SECRET_KEY: 'secret',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'strongpassword',
      COOKIE_SECRET: 'a'.repeat(32),
    };

    const disabled = loadConfig(baseEnv);
    assert.equal(disabled.turnstileSiteKey, '');
    assert.equal(disabled.turnstileSecretKey, '');

    const enabled = loadConfig({
      ...baseEnv,
      TURNSTILE_SITE_KEY: '0xsite',
      TURNSTILE_SECRET_KEY: '0xsecret',
    });
    assert.equal(enabled.turnstileSiteKey, '0xsite');
    assert.equal(enabled.turnstileSecretKey, '0xsecret');

    assert.throws(
      () => loadConfig({ ...baseEnv, TURNSTILE_SITE_KEY: '0xsite' }),
      /TURNSTILE_SECRET_KEY/,
    );
    assert.throws(
      () => loadConfig({ ...baseEnv, TURNSTILE_SECRET_KEY: '0xsecret' }),
      /TURNSTILE_SITE_KEY/,
    );
  });
});

describe('detectImageType', () => {
  it('detects JPEG, PNG, and WebP magic bytes', () => {
    assert.deepEqual(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), {
      ext: 'jpg',
      mime: 'image/jpeg',
    });
    assert.deepEqual(
      detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      { ext: 'png', mime: 'image/png' },
    );
    const webp = Buffer.from('524946460000000057454250', 'hex');
    assert.deepEqual(detectImageType(webp), { ext: 'webp', mime: 'image/webp' });
  });

  it('rejects SVG/HTML and short/unknown buffers', () => {
    assert.equal(detectImageType(Buffer.from('<svg onload=alert(1)>')), null);
    assert.equal(detectImageType(Buffer.from('<html>')), null);
    assert.equal(detectImageType(Buffer.from([0xff, 0xd8])), null);
    assert.equal(detectImageType(null), null);
  });
});

describe('authCookie', () => {
  it('exports expected cookie name', () => {
    assert.equal(ADMIN_COOKIE_NAME, 'tracker_admin');
  });

  it('handles differing credential lengths safely without throwing', () => {
    assert.equal(verifyAdminCredentials('admin', 'short', 'admin', 'muchlongerpassword'), false);
    assert.equal(verifyAdminCredentials('admin', 'exactpass', 'admin', 'exactpass'), true);
    assert.equal(verifyAdminCredentials('wrong', 'exactpass', 'admin', 'exactpass'), false);
    assert.equal(verifyAdminCredentials('', '', 'admin', 'exactpass'), false);
  });

  it('signs, verifies, and rejects tampered or expired tokens', () => {
    const secret = 'x'.repeat(32);
    const now = 1_700_000_000_000;
    const token = signSessionCookie('admin', secret, 3600, now);
    const token2 = signSessionCookie('admin', secret, 3600, now);
    assert.notEqual(token, token2);
    assert.deepEqual(verifySessionCookie(token, secret, now + 1000), { username: 'admin' });
    assert.equal(verifySessionCookie(token, secret, now + 3601 * 1000), null);
    assert.equal(verifySessionCookie(`${token}tamper`, secret, now + 1000), null);
    assert.equal(verifySessionCookie('', secret, now), null);
  });

  it('creates and verifies stateless CSRF tokens bound to a session token', () => {
    const secret = 'x'.repeat(32);
    const sessionA = signSessionCookie('admin', secret, 3600);
    const sessionB = signSessionCookie('admin', secret, 3600);
    const csrfA = createCsrfToken(sessionA, secret);

    assert.ok(csrfA.length >= 20);
    assert.equal(verifyCsrfToken(csrfA, sessionA, secret), true);
    assert.equal(verifyCsrfToken(csrfA, sessionB, secret), false);
    assert.equal(verifyCsrfToken(`${csrfA}x`, sessionA, secret), false);
    assert.equal(verifyCsrfToken('', sessionA, secret), false);
    assert.equal(verifyCsrfToken(csrfA, '', secret), false);
  });
});

describe('verifyTurnstileToken', () => {
  it('posts token and IP to siteverify and handles success and failure states', async () => {
    const calls = [];
    const okFetch = async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        async json() {
          return { success: true };
        },
      };
    };

    const okResult = await verifyTurnstileToken({
      secretKey: 'sec-123',
      token: 'tok-abc',
      remoteIp: '203.0.113.5',
      fetchImpl: okFetch,
    });
    assert.equal(okResult.success, true);
    assert.equal(calls[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(calls[0].options.method, 'POST');
    const sentBody = calls[0].options.body.toString();
    assert.match(sentBody, /secret=sec-123/);
    assert.match(sentBody, /response=tok-abc/);
    assert.match(sentBody, /remoteip=203\.0\.113\.5/);

    const emptyResult = await verifyTurnstileToken({
      secretKey: 'sec-123',
      token: '   ',
      remoteIp: '203.0.113.5',
      fetchImpl: okFetch,
    });
    assert.equal(emptyResult.success, false);
    assert.equal(calls.length, 1);

    const failResult = await verifyTurnstileToken({
      secretKey: 'sec-123',
      token: 'bad-tok',
      remoteIp: 'unknown',
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return { success: false, 'error-codes': ['invalid-input-response'] };
        },
      }),
    });
    assert.equal(failResult.success, false);
    assert.deepEqual(failResult.errorCodes, ['invalid-input-response']);

    const errResult = await verifyTurnstileToken({
      secretKey: 'sec-123',
      token: 'tok',
      remoteIp: '203.0.113.5',
      fetchImpl: async () => {
        throw new Error('network down');
      },
    });
    assert.equal(errResult.success, false);
  });
});
