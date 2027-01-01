import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { ALLOWED_STATUSES } from './services/db.js';
import {
  ADMIN_COOKIE_NAME,
  signSessionCookie,
  verifyAdminCredentials,
  verifySessionCookie,
} from './utils/authCookie.js';
import { detectImageType } from './utils/imageValidator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_DESCRIPTION_LENGTH = 2000;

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
export function createApp({ config, db, storage, rateLimitMax = 20 }) {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  app.use(express.urlencoded({ extended: false }));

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
    max: rateLimitMax,
    keyGenerator: getClientIp,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Terlalu banyak percobaan login, coba lagi nanti.',
  });

  async function renderIndex(res, { status = 200, error = null, submitted = false, form = {} } = {}) {
    const issues = await db.listIssues(50);
    return res.status(status).render('index', {
      issues,
      publicStorageBaseUrl: config.publicStorageBaseUrl,
      error,
      submitted,
      form,
    });
  }

  function requireAdmin(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const session = verifySessionCookie(cookies[ADMIN_COOKIE_NAME], config.cookieSecret);
    if (!session) {
      return res.redirect(302, '/admin/login');
    }
    req.admin = session;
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
    return res.render('admin-login', { error: null });
  });

  app.post('/admin/login', loginLimiter, (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (
      !verifyAdminCredentials(username, password, config.adminUsername, config.adminPassword)
    ) {
      return res.status(401).render('admin-login', { error: 'Username atau password salah.' });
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

  app.post('/admin/logout', (_req, res) => {
    res.clearCookie(ADMIN_COOKIE_NAME, { path: '/' });
    return res.redirect(303, '/');
  });

  app.get('/admin', requireAdmin, async (req, res, next) => {
    try {
      const issues = await db.listIssues(50);
      return res.render('admin', {
        issues,
        allowedStatuses: ALLOWED_STATUSES,
        publicStorageBaseUrl: config.publicStorageBaseUrl,
        adminUsername: req.admin.username,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/admin/issues/:id/status', requireAdmin, async (req, res, next) => {
    const id = Number.parseInt(req.params.id, 10);
    const status = typeof req.body?.status === 'string' ? req.body.status : '';
    if (!Number.isInteger(id) || id <= 0 || !ALLOWED_STATUSES.includes(status)) {
      return res.status(400).send('Permintaan status tidak valid.');
    }
    try {
      await db.updateIssueStatus(id, status);
      return res.redirect(303, '/admin');
    } catch (err) {
      return next(err);
    }
  });

  app.post('/admin/issues/:id/delete', requireAdmin, async (req, res, next) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).send('ID laporan tidak valid.');
    }
    try {
      const deleted = await db.deleteIssue(id);
      if (deleted?.photo_key) {
        await storage.deletePhoto(deleted.photo_key);
      }
      return res.redirect(303, '/admin');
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
