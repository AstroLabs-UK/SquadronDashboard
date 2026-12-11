// AWS Signature Version 4 for S3-compatible APIs (Cloudflare R2). Zero dependencies.
const crypto = require('crypto');

const sha256Hex = data => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();

function amzDates(now) {
  const iso = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, ''); // 20150830T123600Z
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

// Canonical URI: each path segment is URI-encoded once more, '/' kept.
function canonicalPath(pathname) {
  return pathname.split('/').map(seg => encodeURIComponent(decodeURIComponent(seg)).replace(/[!'()*]/g,
    c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/') || '/';
}

// Returns the headers to add (Authorization, x-amz-date, x-amz-content-sha256, Host is left to fetch).
function signRequest({ method, url, headers = {}, body = '', accessKeyId, secretAccessKey, region = 'auto', service = 's3', now = Date.now(), contentSha256 = true }) {
  const u = new URL(url);
  const { amzDate, dateStamp } = amzDates(now);
  const payloadHash = sha256Hex(body);
  const all = { host: u.host, 'x-amz-date': amzDate };
  if (contentSha256) all['x-amz-content-sha256'] = payloadHash;
  for (const [k, v] of Object.entries(headers)) all[k.toLowerCase()] = String(v).trim();

  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map(n => n + ':' + all[n] + '\n').join('');
  const signedHeaders = names.join(';');
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => k + '=' + v).join('&');
  const canonicalRequest = [method, canonicalPath(u.pathname), query, canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + secretAccessKey, dateStamp);
  const kSigning = hmac(hmac(hmac(kDate, region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  return {
    'x-amz-date': amzDate,
    ...(contentSha256 ? { 'x-amz-content-sha256': payloadHash } : {}),
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  };
}

module.exports = { signRequest, canonicalPath };
