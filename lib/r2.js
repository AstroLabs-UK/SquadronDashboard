// Uploads to Cloudflare R2 (S3-compatible). Each account has its own endpoint.
const { signRequest } = require('./sigv4');

function objectUrl(accountId, bucket, key) {
  return `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

async function putObject({ r2, bucket, key, body, fetchImpl = fetch, now }) {
  if (!r2.accountId || !r2.accessKeyId || !r2.secretAccessKey || !bucket) throw new Error('R2 is not fully set up');
  const url = objectUrl(r2.accountId, bucket, key);
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const auth = signRequest({
    method: 'PUT', url, body: buf, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, now
  });
  const res = await fetchImpl(url, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) },
    body: buf,
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) {
    const text = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
    throw new Error(`R2 bucket ${bucket} returned HTTP ${res.status}${text ? ': ' + text.slice(0, 160) : ''}`);
  }
  return { bucket, key };
}

module.exports = { putObject, objectUrl };
