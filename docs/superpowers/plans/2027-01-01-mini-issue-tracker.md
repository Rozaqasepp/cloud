# Mini Issue Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and containerize a stateless 3-tier Mini Issue Tracker (Node.js Express + EJS, PostgreSQL, RustFS S3-compatible storage, Caddy reverse proxy, and GitHub Actions CI/CD to GHCR/VPS) ready for UAS Cloud Computing deployment and live demo.

**Architecture:** Persistent services (`postgres:16-alpine` and `rustfs/rustfs:latest`) live in `compose.data.yml` with named volumes, while `caddy:2-alpine` and the Express `app` container live in `compose.app.yml` connected via external bridge network `tracker_net`. The Express app stores issue metadata in PostgreSQL, streams validated <=2 MB photos to RustFS using `@aws-sdk/client-s3` (`forcePathStyle: true`), renders image URLs via `PUBLIC_STORAGE_BASE_URL` (`https://cdn.<domain>.qzz.io`), and authenticates the single `.env` admin via stateless HMAC-SHA256 signed `httpOnly` cookies.

**Tech Stack:** Node.js 22 (ESM, built-in `node:test`), Express 4, EJS, Pico.css v2 (CDN), `pg`, `@aws-sdk/client-s3`, `multer`, `express-rate-limit`, PostgreSQL 16, RustFS, Caddy 2, Docker Compose v2, GitHub Actions.

**Spec:** [2027-01-01-mini-issue-tracker-design.md](../specs/2027-01-01-mini-issue-tracker-design.md)

## Global Constraints

- Base container runtime: `node:22-alpine` running as a non-root user; no frontend build step (`vite`/`webpack`/`npm run build`).
- Persistent Tier 3 services (`postgres:16-alpine`, `rustfs/rustfs:latest`) must live in `compose.data.yml`; Tier 1 (`caddy:2-alpine`) and Tier 2 (`app` with `mem_limit: 256m`) must live in `compose.app.yml`, joined by external Docker network `tracker_net`.
- Never use `minio/minio`; all S3 calls against RustFS must use `forcePathStyle: true` and `region: "us-east-1"` (default).
- `cdn.<domain>.qzz.io` in `Caddyfile` must only proxy `GET` and `HEAD` requests on `/issues/*` to `rustfs:9000` using Cloudflare Origin certs (`/certs/origin.pem`, `/certs/origin.key`).
- Admin sessions must be stateless HMAC-SHA256 signed `httpOnly` cookies (`COOKIE_SECRET` from `.env`, no in-memory session store).
- Uploaded photos must be <= 2 MB (`2 * 1024 * 1024` bytes) and validated by magic bytes for JPEG, PNG, or WebP only (reject SVG/HTML).
- GitHub Actions builds/pushes `ghcr.io/<owner>/<repo>:latest` and deploys via SSH updating `compose.app.yml` and `Caddyfile` without overwriting VPS `.env`, `compose.data.yml`, or `/certs`.

## Review Focus

- Spoofed `Content-Type` or polyglot upload (e.g., SVG/HTML file labeled `image/jpeg`): must be rejected with HTTP `400` by magic-byte inspection before any S3 upload occurs.
- PostgreSQL insert failure after S3 `PutObject` succeeds: must trigger compensating `deletePhoto(photoKey)` so no orphan objects remain in RustFS, returning HTTP `500`.
- Timing-safe password check with differing lengths and tampered/expired signed cookies: `verifyAdminCredentials` must return `false` without throwing `RangeError`, and invalid/expired cookies must fail closed (`401`/redirect to `/admin/login`).
- Oversized upload (> 2 MB) or missing form fields (`title`, `description`, `location`, `photo`): Express must catch `MulterError` and validation failures cleanly with HTTP `400`/`413` user-friendly messages instead of crashing.
- Partial outage in `/health` (PostgreSQL down or RustFS down): must catch connection errors and return HTTP `503` JSON with `"status": "degraded"` and exact per-dependency status.

---

## File Structure

- `package.json`, `.gitignore`, `.env.example` — ESM package manifest (`"type": "module"`), scripts (`start`, `test`), git ignore rules, and env template.
- `src/config.js` — `loadConfig(env)` parsing and validating all required `.env` variables with sensible local defaults where safe.
- `src/utils/imageValidator.js` — `detectImageType(buffer)` magic-byte detector returning `{ ext, mime }` or `null`.
- `src/utils/authCookie.js` — `verifyAdminCredentials`, `signSessionCookie`, `verifySessionCookie`, and cookie name constant.
- `src/services/db.js` — `createDbService(pool)` encapsulating `initDatabase`, `createIssue`, `listIssues`, `updateIssueStatus`, `deleteIssue`, `pingDatabase`.
- `src/services/storage.js` — `createS3Client(config)` and `createStorageService(s3Client, bucket)` encapsulating `initBucket`, `uploadPhoto`, `deletePhoto`, `pingStorage`.
- `src/app.js` — `createApp({ config, db, storage, logger })` configuring Express, `trust proxy`, rate limiters, Multer, public/admin/health routes, and Multer/error middleware.
- `src/server.js` — Production entrypoint wiring `loadConfig`, `pg.Pool`, `S3Client`, `initDatabase`, `initBucket`, and HTTP server graceful shutdown.
- `src/views/partials/header.ejs`, `src/views/partials/footer.ejs`, `src/views/index.ejs`, `src/views/admin-login.ejs`, `src/views/admin.ejs` — Responsive SSR templates using Pico.css v2 CDN.
- `test/utils.test.js`, `test/services.test.js`, `test/routes.test.js` — Unit and HTTP integration tests using `node:test`, `node:assert/strict`, and native `fetch`.
- `Dockerfile`, `.dockerignore` — Non-root `node:22-alpine` image.
- `compose.data.yml`, `compose.app.yml`, `Caddyfile` — Docker Compose stacks and Caddy reverse proxy config.
- `.github/workflows/deploy.yml`, `README.md` — CI/CD workflow and complete VPS provisioning + UAS demo runbook.

---

### Task 1: Project Scaffolding, Config, & Security Utilities

**Files:**
- Create: `package.json`, `.gitignore`, `.env.example`
- Create: `src/config.js`
- Create: `src/utils/imageValidator.js`
- Create: `src/utils/authCookie.js`
- Test: `test/utils.test.js`

**Interfaces:**
- Produces:
  - `loadConfig(env = process.env) -> Config` (`port`, `trustProxy`, `isProd`, `appBaseUrl`, `publicStorageBaseUrl`, `databaseUrl`, `s3Endpoint`, `s3Region`, `s3Bucket`, `s3AccessKey`, `s3SecretKey`, `adminUsername`, `adminPassword`, `cookieSecret`)
  - `detectImageType(buffer: Buffer) -> { ext: 'jpg'|'png'|'webp', mime: 'image/jpeg'|'image/png'|'image/webp' } | null`
  - `verifyAdminCredentials(username: string, password: string, expectedUser: string, expectedPass: string) -> boolean`
  - `signSessionCookie(username: string, secret: string, ttlSeconds?: number, nowMs?: number) -> string`
  - `verifySessionCookie(token: string, secret: string, nowMs?: number) -> { username: string } | null`
  - `ADMIN_COOKIE_NAME = 'tracker_admin'`

- [ ] **Step 1: Initialize git repo, `package.json`, `.gitignore`, and `.env.example`**

Create `package.json` with `"type": "module"`, `"engines": { "node": ">=22" }`, scripts `"start": "node src/server.js"` and `"test": "node --test test/*.test.js"`, and dependencies: `express`, `ejs`, `pg`, `@aws-sdk/client-s3`, `multer`, `express-rate-limit`. Create `.gitignore` (`node_modules/`, `.env`, `certs/`, `.DS_Store`) and `.env.example` matching all keys in Spec Section 5.6 plus `APP_DOMAIN` (used by `Caddyfile`) and `APP_IMAGE` (used by `compose.app.yml`). Install dependencies with `npm install`.

- [ ] **Step 2: Write the failing unit tests in `test/utils.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { detectImageType } from '../src/utils/imageValidator.js';
import {
  verifyAdminCredentials,
  signSessionCookie,
  verifySessionCookie,
} from '../src/utils/authCookie.js';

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
    assert.equal(cfg.isProd, true);
    assert.equal(cfg.appBaseUrl, 'https://app.demo.qzz.io');
    assert.equal(cfg.publicStorageBaseUrl, 'https://cdn.demo.qzz.io');
  });

  it('throws if COOKIE_SECRET is shorter than 32 chars', () => {
    assert.throws(() => loadConfig({ COOKIE_SECRET: 'short' }), /COOKIE_SECRET/);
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
  });
});

describe('authCookie', () => {
  it('handles differing credential lengths safely without throwing', () => {
    assert.equal(verifyAdminCredentials('admin', 'short', 'admin', 'muchlongerpassword'), false);
    assert.equal(verifyAdminCredentials('admin', 'exactpass', 'admin', 'exactpass'), true);
    assert.equal(verifyAdminCredentials('wrong', 'exactpass', 'admin', 'exactpass'), false);
  });

  it('signs, verifies, and rejects tampered or expired tokens', () => {
    const secret = 'x'.repeat(32);
    const now = 1_700_000_000_000;
    const token = signSessionCookie('admin', secret, 3600, now);
    assert.deepEqual(verifySessionCookie(token, secret, now + 1000), { username: 'admin' });
    assert.equal(verifySessionCookie(token, secret, now + 3601 * 1000), null);
    assert.equal(verifySessionCookie(`${token}tamper`, secret, now + 1000), null);
    assert.equal(verifySessionCookie('', secret, now), null);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test test/utils.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `../src/config.js`.

- [ ] **Step 4: Implement `src/config.js`, `src/utils/imageValidator.js`, and `src/utils/authCookie.js`**

- In `src/config.js`: export `loadConfig(env = process.env)`. Strip trailing `/` from `APP_BASE_URL` and `PUBLIC_STORAGE_BASE_URL`, parse `PORT` (default `3000`) and `TRUST_PROXY` (default `1`), enforce non-empty `DATABASE_URL`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `COOKIE_SECRET` (`length >= 32`).
- In `src/utils/imageValidator.js`: export `detectImageType(buffer)` checking JPEG (`FF D8 FF` + min length 4), PNG (`89 50 4E 47 0D 0A 1A 0A`), and WebP (`RIFF` at offset 0 + `WEBP` at offset 8, min length 12).
- In `src/utils/authCookie.js`: export `ADMIN_COOKIE_NAME = 'tracker_admin'`, `verifyAdminCredentials` (hash both sides with SHA-256 before `crypto.timingSafeEqual` so differing lengths never leak or throw), `signSessionCookie` (base64url JSON payload `{ u, exp }` + `.` + base64url HMAC-SHA256 signature), and `verifySessionCookie` (constant-time signature comparison + expiry check).

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test test/utils.test.js`
Expected: PASS (all 6 tests passing).

- [ ] **Step 6: Commit**

```bash
git init
git add package.json package-lock.json .gitignore .env.example src/config.js src/utils/imageValidator.js src/utils/authCookie.js test/utils.test.js
git commit -m "feat: scaffold project config and security utilities"
```

---

### Task 2: PostgreSQL & RustFS S3 Service Layers

**Files:**
- Create: `src/services/db.js`
- Create: `src/services/storage.js`
- Test: `test/services.test.js`

**Interfaces:**
- Consumes: `Config` from Task 1 (`s3Bucket`, `s3Endpoint`, `s3Region`, `s3AccessKey`, `s3SecretKey`).
- Produces:
  - `ALLOWED_STATUSES = ['Menunggu', 'Diproses', 'Selesai']`
  - `createDbService(pool)` returning `{ initDatabase(), createIssue({ title, description, location, photoKey }), listIssues(limit = 50), updateIssueStatus(id, status), deleteIssue(id), pingDatabase() }`
  - `createS3Client(config)` returning configured `@aws-sdk/client-s3` `S3Client` (`forcePathStyle: true`)
  - `createStorageService(s3Client, bucket)` returning `{ initBucket(), uploadPhoto({ key, body, contentType }), deletePhoto(key), pingStorage() }`

- [ ] **Step 1: Write the failing tests in `test/services.test.js`**

Write tests using mock `pool.query` and mock `s3Client.send`:
- `initDatabase()` executes `CREATE TABLE IF NOT EXISTS issues` with `CHECK (status IN ('Menunggu', 'Diproses', 'Selesai'))`.
- `createIssue` inserts trimmed fields and returns the created row; `updateIssueStatus` rejects statuses outside `ALLOWED_STATUSES` before querying; `deleteIssue(id)` uses `DELETE FROM issues WHERE id = $1 RETURNING id, photo_key` and returns `null` when `rowCount === 0`.
- `pingDatabase()` runs `SELECT 1`.
- `createS3Client` sets `forcePathStyle: true` and `region: 'us-east-1'`.
- `initBucket()` handles existing bucket (`HeadBucket` succeeds -> skips `CreateBucket`) OR missing bucket (`HeadBucket` throws `404`/`NotFound` -> calls `CreateBucket`), and always applies `PutBucketPolicy` granting `s3:GetObject` on `arn:aws:s3:::<bucket>/*` for `Principal: "*"`.
- `uploadPhoto`, `deletePhoto`, and `pingStorage` issue `PutObjectCommand`, `DeleteObjectCommand`, and `HeadBucketCommand` with expected parameters.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/services.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND`.

- [ ] **Step 3: Implement `src/services/db.js` and `src/services/storage.js`**

- In `src/services/db.js`: implement `ALLOWED_STATUSES` and `createDbService(pool)` with parameterized SQL queries (`$1..$4`), schema creation matching Spec Section 5.3, and `updated_at = NOW()` on status updates.
- In `src/services/storage.js`: implement `createS3Client(config)` using `endpoint: config.s3Endpoint`, `region: config.s3Region`, `forcePathStyle: true`, and `credentials`, plus `createStorageService(s3Client, bucket)` implementing `initBucket`, `uploadPhoto`, `deletePhoto`, and `pingStorage`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/services.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/db.js src/services/storage.js test/services.test.js
git commit -m "feat: add PostgreSQL and RustFS S3 service layers"
```

---

### Task 3: Express App, Routes, Rate Limiting, Views, & Entrypoint

**Files:**
- Create: `src/app.js`
- Create: `src/server.js`
- Create: `src/views/partials/header.ejs`, `src/views/partials/footer.ejs`
- Create: `src/views/index.ejs`, `src/views/admin-login.ejs`, `src/views/admin.ejs`
- Test: `test/routes.test.js`

**Interfaces:**
- Consumes: Task 1 (`loadConfig`, `detectImageType`, `verifyAdminCredentials`, `signSessionCookie`, `verifySessionCookie`, `ADMIN_COOKIE_NAME`) and Task 2 (`ALLOWED_STATUSES`, `createDbService`, `createS3Client`, `createStorageService`).
- Produces: `createApp({ config, db, storage, rateLimitMax = 20 }) -> Express.Application`

- [ ] **Step 1: Write the failing HTTP integration tests in `test/routes.test.js`**

Start `createApp` on an ephemeral port (`server = app.listen(0)`) with in-memory/mock `db` and `storage` stubs, testing with native `fetch` + `FormData`:
1. `GET /health`: returns HTTP `200` `{ status: 'ok', database: 'connected', storage: 'connected', uptimeSeconds }` when both pings resolve; returns HTTP `503` `{ status: 'degraded', database: 'error', storage: 'connected', ... }` when `pingDatabase` rejects (and likewise when `pingStorage` rejects).
2. `GET /`: returns HTTP `200` HTML listing issues with `<img src="https://cdn.demo.qzz.io/issues/abc.jpg">` and escapes HTML in `title`/`description` (`<script>` rendered as `&lt;script&gt;`).
3. `POST /issues` valid JPEG upload: uploads to S3 (`issues/<uuid>.jpg`), saves row in DB, redirects `303` to `/?submitted=1`.
4. `POST /issues` spoofed SVG labeled `image/jpeg`: returns HTTP `400` and never calls `storage.uploadPhoto` or `db.createIssue`.
5. `POST /issues` oversized file (> 2 MB) or missing required text field: returns HTTP `413` (on `LIMIT_FILE_SIZE`) or `400` cleanly without crashing.
6. `POST /issues` DB insert throws after S3 upload: triggers `storage.deletePhoto` for the uploaded key and returns HTTP `500`.
7. Admin flow:
   - `GET /admin` without cookie redirects `302` to `/admin/login`.
   - `POST /admin/login` with wrong credentials returns `401` and sets no cookie; with valid `.env` credentials sets `httpOnly` signed cookie and redirects `303` to `/admin`.
   - Reusing that cookie on a **brand-new `createApp` instance** (simulating container restart) still grants `200` on `GET /admin`.
   - `POST /admin/issues/:id/status` updates status and redirects to `/admin`; `POST /admin/issues/:id/delete` deletes DB row and calls `storage.deletePhoto(photo_key)`.
   - `POST /admin/logout` clears cookie and redirects to `/`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/routes.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND`.

- [ ] **Step 3: Implement `src/views/**`, `src/app.js`, and `src/server.js`**

- Views: clean responsive SSR templates using Pico.css v2 CDN (`https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.min.css`), escaping all user content with `<%= %>`, rendering images from `${publicStorageBaseUrl}/${issue.photo_key}`, and showing status badges (`Menunggu`, `Diproses`, `Selesai`).
- `src/app.js`: configure `app.set('trust proxy', config.trustProxy)`, `express.urlencoded({ extended: false })`, `express-rate-limit` on `POST /issues` and `POST /admin/login`, `multer` memory storage (`limits: { fileSize: 2 * 1024 * 1024 }`), cookie parser helper reading `req.headers.cookie`, routes above, and dedicated error handler mapping `MulterError('LIMIT_FILE_SIZE')` to `413`.
- `src/server.js`: connect `pg.Pool` + `createS3Client`, retry `initDatabase()` and `initBucket()` briefly on startup (up to 5 attempts, 2s apart, in case Postgres/RustFS are still warming up), then listen on `config.port` and handle `SIGTERM`/`SIGINT`.

- [ ] **Step 4: Run all tests to verify they pass**

Run: `npm test`
Expected: PASS (all tests in `test/*.test.js` passing).

- [ ] **Step 5: Commit**

```bash
git add src/app.js src/server.js src/views test/routes.test.js
git commit -m "feat: implement Express routes, SSR views, and integration tests"
```

---

### Task 4: Dockerfile, Separated Docker Compose Stacks, & Caddyfile

**Files:**
- Create: `Dockerfile`, `.dockerignore`
- Create: `compose.data.yml`
- Create: `compose.app.yml`
- Create: `Caddyfile`
- Test: `test/infra.test.js`

**Interfaces:**
- Consumes: `src/server.js` entrypoint (`npm start`), port `3000`, env vars from `.env.example`.
- Produces: Production container image definition, `compose.data.yml` (`postgres` + `rustfs` on `tracker_net`), `compose.app.yml` (`caddy` + `app` on `tracker_net`), and `Caddyfile` (`app.{$APP_DOMAIN}` + `cdn.{$APP_DOMAIN}`).

- [ ] **Step 1: Write infrastructure contract test in `test/infra.test.js`**

Write assertions verifying:
- `Dockerfile` uses `node:22-alpine`, sets non-root `USER`, copies `package*.json` before `src/`, uses `npm ci --omit=dev`.
- `compose.data.yml` defines `postgres:16-alpine` and `rustfs/rustfs:latest` (no `minio/minio`), named volumes (`pg_data`, `rustfs_data`), `rustfs` console bound to `127.0.0.1:9001:9001`, and external network `tracker_net`.
- `compose.app.yml` defines `caddy:2-alpine` (`80:80`, `443:443`) and `app` (`mem_limit: 256m`, `ghcr.io/` image, `env_file: .env`) on external network `tracker_net`, and contains neither `postgres` nor `rustfs`.
- `Caddyfile` defines `app.{$APP_DOMAIN}` -> `reverse_proxy app:3000` with `max_size 3MB`, `cdn.{$APP_DOMAIN}` restricting `GET`/`HEAD` on `/issues/*` -> `reverse_proxy rustfs:9000` (`header_up Host rustfs:9000`) and responding `403` otherwise, and `tls /certs/origin.pem /certs/origin.key`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/infra.test.js`
Expected: FAIL with `ENOENT`.

- [ ] **Step 3: Create `Dockerfile`, `.dockerignore`, `compose.data.yml`, `compose.app.yml`, and `Caddyfile`**

- `Dockerfile`: `FROM node:22-alpine`, `WORKDIR /app`, `COPY package*.json ./`, `RUN npm ci --omit=dev`, `COPY src ./src`, `USER node`, `EXPOSE 3000`, `CMD ["node", "src/server.js"]`.
- `.dockerignore`: ignore `node_modules`, `.git`, `.env`, `docs`, `test`, `certs`.
- `compose.data.yml`: Tier 3 services (`postgres` with `pg_isready` healthcheck + `rustfs` with `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY` from `.env`, `RUSTFS_CONSOLE_ENABLE=true`, command `/data`) attached to `tracker_net`.
- `compose.app.yml`: `caddy` + `app` (`image: ${APP_IMAGE:-ghcr.io/owner/repo:latest}`, `mem_limit: 256m`, `restart: unless-stopped`, `env_file: .env`) attached to `tracker_net`.
- `Caddyfile`: routes `app.{$APP_DOMAIN}` and `cdn.{$APP_DOMAIN}` using `/certs/origin.pem` and `/certs/origin.key`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: PASS (all unit, route, and infra contract tests pass).

- [ ] **Step 5: Commit**

```bash
git add Dockerfile .dockerignore compose.data.yml compose.app.yml Caddyfile test/infra.test.js
git commit -m "chore: add Dockerfile, split compose stacks, and Caddyfile"
```

---

### Task 5: GitHub Actions CI/CD Workflow & VPS Provisioning/Demo Runbook

**Files:**
- Create: `.github/workflows/deploy.yml`
- Create: `README.md`
- Modify: `test/infra.test.js`

**Interfaces:**
- Consumes: `Dockerfile`, `compose.app.yml`, `Caddyfile`, `compose.data.yml`, `.env.example`, and `npm test`.
- Produces: Automated GitHub Actions CI/CD pipeline (`test` -> `build-and-push` to `ghcr.io` -> `deploy` to VPS via SSH) and complete Indonesian/bilingual VPS + Cloudflare + Webmin + UAS demo guide in `README.md`.

- [ ] **Step 1: Extend `test/infra.test.js` with failing assertions for `.github/workflows/deploy.yml` and `README.md`**

Assert that `.github/workflows/deploy.yml`:
- Triggers on `push` to `main`.
- Runs `npm ci` and `npm test` before building/pushing to `ghcr.io`.
- Uses GitHub Secrets (`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`) to sync `compose.app.yml` + `Caddyfile` (never `.env` or `compose.data.yml`), runs `docker compose -f compose.app.yml pull app` and `up -d app caddy`, and curls `/health`.
Assert that `README.md` documents: DigitalPlat `qzz.io` + Cloudflare `Full (strict)` + Origin Certificate setup, Ubuntu 24.04 + 1 GB swap + Docker + standalone Webmin (`10000`), `tracker_net` + `compose.data.yml` initial start, GitHub Secrets list, and all 4 UAS presentation proof commands (`docker compose -f compose.app.yml down && up -d`, `docker stats`, `free -h`, right-click `cdn.` URL).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/infra.test.js`
Expected: FAIL on missing `.github/workflows/deploy.yml` and `README.md`.

- [ ] **Step 3: Create `.github/workflows/deploy.yml` and `README.md`**

- In `.github/workflows/deploy.yml`:
  - `test` job (`ubuntu-latest`, Node 22, `npm ci && npm test`).
  - `build` job (`needs: test`, `permissions: packages: write, contents: read`, logs into `ghcr.io` with `${{ secrets.GITHUB_TOKEN }}`, builds & pushes `ghcr.io/${{ github.repository }}:latest` and `:${{ github.sha }}` using `docker/build-push-action`).
  - `deploy` job (`needs: build`, copies `compose.app.yml` and `Caddyfile` via `scp` or SSH heredoc to `/opt/issue-tracker/`, updates `APP_IMAGE` or pulls `ghcr.io/${{ github.repository }}:latest`, runs `docker compose -f compose.app.yml pull app && docker compose -f compose.app.yml up -d app caddy`, and verifies `https://app.<domain>/health` or local container health).
- In `README.md`: write a clear, copy-paste-ready runbook covering initial VPS setup (Ubuntu 24.04 LTS, swap 1 GB, Docker Engine, standalone Webmin, UFW), Cloudflare Origin Cert placement at `/opt/issue-tracker/certs/`, `.env` setup, `docker network create tracker_net`, `docker compose -f compose.data.yml up -d`, GitHub Actions Secrets (`VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, `APP_DOMAIN`, optional `GHCR_TOKEN`), and the 4 UAS demo steps.

- [ ] **Step 4: Run full test suite and verify everything passes**

Run: `npm test`
Expected: PASS (0 failures across all test files).

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/deploy.yml README.md test/infra.test.js
git commit -m "ci: add GitHub Actions GHCR deploy workflow and VPS runbook"
```
