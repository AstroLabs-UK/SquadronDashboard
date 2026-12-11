// Google Drive uploads for backups. Only touches files and folders this app created (drive.file scope).
const FOLDER_NAME = 'Squadron Dashboard Backups';

async function ensureFolder({ accessToken, existingId, fetchImpl = fetch }) {
  if (existingId) return existingId;
  const r = await fetchImpl('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('could not create the Drive backup folder (HTTP ' + r.status + ')');
  return j.id;
}

async function uploadFile({ accessToken, folderId, name, buffer, mimeType = 'application/gzip', fetchImpl = fetch }) {
  const boundary = 'sqndash' + Date.now().toString(36);
  const meta = JSON.stringify({ name, parents: [folderId] });
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const body = Buffer.concat([Buffer.from(head), buffer, Buffer.from(`\r\n--${boundary}--`)]);
  const r = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(60000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('Drive upload failed (HTTP ' + r.status + ')');
  return { id: j.id };
}

module.exports = { ensureFolder, uploadFile, FOLDER_NAME };
