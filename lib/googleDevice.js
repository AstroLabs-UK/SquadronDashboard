// Google sign-in for a device with no browser redirect (the "limited input device" flow).
// The room screen shows a short code; someone enters it at google.com/device on their phone.
// No central server is involved. Only Drive's drive.file scope is requested: the app can see the
// backup folder it creates and nothing else in the account.
const DEVICE_URL = 'https://oauth2.googleapis.com/device/code';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPES = 'https://www.googleapis.com/auth/drive.file';

async function form(fetchImpl, url, params) {
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

async function startDeviceFlow({ clientId, fetchImpl = fetch }) {
  if (!clientId) throw new Error('Google client ID is not set');
  const { status, body } = await form(fetchImpl, DEVICE_URL, { client_id: clientId, scope: SCOPES });
  if (status !== 200 || !body.device_code) throw new Error(body.error_description || body.error || ('Google returned HTTP ' + status));
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUrl: body.verification_url || 'https://www.google.com/device',
    intervalSec: Number(body.interval) || 5,
    expiresInSec: Number(body.expires_in) || 1800
  };
}

// Returns { state: 'pending' | 'slow_down' | 'done' | 'denied' | 'expired' | 'error', refreshToken?, error? }
async function pollDeviceFlow({ clientId, clientSecret, deviceCode, fetchImpl = fetch }) {
  const { body } = await form(fetchImpl, TOKEN_URL, {
    client_id: clientId,
    client_secret: clientSecret,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  });
  if (body.refresh_token) return { state: 'done', refreshToken: body.refresh_token, accessToken: body.access_token, expiresIn: body.expires_in };
  switch (body.error) {
    case 'authorization_pending': return { state: 'pending' };
    case 'slow_down': return { state: 'slow_down' };
    case 'access_denied': return { state: 'denied' };
    case 'expired_token': return { state: 'expired' };
    default: return { state: 'error', error: body.error_description || body.error || 'unknown error' };
  }
}

async function refreshAccessToken({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  const params = { client_id: clientId, refresh_token: refreshToken, grant_type: 'refresh_token' };
  if (clientSecret) params.client_secret = clientSecret;
  const { status, body } = await form(fetchImpl, TOKEN_URL, params);
  if (status !== 200 || !body.access_token) {
    const err = new Error(body.error_description || body.error || ('Google returned HTTP ' + status));
    err.revoked = body.error === 'invalid_grant';
    throw err;
  }
  return { accessToken: body.access_token, expiresIn: Number(body.expires_in) || 3600 };
}

module.exports = { startDeviceFlow, pollDeviceFlow, refreshAccessToken, SCOPES };
