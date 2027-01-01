import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readRootFile(relPath) {
  return fs.readFile(path.join(root, relPath), 'utf8');
}

describe('Container & Reverse Proxy Infrastructure', () => {
  it('Dockerfile uses node:22-alpine, non-root user, and production npm ci', async () => {
    const dockerfile = await readRootFile('Dockerfile');
    assert.match(dockerfile, /FROM node:22-alpine/);
    assert.match(dockerfile, /COPY package\*\.json/);
    assert.match(dockerfile, /npm ci --omit=dev/);
    assert.match(dockerfile, /USER node/);
    assert.match(dockerfile, /EXPOSE 3000/);
  });

  it('compose.data.yml defines postgres and rustfs without minio on tracker_net', async () => {
    const dataCompose = await readRootFile('compose.data.yml');
    assert.match(dataCompose, /postgres:16-alpine/);
    assert.match(dataCompose, /rustfs\/rustfs:latest/);
    assert.doesNotMatch(dataCompose, /minio\/minio/i);
    assert.match(dataCompose, /pg_data:/);
    assert.match(dataCompose, /rustfs_data:/);
    assert.match(dataCompose, /127\.0\.0\.1:9001:9001/);
    assert.match(dataCompose, /tracker_net:/);
    assert.match(dataCompose, /external:\s*true/);
  });

  it('compose.app.yml defines caddy and mem-limited app only on tracker_net', async () => {
    const appCompose = await readRootFile('compose.app.yml');
    assert.match(appCompose, /caddy:2-alpine/);
    assert.match(appCompose, /"80:80"/);
    assert.match(appCompose, /"443:443"/);
    assert.match(appCompose, /ghcr\.io\//);
    assert.match(appCompose, /mem_limit:\s*256m/);
    assert.match(appCompose, /env_file:/);
    assert.match(appCompose, /tracker_net:/);
    assert.doesNotMatch(appCompose, /postgres:16-alpine/);
    assert.doesNotMatch(appCompose, /rustfs\/rustfs/);
  });

  it('Caddyfile routes app and restricts cdn to GET/HEAD on /issues/* with Origin Cert', async () => {
    const caddyfile = await readRootFile('Caddyfile');
    assert.match(caddyfile, /app\.\{\$APP_DOMAIN\}/);
    assert.match(caddyfile, /reverse_proxy app:3000/);
    assert.match(caddyfile, /max_size 3MB/);
    assert.match(caddyfile, /cdn\.\{\$APP_DOMAIN\}/);
    assert.match(caddyfile, /method GET HEAD/);
    assert.match(caddyfile, /path \/issues\/\*/);
    assert.match(caddyfile, /reverse_proxy rustfs:9000/);
    assert.match(caddyfile, /header_up Host rustfs:9000/);
    assert.match(caddyfile, /respond 403/);
    assert.match(caddyfile, /tls \/certs\/origin\.pem \/certs\/origin\.key/);
  });
});

describe('CI/CD Workflow & VPS Runbook', () => {
  it('.github/workflows/deploy.yml tests, pushes to GHCR, and deploys app/Caddyfile without overwriting .env or compose.data.yml', async () => {
    const workflow = await readRootFile('.github/workflows/deploy.yml');
    assert.match(workflow, /branches:\s*\[main\]|-\s*main/);
    assert.match(workflow, /npm ci/);
    assert.match(workflow, /npm test/);
    assert.match(workflow, /ghcr\.io/);
    assert.match(workflow, /VPS_HOST/);
    assert.match(workflow, /VPS_USER/);
    assert.match(workflow, /VPS_SSH_KEY/);
    assert.match(workflow, /compose\.app\.yml/);
    assert.match(workflow, /Caddyfile/);
    assert.match(workflow, /docker compose -f compose\.app\.yml pull app/);
    assert.match(workflow, /docker compose -f compose\.app\.yml up -d app caddy/);
    assert.match(workflow, /\/health/);
    assert.doesNotMatch(workflow, /scp.*\.env\b/i);
    assert.doesNotMatch(workflow, /scp.*compose\.data\.yml/i);
  });

  it('README.md documents DigitalPlat/Cloudflare, Ubuntu/swap/Webmin, compose.data.yml, secrets, and all 4 UAS demo proofs', async () => {
    const readme = await readRootFile('README.md');
    assert.match(readme, /qzz\.io/);
    assert.match(readme, /Full \(strict\)/i);
    assert.match(readme, /Origin Certificate/i);
    assert.match(readme, /Ubuntu 24\.04/i);
    assert.match(readme, /swap/i);
    assert.match(readme, /Webmin/i);
    assert.match(readme, /10000/);
    assert.match(readme, /docker network create tracker_net/);
    assert.match(readme, /compose\.data\.yml/);
    assert.match(readme, /VPS_HOST/);
    assert.match(readme, /VPS_SSH_KEY/);
    assert.match(readme, /docker compose -f compose\.app\.yml down/);
    assert.match(readme, /docker stats/);
    assert.match(readme, /free -h/);
    assert.match(readme, /cdn\./);
  });
});

describe('Final Review Infra Hardening', () => {
  it('deploy.yml forwards GHCR/APP_DOMAIN env vars over stdin, reloads Caddy, and retries /health', async () => {
    const workflow = await readRootFile('.github/workflows/deploy.yml');
    assert.match(workflow, /printf\s+'GHCR_TOKEN=%q\\nGHCR_USER=%q\\nAPP_DOMAIN=%q\\n'/);
    assert.match(workflow, /exec -T caddy caddy reload --config \/etc\/caddy\/Caddyfile/);
    assert.match(workflow, /for i in \$\(seq 1 15\)/);
  });

  it('Caddyfile sets nosniff and CSP sandbox headers on cdn media responses', async () => {
    const caddyfile = await readRootFile('Caddyfile');
    assert.match(caddyfile, /header X-Content-Type-Options nosniff/);
    assert.match(caddyfile, /header Content-Security-Policy "default-src 'none'; sandbox"/);
  });

  it('Caddyfile sets HSTS and core security headers on app responses', async () => {
    const caddyfile = await readRootFile('Caddyfile');
    assert.match(caddyfile, /Strict-Transport-Security/);
    assert.match(caddyfile, /X-Frame-Options\s+DENY/);
    assert.match(caddyfile, /Referrer-Policy\s+same-origin/);
    assert.match(caddyfile, /-Server/);
  });

  it('README.md documents restricting 80/443 to Cloudflare IPs against CF-Connecting-IP spoofing', async () => {
    const readme = await readRootFile('README.md');
    assert.match(readme, /CF-Connecting-IP/i);
    assert.match(readme, /cloudflare\.com\/ips/i);
  });
});
