const test = require('node:test');
const assert = require('node:assert/strict');
const { signRequest } = require('../lib/sigv4');

// Amazon's published SigV4 test vector "get-vanilla" (aws-sig-v4-test-suite).
test('matches the AWS published test vector', () => {
  const h = signRequest({
    method: 'GET', url: 'https://example.amazonaws.com/', body: '',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1', service: 'service', now: Date.UTC(2015, 7, 30, 12, 36, 0), contentSha256: false
  });
  assert.equal(h['x-amz-date'], '20150830T123600Z');
  assert.match(h.Authorization, /Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31$/);
  assert.match(h.Authorization, /SignedHeaders=host;x-amz-date, /);
});

test('R2 requests sign the body hash, and a changed body changes the signature', () => {
  const base = { method: 'PUT', url: 'https://acc.r2.cloudflarestorage.com/bucket/key.gz', accessKeyId: 'AK', secretAccessKey: 'SK', now: Date.UTC(2026, 11, 11, 3) };
  const a = signRequest({ ...base, body: 'one' });
  const b = signRequest({ ...base, body: 'two' });
  assert.match(a.Authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date/);
  assert.notEqual(a.Authorization, b.Authorization);
  assert.equal(a['x-amz-content-sha256'].length, 64);
});
