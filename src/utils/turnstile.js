const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Verify a Cloudflare Turnstile response token via the siteverify API.
 */
export async function verifyTurnstileToken({
  secretKey,
  token,
  remoteIp,
  fetchImpl = fetch,
}) {
  if (typeof token !== 'string' || !token.trim()) {
    return { success: false, errorCodes: ['missing-input-response'] };
  }

  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token.trim(),
    });
    if (remoteIp && remoteIp !== 'unknown') {
      body.set('remoteip', remoteIp);
    }

    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return { success: false, errorCodes: [`http-${res.status}`] };
    }

    const data = await res.json();
    return {
      success: Boolean(data?.success),
      errorCodes: Array.isArray(data?.['error-codes']) ? data['error-codes'] : [],
    };
  } catch (err) {
    console.error('[turnstile] siteverify error:', err);
    return { success: false, errorCodes: ['verification-request-failed'] };
  }
}
