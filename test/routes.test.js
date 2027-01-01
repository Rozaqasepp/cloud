import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function makeConfig(overrides = {}) {
  return {
    port: 0,
    trustProxy: 1,
    isProd: false,
    appBaseUrl: 'https://app.demo.qzz.io',
    publicStorageBaseUrl: 'https://cdn.demo.qzz.io',
    databaseUrl: 'postgres://u:p@postgres:5432/db',
    s3Endpoint: 'http://rustfs:9000',
    s3Region: 'us-east-1',
    s3Bucket: 'issues',
    s3AccessKey: 'ak',
    s3SecretKey: 'sk',
    adminUsername: 'admin',
    adminPassword: 'supersecretpassword',
    cookieSecret: 's'.repeat(32),
    ...overrides,
  };
}

function makeStubs() {
  const state = {
    issues: [
      {
        id: 1,
        title: 'Lampu Mati <script>alert(1)</script>',
        description: 'Koridor lantai 2 gelap',
        location: 'Gedung A',
        photo_key: 'issues/abc.jpg',
        status: 'Menunggu',
        created_at: new Date('2027-01-01T00:00:00Z'),
        updated_at: new Date('2027-01-01T00:00:00Z'),
      },
    ],
    uploaded: [],
    deletedPhotos: [],
    nextId: 2,
    dbPingOk: true,
    storagePingOk: true,
    failCreateIssue: false,
  };

  const db = {
    async listIssues() {
      return state.issues;
    },
    async createIssue({ title, description, location, photoKey }) {
      if (state.failCreateIssue) {
        throw new Error('DB insert failed');
      }
      const row = {
        id: state.nextId++,
        title,
        description,
        location,
        photo_key: photoKey,
        status: 'Menunggu',
        created_at: new Date(),
        updated_at: new Date(),
      };
      state.issues.unshift(row);
      return row;
    },
    async updateIssueStatus(id, status) {
      const item = state.issues.find((x) => x.id === Number(id));
      if (!item) return null;
      item.status = status;
      return item;
    },
    async deleteIssue(id) {
      const idx = state.issues.findIndex((x) => x.id === Number(id));
      if (idx === -1) return null;
      const [removed] = state.issues.splice(idx, 1);
      return { id: removed.id, photo_key: removed.photo_key };
    },
    async pingDatabase() {
      if (!state.dbPingOk) throw new Error('DB down');
    },
  };

  const storage = {
    async uploadPhoto({ key, body, contentType }) {
      state.uploaded.push({ key, size: body.length, contentType });
    },
    async deletePhoto(key) {
      state.deletedPhotos.push(key);
    },
    async pingStorage() {
      if (!state.storagePingOk) throw new Error('S3 down');
    },
  };

  return { state, db, storage };
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Express routes', () => {
  it('GET /health reports 200 ok and 503 degraded when DB or storage fails', async () => {
    const { state, db, storage } = makeStubs();
    const app = createApp({ config: makeConfig(), db, storage });

    await withServer(app, async (base) => {
      const okRes = await fetch(`${base}/health`);
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.equal(okBody.status, 'ok');
      assert.equal(okBody.database, 'connected');
      assert.equal(okBody.storage, 'connected');

      state.dbPingOk = false;
      const dbDownRes = await fetch(`${base}/health`);
      assert.equal(dbDownRes.status, 503);
      const dbDownBody = await dbDownRes.json();
      assert.equal(dbDownBody.status, 'degraded');
      assert.equal(dbDownBody.database, 'error');
      assert.equal(dbDownBody.storage, 'connected');

      state.dbPingOk = true;
      state.storagePingOk = false;
      const s3DownRes = await fetch(`${base}/health`);
      assert.equal(s3DownRes.status, 503);
      const s3DownBody = await s3DownRes.json();
      assert.equal(s3DownBody.status, 'degraded');
      assert.equal(s3DownBody.storage, 'error');
    });
  });

  it('GET / renders issues with external storage URL and escapes XSS', async () => {
    const { db, storage } = makeStubs();
    const app = createApp({ config: makeConfig(), db, storage });

    await withServer(app, async (base) => {
      const res = await fetch(`${base}/`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /https:\/\/cdn\.demo\.qzz\.io\/issues\/abc\.jpg/);
      assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
      assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    });
  });

  it('POST /issues accepts valid JPEG, rejects spoofed SVG, oversized files, and cleans up S3 on DB failure', async () => {
    const { state, db, storage } = makeStubs();
    const app = createApp({ config: makeConfig(), db, storage });
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    await withServer(app, async (base) => {
      // Valid upload
      const okForm = new FormData();
      okForm.set('title', 'Keran Bocor');
      okForm.set('location', 'Toilet Lt 1');
      okForm.set('description', 'Air mengalir terus');
      okForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');

      const okRes = await fetch(`${base}/issues`, {
        method: 'POST',
        body: okForm,
        redirect: 'manual',
      });
      assert.equal(okRes.status, 303);
      assert.equal(okRes.headers.get('location'), '/?submitted=1');
      assert.equal(state.uploaded.length, 1);
      assert.match(state.uploaded[0].key, /^issues\/.+\.jpg$/);

      // Spoofed SVG labeled image/jpeg
      const svgForm = new FormData();
      svgForm.set('title', 'XSS');
      svgForm.set('location', 'Lab');
      svgForm.set('description', 'Test');
      svgForm.set(
        'photo',
        new Blob(['<svg onload="alert(1)"></svg>'], { type: 'image/jpeg' }),
        'evil.jpg',
      );
      const svgRes = await fetch(`${base}/issues`, { method: 'POST', body: svgForm });
      assert.equal(svgRes.status, 400);
      assert.equal(state.uploaded.length, 1);

      // Oversized file > 2 MB
      const bigBytes = new Uint8Array(2 * 1024 * 1024 + 10);
      bigBytes[0] = 0xff;
      bigBytes[1] = 0xd8;
      bigBytes[2] = 0xff;
      const bigForm = new FormData();
      bigForm.set('title', 'Besar');
      bigForm.set('location', 'Lab');
      bigForm.set('description', 'Test');
      bigForm.set('photo', new Blob([bigBytes], { type: 'image/jpeg' }), 'big.jpg');
      const bigRes = await fetch(`${base}/issues`, { method: 'POST', body: bigForm });
      assert.equal(bigRes.status, 413);
      assert.equal(state.uploaded.length, 1);

      // Missing field
      const missingForm = new FormData();
      missingForm.set('title', 'Only Title');
      missingForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      const missingRes = await fetch(`${base}/issues`, { method: 'POST', body: missingForm });
      assert.equal(missingRes.status, 400);

      // Description exceeding 2000 chars
      const longDescForm = new FormData();
      longDescForm.set('title', 'Valid Title');
      longDescForm.set('location', 'Lab');
      longDescForm.set('description', 'x'.repeat(2001));
      longDescForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      const longDescRes = await fetch(`${base}/issues`, { method: 'POST', body: longDescForm });
      assert.equal(longDescRes.status, 400);
      assert.equal(state.uploaded.length, 1);

      // Unexpected Multer field name (non-LIMIT_FILE_SIZE MulterError -> 400)
      const wrongFieldForm = new FormData();
      wrongFieldForm.set('title', 'Valid Title');
      wrongFieldForm.set('location', 'Lab');
      wrongFieldForm.set('description', 'Test');
      wrongFieldForm.set('wrong_field', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      const wrongFieldRes = await fetch(`${base}/issues`, { method: 'POST', body: wrongFieldForm });
      assert.equal(wrongFieldRes.status, 400);
      assert.equal(state.uploaded.length, 1);

      // DB failure triggers compensating S3 delete
      state.failCreateIssue = true;
      const failForm = new FormData();
      failForm.set('title', 'DB Error');
      failForm.set('location', 'Lab');
      failForm.set('description', 'Test rollback');
      failForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      const failRes = await fetch(`${base}/issues`, { method: 'POST', body: failForm });
      assert.equal(failRes.status, 500);
      assert.equal(state.deletedPhotos.length, 1);
      assert.equal(state.deletedPhotos[0], state.uploaded[1].key);
    });
  });

  it('handles stateless admin auth across app restarts, status updates, and deletes', async () => {
    const { state, db, storage } = makeStubs();
    const config = makeConfig();
    const app1 = createApp({ config, db, storage });
    let adminCookie = '';

    await withServer(app1, async (base) => {
      // Unauthenticated redirect
      const unauth = await fetch(`${base}/admin`, { redirect: 'manual' });
      assert.equal(unauth.status, 302);
      assert.equal(unauth.headers.get('location'), '/admin/login');

      // Wrong login
      const badLogin = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'wrong' }),
      });
      assert.equal(badLogin.status, 401);
      assert.equal(badLogin.headers.get('set-cookie'), null);

      // Valid login
      const okLogin = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'supersecretpassword' }),
        redirect: 'manual',
      });
      assert.equal(okLogin.status, 303);
      assert.equal(okLogin.headers.get('location'), '/admin');
      const setCookie = okLogin.headers.get('set-cookie');
      assert.ok(setCookie);
      assert.match(setCookie, /HttpOnly/i);
      adminCookie = setCookie.split(';')[0];
    });

    // Simulate container restart with a brand-new Express instance
    const app2 = createApp({ config, db, storage });
    await withServer(app2, async (base) => {
      const tampered = await fetch(`${base}/admin`, {
        headers: { cookie: `${adminCookie}x` },
        redirect: 'manual',
      });
      assert.equal(tampered.status, 302);

      const adminRes = await fetch(`${base}/admin`, { headers: { cookie: adminCookie } });
      assert.equal(adminRes.status, 200);
      assert.match(adminRes.headers.get('cache-control') || '', /no-store/i);
      const html = await adminRes.text();
      assert.match(html, /Panel Admin/);

      const csrfMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
      assert.ok(csrfMatch, 'Expected CSRF token input on admin page');
      const csrfToken = csrfMatch[1];

      // Rejects missing or tampered CSRF token
      const noCsrfStatus = await fetch(`${base}/admin/issues/1/status`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ status: 'Diproses' }),
        redirect: 'manual',
      });
      assert.equal(noCsrfStatus.status, 403);
      assert.equal(state.issues[0].status, 'Menunggu');

      const badCsrfDel = await fetch(`${base}/admin/issues/1/delete`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ _csrf: `${csrfToken}tamper` }),
        redirect: 'manual',
      });
      assert.equal(badCsrfDel.status, 403);
      assert.equal(state.issues.length, 1);

      // Valid CSRF succeeds
      const statusRes = await fetch(`${base}/admin/issues/1/status`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ status: 'Diproses', _csrf: csrfToken }),
        redirect: 'manual',
      });
      assert.equal(statusRes.status, 303);
      assert.equal(state.issues[0].status, 'Diproses');

      // Missing issue returns not_found notice redirect
      const missingStatus = await fetch(`${base}/admin/issues/999/status`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ status: 'Selesai', _csrf: csrfToken }),
        redirect: 'manual',
      });
      assert.equal(missingStatus.status, 303);
      assert.equal(missingStatus.headers.get('location'), '/admin?error=not_found');

      const delRes = await fetch(`${base}/admin/issues/1/delete`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ _csrf: csrfToken }),
        redirect: 'manual',
      });
      assert.equal(delRes.status, 303);
      assert.equal(state.issues.length, 0);
      assert.deepEqual(state.deletedPhotos, ['issues/abc.jpg']);

      const logoutRes = await fetch(`${base}/admin/logout`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ _csrf: csrfToken }),
        redirect: 'manual',
      });
      assert.equal(logoutRes.status, 303);
      assert.equal(logoutRes.headers.get('location'), '/');
    });
  });

  it('serves self-hosted UI assets, strict security headers, and blocks cross-origin POSTs', async () => {
    const { db, storage } = makeStubs();
    const app = createApp({ config: makeConfig(), db, storage });

    await withServer(app, async (base) => {
      const homeRes = await fetch(`${base}/`);
      assert.equal(homeRes.status, 200);
      assert.equal(homeRes.headers.get('x-powered-by'), null);
      assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(homeRes.headers.get('referrer-policy'), 'same-origin');
      const csp = homeRes.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src 'self'/);
      assert.match(csp, /style-src 'self'/);
      assert.match(csp, /img-src 'self' https:\/\/cdn\.demo\.qzz\.io/);
      assert.match(csp, /frame-ancestors 'none'/);

      const html = await homeRes.text();
      assert.match(html, /href="\/styles\.css"/);
      assert.match(html, /src="\/app\.js"/);
      assert.doesNotMatch(html, /cdn\.jsdelivr\.net/);
      assert.match(html, /data-filter-status=/);

      const cssRes = await fetch(`${base}/styles.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

      const jsRes = await fetch(`${base}/app.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);

      const loginPage = await fetch(`${base}/admin/login`);
      assert.equal(loginPage.status, 200);
      assert.match(loginPage.headers.get('cache-control') || '', /no-store/i);
      const loginHtml = await loginPage.text();
      assert.match(loginHtml, /Login Panel Admin/);
      assert.match(loginHtml, /data-toggle-password/);

      // Allowlisted admin notice/error flags only (no reflected query injection)
      const okLoginForNotice = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'supersecretpassword' }),
        redirect: 'manual',
      });
      const cookie = okLoginForNotice.headers.get('set-cookie').split(';')[0];
      const noticeRes = await fetch(`${base}/admin?notice=updated&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E`, {
        headers: { cookie },
      });
      assert.equal(noticeRes.status, 200);
      const noticeHtml = await noticeRes.text();
      assert.match(noticeHtml, /Status laporan berhasil diperbarui\./);
      assert.doesNotMatch(noticeHtml, /<script>alert\(1\)<\/script>/);

      // Cross-site POST blocked with 403
      const crossOrigin = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://evil.example',
        },
        body: new URLSearchParams({ username: 'admin', password: 'supersecretpassword' }),
      });
      assert.equal(crossOrigin.status, 403);

      const crossFetch = await fetch(`${base}/issues`, {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'cross-site',
        },
      });
      assert.equal(crossFetch.status, 403);
    });
  });

  it('enforces stricter rate limit on failed admin login attempts without locking out valid logins', async () => {
    const { db, storage } = makeStubs();
    const app = createApp({
      config: makeConfig(),
      db,
      storage,
      rateLimitMax: 20,
      loginRateLimitMax: 3,
    });

    await withServer(app, async (base) => {
      // Valid login should not consume failed-attempt budget
      const ok1 = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'supersecretpassword' }),
        redirect: 'manual',
      });
      assert.equal(ok1.status, 303);

      // 3 failed logins allowed (401), 4th blocked (429)
      for (let i = 0; i < 3; i++) {
        const bad = await fetch(`${base}/admin/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ username: 'admin', password: 'wrong' }),
        });
        assert.equal(bad.status, 401);
      }

      const blocked = await fetch(`${base}/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'supersecretpassword' }),
      });
      assert.equal(blocked.status, 429);
    });
  });

  it('renders and enforces Cloudflare Turnstile on public issue submission when configured', async () => {
    const { state, db, storage } = makeStubs();
    const verifyCalls = [];
    const app = createApp({
      config: makeConfig({
        turnstileSiteKey: '0x4AAAAAAATESTSITEKEY',
        turnstileSecretKey: '0x4AAAAAAATESTSECRET',
      }),
      db,
      storage,
      verifyTurnstile: async (args) => {
        verifyCalls.push(args);
        return { success: args.token === 'valid-turnstile-token', errorCodes: [] };
      },
    });
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    await withServer(app, async (base) => {
      const homeRes = await fetch(`${base}/`);
      assert.equal(homeRes.status, 200);
      const csp = homeRes.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
      assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);

      const html = await homeRes.text();
      assert.match(html, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
      assert.match(html, /class="cf-turnstile"/);
      assert.match(html, /data-sitekey="0x4AAAAAAATESTSITEKEY"/);
      const photoIdx = html.indexOf('name="photo"');
      const turnstileIdx = html.indexOf('class="cf-turnstile"');
      const submitIdx = html.indexOf('Kirim Laporan');
      assert.ok(photoIdx > -1 && turnstileIdx > photoIdx && submitIdx > turnstileIdx);

      // Missing/invalid Turnstile token is rejected before S3 upload or DB write
      const badForm = new FormData();
      badForm.set('title', 'AC Mati');
      badForm.set('location', 'Ruang 101');
      badForm.set('description', 'Tidak menyala');
      badForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      badForm.set('cf-turnstile-response', 'invalid-token');

      const badRes = await fetch(`${base}/issues`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': '198.51.100.77' },
        body: badForm,
      });
      assert.equal(badRes.status, 400);
      const badHtml = await badRes.text();
      assert.match(badHtml, /CAPTCHA/i);
      assert.match(badHtml, /value="AC Mati"/);
      assert.equal(state.uploaded.length, 0);
      assert.equal(state.issues.length, 1);

      // Valid Turnstile token succeeds
      const okForm = new FormData();
      okForm.set('title', 'Proyektor Rusak');
      okForm.set('location', 'Lab 3');
      okForm.set('description', 'Gambar buram');
      okForm.set('photo', new Blob([jpegBytes], { type: 'image/jpeg' }), 'bukti.jpg');
      okForm.set('cf-turnstile-response', 'valid-turnstile-token');

      const okRes = await fetch(`${base}/issues`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': '198.51.100.77' },
        body: okForm,
        redirect: 'manual',
      });
      assert.equal(okRes.status, 303);
      assert.equal(okRes.headers.get('location'), '/?submitted=1');
      assert.equal(state.uploaded.length, 1);
      assert.equal(state.issues.length, 2);
      assert.equal(verifyCalls.length, 2);
      assert.equal(verifyCalls[1].secretKey, '0x4AAAAAAATESTSECRET');
      assert.equal(verifyCalls[1].remoteIp, '198.51.100.77');
    });
  });
});
