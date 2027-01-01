import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { ALLOWED_STATUSES } from './services/db.js';
import {
  ADMIN_COOKIE_NAME,
  createCsrfToken,
  signSessionCookie,
  verifyAdminCredentials,
  verifyCsrfToken,
  verifySessionCookie,
} from './utils/authCookie.js';
import { detectImageType } from './utils/imageValidator.js';
import { verifyTurnstileToken } from './utils/turnstile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_DESCRIPTION_LENGTH = 2000;

const ADMIN_NOTICES = {
  updated: 'Status laporan berhasil diperbarui.',
  deleted: 'Laporan dan foto bukti berhasil dihapus.',
};

const ADMIN_ERRORS = {
  not_found: 'Laporan tidak ditemukan atau sudah dihapus.',
};

function summarizeIssues(issues) {
  const counts = { total: issues.length, menunggu: 0, diproses: 0, selesai: 0 };
  for (const issue of issues) {
    if (issue.status === 'Menunggu') counts.menunggu += 1;
    else if (issue.status === 'Diproses') counts.diproses += 1;
    else if (issue.status === 'Selesai') counts.selesai += 1;
  }
  return counts;
}

function buildCspHeader(publicStorageBaseUrl, turnstileEnabled = false) {
  let storageOrigin = '';
  try {
    const parsed = new URL(publicStorageBaseUrl);
    if (parsed.origin && parsed.origin !== 'null') {
      storageOrigin = parsed.origin;
    }
  } catch {
    storageOrigin = '';
  }
  const imgSrc = ["'self'", storageOrigin, 'blob:', 'data:'].filter(Boolean).join(' ');
  const scriptSrc = turnstileEnabled
    ? "script-src 'self' https://challenges.cloudflare.com"
    : "script-src 'self'";
  const frameSrc = turnstileEnabled
    ? 'frame-src https://challenges.cloudflare.com'
    : "frame-src 'none'";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self'",
    `img-src ${imgSrc}`,
    "font-src 'self'",
    "connect-src 'self'",
    frameSrc,
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
}

function verifySameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite === 'cross-site') {
    return res.status(403).send('Permintaan lintas situs ditolak.');
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim() !== '') {
    const host = req.get('host');
    try {
      const parsedOrigin = new URL(origin);
      if (!host || parsedOrigin.host.toLowerCase() !== host.toLowerCase()) {
        return res.status(403).send('Origin permintaan tidak valid.');
      }
    } catch {
      return res.status(403).send('Origin permintaan tidak valid.');
    }
  }
  return next();
}

function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
}

function parseCookies(header) {
  const result = {};
  if (!header || typeof header !== 'string') return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim();
  }
  return req.ip || 'unknown';
}

/**
 * Create the Express application with injected DB and S3 services.
 */
export function createApp({
  config,
  db,
  storage,
  rateLimitMax = 20,
  loginRateLimitMax = Math.min(rateLimitMax, 5),
  verifyTurnstile = verifyTurnstileToken,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  const turnstileEnabled = Boolean(config.turnstileSiteKey && config.turnstileSecretKey);
  const cspHeader = buildCspHeader(config.publicStorageBaseUrl, turnstileEnabled);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', cspHeader);
    next();
  });
  app.use(verifySameOrigin);
  app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: config.isProd ? '1h' : 0,
  }));
  app.use(express.urlencoded({ extended: false }));
  app.use('/admin', noStore);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_PHOTO_BYTES,
      files: 1,
      fields: 10,
      fieldSize: 16 * 1024,
    },
  });

  const submitLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: rateLimitMax,
    keyGenerator: getClientIp,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Terlalu banyak pengiriman laporan, coba lagi beberapa menit lagi.',
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: loginRateLimitMax,
    skipSuccessfulRequests: true,
    keyGenerator: getClientIp,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Terlalu banyak percobaan login gagal, coba lagi nanti.',
  });

  async function renderIndex(res, { status = 200, error = null, submitted = false, form = {} } = {}) {
    const issues = await db.listIssues(50);
    return res.status(status).render('index', {
      issues,
      counts: summarizeIssues(issues),
      publicStorageBaseUrl: config.publicStorageBaseUrl,
      turnstileSiteKey: turnstileEnabled ? config.turnstileSiteKey : '',
      error,
      submitted,
      form,
      currentPath: '/',
    });
  }

  function requireAdmin(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[ADMIN_COOKIE_NAME];
    const session = verifySessionCookie(rawToken, config.cookieSecret);
    if (!session) {
      return res.redirect(302, '/admin/login');
    }
    req.admin = session;
    req.adminToken = rawToken;
    req.csrfToken = createCsrfToken(rawToken, config.cookieSecret);
    return next();
  }

  function requireCsrf(req, res, next) {
    const submittedToken = typeof req.body?._csrf === 'string' ? req.body._csrf : '';
    if (!verifyCsrfToken(submittedToken, req.adminToken, config.cookieSecret)) {
      return res
        .status(403)
        .send('Token keamanan (CSRF) tidak valid. Muat ulang halaman admin lalu coba lagi.');
    }
    return next();
  }

  app.get('/health', async (_req, res) => {
    const [dbCheck, storageCheck] = await Promise.allSettled([
      db.pingDatabase(),
      storage.pingStorage(),
    ]);
    const database = dbCheck.status === 'fulfilled' ? 'connected' : 'error';
    const storageStatus = storageCheck.status === 'fulfilled' ? 'connected' : 'error';
    const ok = database === 'connected' && storageStatus === 'connected';

    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      database,
      storage: storageStatus,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.get('/', async (req, res, next) => {
    try {
      await renderIndex(res, { submitted: req.query.submitted === '1' });
    } catch (err) {
      next(err);
    }
  });

  app.post('/issues', submitLimiter, upload.single('photo'), async (req, res, next) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const location = typeof req.body?.location === 'string' ? req.body.location.trim() : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const form = { title, location, description };

    try {
      if (!title || !location || !description) {
        return await renderIndex(res, {
          status: 400,
          error: 'Judul, lokasi, dan deskripsi wajib diisi.',
          form,
        });
      }
      if (title.length > 150 || location.length > 150) {
        return await renderIndex(res, {
          status: 400,
          error: 'Judul dan lokasi maksimal 150 karakter.',
          form,
        });
      }
      if (description.length > MAX_DESCRIPTION_LENGTH) {
        return await renderIndex(res, {
          status: 400,
          error: `Deskripsi maksimal ${MAX_DESCRIPTION_LENGTH} karakter.`,
          form,
        });
      }
      if (!req.file?.buffer) {
        return await renderIndex(res, {
          status: 400,
          error: 'Foto bukti wajib diunggah.',
          form,
        });
      }

      const detected = detectImageType(req.file.buffer);
      if (!detected) {
        return await renderIndex(res, {
          status: 400,
          error: 'Format foto tidak valid. Gunakan JPEG, PNG, atau WebP.',
          form,
        });
      }

      if (turnstileEnabled) {
        const turnstileToken =
          typeof req.body?.['cf-turnstile-response'] === 'string'
            ? req.body['cf-turnstile-response']
            : '';
        const verification = await verifyTurnstile({
          secretKey: config.turnstileSecretKey,
          token: turnstileToken,
          remoteIp: getClientIp(req),
        });
        if (!verification.success) {
          return await renderIndex(res, {
            status: 400,
            error:
              'Verifikasi keamanan (CAPTCHA) gagal atau kedaluwarsa. Selesaikan tantangan lalu kirim ulang.',
            form,
          });
        }
      }

      const photoKey = `issues/${crypto.randomUUID()}.${detected.ext}`;
      await storage.uploadPhoto({
        key: photoKey,
        body: req.file.buffer,
        contentType: detected.mime,
      });

      try {
        await db.createIssue({ title, description, location, photoKey });
      } catch (dbErr) {
        await storage.deletePhoto(photoKey).catch((delErr) => {
          console.error('[storage] compensating delete failed:', photoKey, delErr);
        });
        throw dbErr;
      }

      return res.redirect(303, '/?submitted=1');
    } catch (err) {
      return next(err);
    }
  });

  app.get('/admin/login', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    if (verifySessionCookie(cookies[ADMIN_COOKIE_NAME], config.cookieSecret)) {
      return res.redirect(302, '/admin');
    }
    return res.render('admin-login', { error: null, currentPath: '/admin' });
  });

  app.post('/admin/login', loginLimiter, (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (
      !verifyAdminCredentials(username, password, config.adminUsername, config.adminPassword)
    ) {
      return res
        .status(401)
        .render('admin-login', { error: 'Username atau password salah.', currentPath: '/admin' });
    }

    const token = signSessionCookie(username, config.cookieSecret);
    res.cookie(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      maxAge: 12 * 3600 * 1000,
      path: '/',
    });
    return res.redirect(303, '/admin');
  });

  app.post('/admin/logout', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[ADMIN_COOKIE_NAME];
    const session = verifySessionCookie(rawToken, config.cookieSecret);
    if (session) {
      const submittedToken = typeof req.body?._csrf === 'string' ? req.body._csrf : '';
      if (!verifyCsrfToken(submittedToken, rawToken, config.cookieSecret)) {
        return res.status(403).send('Token keamanan (CSRF) tidak valid.');
      }
    }
    res.clearCookie(ADMIN_COOKIE_NAME, { path: '/' });
    return res.redirect(303, '/');
  });

  app.get('/admin', requireAdmin, async (req, res, next) => {
    try {
      const issues = await db.listIssues(50);
      const noticeKey = typeof req.query?.notice === 'string' ? req.query.notice : '';
      const errorKey = typeof req.query?.error === 'string' ? req.query.error : '';
      return res.render('admin', {
        issues,
        counts: summarizeIssues(issues),
        allowedStatuses: ALLOWED_STATUSES,
        publicStorageBaseUrl: config.publicStorageBaseUrl,
        adminUsername: req.admin.username,
        csrfToken: req.csrfToken,
        notice: ADMIN_NOTICES[noticeKey] || null,
        error: ADMIN_ERRORS[errorKey] || null,
        currentPath: '/admin',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/admin/issues/:id/status', requireAdmin, requireCsrf, async (req, res, next) => {
    const id = Number.parseInt(req.params.id, 10);
    const status = typeof req.body?.status === 'string' ? req.body.status : '';
    if (!Number.isInteger(id) || id <= 0 || !ALLOWED_STATUSES.includes(status)) {
      return res.status(400).send('Permintaan status tidak valid.');
    }
    try {
      const updated = await db.updateIssueStatus(id, status);
      if (!updated) {
        return res.redirect(303, '/admin?error=not_found');
      }
      return res.redirect(303, '/admin?notice=updated');
    } catch (err) {
      return next(err);
    }
  });

  app.post('/admin/issues/:id/delete', requireAdmin, requireCsrf, async (req, res, next) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).send('ID laporan tidak valid.');
    }
    try {
      const deleted = await db.deleteIssue(id);
      if (!deleted) {
        return res.redirect(303, '/admin?error=not_found');
      }
      if (deleted.photo_key) {
        await storage.deletePhoto(deleted.photo_key);
      }
      return res.redirect(303, '/admin?notice=deleted');
    } catch (err) {
      return next(err);
    }
  });

  app.use(async (err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      const isTooLarge = err.code === 'LIMIT_FILE_SIZE';
      const status = isTooLarge ? 413 : 400;
      const errorMsg = isTooLarge
        ? 'Ukuran foto melebihi batas maksimal 2 MB.'
        : 'Unggahan file tidak valid. Pastikan mengirim 1 foto pada kolom yang benar.';
      try {
        return await renderIndex(res, { status, error: errorMsg });
      } catch {
        return res.status(status).send(errorMsg);
      }
    }
    console.error('[server] unhandled error:', err);
    return res.status(500).send('Terjadi kesalahan pada server.');
  });

  return app;
}
