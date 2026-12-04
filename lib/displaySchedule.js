// Weekly display on-hours. Outside these windows the room screen should sleep.
// days: 0=Sun … 6=Sat (Date.getDay()). Times are local "HH:MM" 24h.
// Optional paradeOverrideUntil (epoch ms) forces the screen on until that time.

function parseHm(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function normalizeWindows(windows) {
  if (!Array.isArray(windows)) return [];
  return windows
    .filter(w => w && typeof w === 'object')
    .map(w => {
      const days = Array.isArray(w.days)
        ? w.days.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6)
        : [];
      const start = parseHm(w.start);
      const end = parseHm(w.end);
      if (!days.length || start == null || end == null || end <= start) return null;
      return { days: [...new Set(days)].sort(), start: String(w.start).slice(0, 5), end: String(w.end).slice(0, 5), _start: start, _end: end };
    })
    .filter(Boolean)
    .slice(0, 14);
}

function isWithinSchedule(schedule, now = new Date()) {
  if (!schedule || schedule.enabled === false) return true; // no schedule → always on
  const windows = normalizeWindows(schedule.windows);
  if (!windows.length) return true;
  const day = now.getDay();
  const mins = now.getHours() * 60 + now.getMinutes();
  for (const w of windows) {
    if (w.days.includes(day) && mins >= w._start && mins < w._end) return true;
  }
  return false;
}

function shouldDisplayBeOn(data, now = new Date()) {
  const mode = data && data.autoShutdownMode === 'poweroff' ? 'poweroff' : 'sleep';
  if (mode === 'poweroff') return true;
  const until = data && Number(data.paradeOverrideUntil);
  if (Number.isFinite(until) && until > now.getTime()) return true;
  return isWithinSchedule(data && data.displaySchedule, now);
}

module.exports = { parseHm, normalizeWindows, isWithinSchedule, shouldDisplayBeOn };
