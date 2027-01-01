function requireString(env, key) {
  const value = env[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value.trim();
}

function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

/**
 * Load and validate runtime configuration from environment variables.
 */
export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT || '3000', 10);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('PORT must be a positive integer');
  }

  const trustProxyRaw = env.TRUST_PROXY ?? '1';
  const trustProxy = /^\d+$/.test(String(trustProxyRaw))
    ? Number.parseInt(String(trustProxyRaw), 10)
    : trustProxyRaw;

  const databaseUrl = requireString(env, 'DATABASE_URL');
  const s3Endpoint = stripTrailingSlash(env.S3_ENDPOINT?.trim() || 'http://rustfs:9000');
  const s3Region = env.S3_REGION?.trim() || 'us-east-1';
  const s3Bucket = env.S3_BUCKET?.trim() || 'issues';
  const s3AccessKey = requireString(env, 'S3_ACCESS_KEY');
  const s3SecretKey = requireString(env, 'S3_SECRET_KEY');
  const adminUsername = requireString(env, 'ADMIN_USERNAME');
  const adminPassword = requireString(env, 'ADMIN_PASSWORD');
  const cookieSecret = requireString(env, 'COOKIE_SECRET');

  if (cookieSecret.length < 32) {
    throw new Error('COOKIE_SECRET must be at least 32 characters long');
  }

  const appBaseUrl = stripTrailingSlash(env.APP_BASE_URL?.trim() || `http://localhost:${port}`);
  const publicStorageBaseUrl = stripTrailingSlash(
    env.PUBLIC_STORAGE_BASE_URL?.trim() || `${s3Endpoint}/${s3Bucket}`,
  );
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || '';
  const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim() || '';

  if (turnstileSiteKey && !turnstileSecretKey) {
    throw new Error('TURNSTILE_SECRET_KEY is required when TURNSTILE_SITE_KEY is set');
  }
  if (turnstileSecretKey && !turnstileSiteKey) {
    throw new Error('TURNSTILE_SITE_KEY is required when TURNSTILE_SECRET_KEY is set');
  }

  return {
    port,
    trustProxy,
    isProd: env.NODE_ENV === 'production',
    appBaseUrl,
    publicStorageBaseUrl,
    databaseUrl,
    s3Endpoint,
    s3Region,
    s3Bucket,
    s3AccessKey,
    s3SecretKey,
    adminUsername,
    adminPassword,
    cookieSecret,
    turnstileSiteKey,
    turnstileSecretKey,
  };
}
