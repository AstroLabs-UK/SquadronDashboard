// Lightweight multi-screen mesh: UDP discovery + HTTP settings pull.
// One device is host (shares settings); followers keep their own server on localhost
// and periodically pull settings from the highest-priority reachable host.

const dgram = require('dgram');
const http = require('http');
const os = require('os');
const crypto = require('crypto');

const DISCOVERY_PORT = 41234;
const DISCOVERY_MAGIC = 'sqndash-mesh-v1';
const BROADCAST_MS = 8000;
const PEER_TTL_MS = 25000;

function localIPv4s() {
  const out = [];
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs || {})) {
      for (const a of ifs[name] || []) {
        if (a && a.family === 'IPv4' && !a.internal) out.push(a.address);
      }
    }
  } catch (e) { /* ignore */ }
  return out;
}

function primaryIPv4() {
  return localIPv4s()[0] || '127.0.0.1';
}

function makeId() {
  return crypto.randomBytes(4).toString('hex');
}

function createMesh({ port = 3000, getConfig, getData, applyFollowerData, log = console.log } = {}) {
  const nodeId = makeId();
  const peers = new Map(); // id -> { id, ip, port, role, groupId, priority, hostname, lastSeen }
  let sock = null;
  let broadcastTimer = null;
  let pullTimer = null;
  let lastPullHost = null;

  function cfg() {
    const d = typeof getConfig === 'function' ? getConfig() : {};
    const m = (d && d.mesh) || {};
    return {
      enabled: !!m.enabled,
      role: m.role === 'host' || m.role === 'follower' ? m.role : 'solo',
      groupId: String(m.groupId || 'squadron').slice(0, 40) || 'squadron',
      groupSecret: String(m.groupSecret || '').slice(0, 80),
      hostUrl: String(m.hostUrl || '').trim(),
      priority: Number.isFinite(Number(m.priority)) ? Number(m.priority) : 10,
      knownHosts: Array.isArray(m.knownHosts) ? m.knownHosts.map(String).filter(Boolean).slice(0, 20) : []
    };
  }

  function announcePayload() {
    const c = cfg();
    const payload = {
      magic: DISCOVERY_MAGIC,
      id: nodeId,
      ip: primaryIPv4(),
      port,
      role: c.role,
      groupId: c.groupId,
      priority: c.priority,
      hostname: os.hostname(),
      ts: Date.now()
    };
    // Shared group secret: peers without the same secret are ignored
    if (c.groupSecret) {
      payload.secretHash = crypto.createHash('sha256').update(c.groupSecret + '|' + c.groupId).digest('hex').slice(0, 16);
    }
    return Buffer.from(JSON.stringify(payload));
  }

  function rememberPeer(info, rinfo) {
    if (!info || info.magic !== DISCOVERY_MAGIC || !info.id) return;
    if (info.id === nodeId) return;
    const c = cfg();
    if (info.groupId && c.groupId && info.groupId !== c.groupId) return;
    // When a group secret is set, require matching hash from the peer
    if (c.groupSecret) {
      const expected = crypto.createHash('sha256').update(c.groupSecret + '|' + c.groupId).digest('hex').slice(0, 16);
      if (info.secretHash !== expected) return;
    }
    const ip = String(info.ip || rinfo.address || '').replace(/[^\d.]/g, '');
    if (!ip) return;
    peers.set(info.id, {
      id: info.id,
      ip,
      port: Number(info.port) || port,
      role: info.role || 'solo',
      groupId: info.groupId || '',
      priority: Number(info.priority) || 10,
      hostname: String(info.hostname || '').slice(0, 80),
      lastSeen: Date.now()
    });
  }

  function prunePeers() {
    const now = Date.now();
    for (const [id, p] of peers) {
      if (now - p.lastSeen > PEER_TTL_MS) peers.delete(id);
    }
  }

  function listPeers() {
    prunePeers();
    return [...peers.values()].sort((a, b) => (b.priority - a.priority) || a.hostname.localeCompare(b.hostname));
  }

  function broadcast() {
    if (!sock) return;
    const c = cfg();
    if (!c.enabled) return;
    const buf = announcePayload();
    try {
      sock.setBroadcast(true);
      sock.send(buf, 0, buf.length, DISCOVERY_PORT, '255.255.255.255');
    } catch (e) {
      log('[mesh] broadcast failed', e && e.message ? e.message : e);
    }
  }

  function startDiscovery() {
    if (sock) return;
    sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (e) => {
      log('[mesh] socket error', e && e.message ? e.message : e);
    });
    sock.on('message', (msg, rinfo) => {
      try {
        const info = JSON.parse(msg.toString('utf8'));
        rememberPeer(info, rinfo);
      } catch (e) { /* ignore */ }
    });
    sock.bind(DISCOVERY_PORT, () => {
      try { sock.setBroadcast(true); } catch (e) { /* ignore */ }
      log('[mesh] discovery listening on UDP ' + DISCOVERY_PORT + ' (id ' + nodeId + ')');
      broadcast();
    });
    broadcastTimer = setInterval(broadcast, BROADCAST_MS);
  }

  function stopDiscovery() {
    if (broadcastTimer) { clearInterval(broadcastTimer); broadcastTimer = null; }
    if (sock) {
      try { sock.close(); } catch (e) { /* ignore */ }
      sock = null;
    }
  }

  function httpGetJson(url, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; if (body.length > 2e6) { req.destroy(); reject(new Error('response too large')); } });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error('HTTP ' + res.statusCode));
          }
          try { resolve(JSON.parse(body)); }
          catch (e) { reject(e); }
        });
      });
      req.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
      req.on('timeout', () => { req.destroy(); if (!settled) { settled = true; reject(new Error('timeout')); } });
    });
  }

  function hostMatchesPeer(url, peer) {
    // Exact host:port match only — avoids 10.0.0.1 matching 10.0.0.15 via includes()
    try {
      const u = new URL(url);
      const host = u.hostname;
      const p = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
      return host === peer.ip && p === Number(peer.port);
    } catch (e) {
      return false;
    }
  }

  function candidateHosts() {
    const c = cfg();
    const list = [];
    // Only accept http(s) host URLs; https is accepted for listing but httpGetJson is http-only
    if (c.hostUrl) {
      const base = c.hostUrl.replace(/\/$/, '');
      try {
        const u = new URL(base);
        if (u.protocol === 'http:' || u.protocol === 'https:') list.push(base);
      } catch (e) { /* invalid hostUrl ignored */ }
    }
    for (const h of c.knownHosts) {
      const base = String(h).replace(/\/$/, '');
      try {
        const u = new URL(base);
        if (u.protocol === 'http:' || u.protocol === 'https:') list.push(base);
      } catch (e) { /* skip */ }
    }
    for (const p of listPeers()) {
      if (p.role === 'host' || p.role === 'solo') {
        list.push('http://' + p.ip + ':' + p.port);
      }
    }
    // Prefer higher priority peers first (exact IP:port match)
    const scored = list.map((url, i) => {
      const peer = listPeers().find(p => hostMatchesPeer(url, p));
      return { url, priority: peer ? peer.priority : (100 - i), i };
    });
    scored.sort((a, b) => (b.priority - a.priority) || a.i - b.i);
    const seen = new Set();
    return scored.map(s => s.url).filter(u => { if (seen.has(u)) return false; seen.add(u); return true; });
  }

  async function pullFromHost() {
    const c = cfg();
    if (!c.enabled || c.role !== 'follower') return;
    const hosts = candidateHosts();
    for (const base of hosts) {
      try {
        // httpGetJson only supports http:; skip https hosts with a clear log once
        if (/^https:/i.test(base)) {
          log('[mesh] hostUrl uses https which is not supported for mesh pulls yet: ' + base);
          continue;
        }
        const path = '/api/mesh/settings' + (c.groupSecret
          ? ('?secret=' + encodeURIComponent(c.groupSecret))
          : '');
        const data = await httpGetJson(base + path);
        if (data && data.ok && data.data && typeof data.data === 'object') {
          lastPullHost = base;
          if (typeof applyFollowerData === 'function') {
            applyFollowerData(data.data, base);
          }
          return { ok: true, host: base };
        }
      } catch (e) {
        // try next
      }
    }
    lastPullHost = null;
    return { ok: false, error: 'no host reachable' };
  }

  function startPullLoop() {
    if (pullTimer) return;
    pullTimer = setInterval(() => {
      pullFromHost().catch(() => {});
    }, 20 * 1000);
    setTimeout(() => { pullFromHost().catch(() => {}); }, 3000);
  }

  function stopPullLoop() {
    if (pullTimer) { clearInterval(pullTimer); pullTimer = null; }
  }

  function refresh() {
    const c = cfg();
    if (c.enabled) {
      startDiscovery();
      if (c.role === 'follower') startPullLoop();
      else stopPullLoop();
    } else {
      stopDiscovery();
      stopPullLoop();
    }
  }

  function status() {
    const c = cfg();
    return {
      enabled: c.enabled,
      role: c.role,
      groupId: c.groupId,
      nodeId,
      localIp: primaryIPv4(),
      localPort: port,
      peers: listPeers(),
      lastPullHost,
      candidateHosts: candidateHosts()
    };
  }

  // Settings a host may share (no secrets / device-local mesh config)
  function shareableData(full) {
    if (!full || typeof full !== 'object') return {};
    const clone = JSON.parse(JSON.stringify(full));
    // Never push credentials or private calendar links to followers
    delete clone.timetreePassword;
    delete clone.timetreeEmail;
    delete clone.icsUrl;
    delete clone.pointsWebhookSecret;
    delete clone.pointsWebhookUrl;
    if (Array.isArray(clone.calendarAccounts)) {
      clone.calendarAccounts = clone.calendarAccounts.map(a => {
        const x = { ...a };
        if (x.password) x.password = '********';
        // Private iCal / feed URLs are secrets
        if (x.url) x.url = '';
        return x;
      });
    }
    // Followers keep their own mesh role / group secret
    delete clone.mesh;
    return clone;
  }

  return {
    nodeId,
    start: refresh,
    refresh,
    stop() { stopDiscovery(); stopPullLoop(); },
    status,
    listPeers,
    shareableData,
    pullFromHost,
    localIp: primaryIPv4,
    DISCOVERY_PORT
  };
}

module.exports = { createMesh, localIPv4s, primaryIPv4, DISCOVERY_PORT };
