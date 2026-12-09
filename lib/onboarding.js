// First-run onboarding: new installs must complete or skip once.
// Existing installs (already configured before this feature) are treated as done
// so an update never traps a working room on the QR screen.

const fs = require('fs');
const path = require('path');

function looksConfigured(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.onboardingComplete === true || data.onboardingSkipped === true) return true;
  const name = String(data.squadronName || '').trim();
  if (name && name !== 'Squadron' && name !== 'Your Squadron' && name !== 'Your Squadron Name') return true;
  if (String(data.leaderboardCsvUrl || '').trim()) return true;
  if (Array.isArray(data.calendarAccounts) && data.calendarAccounts.length > 0) return true;
  if (Array.isArray(data.events) && data.events.length > 0) return true;
  if (data.uniform && Array.isArray(data.uniform.items) && data.uniform.items.length > 0) return true;
  if (data.chainOfCommand && Array.isArray(data.chainOfCommand.people) && data.chainOfCommand.people.length > 0) return true;
  if (data.importantInfo && data.importantInfo.enabled && String(data.importantInfo.message || '').trim()) return true;
  if (Array.isArray(data.customBoards) && data.customBoards.some(b => b && b.enabled)) return true;
  return false;
}

function isOnboardingDone(data, dataDir) {
  if (data && (data.onboardingComplete === true || data.onboardingSkipped === true)) return true;
  // Upgrade path: setup marker from install.sh + any real settings
  try {
    if (dataDir && fs.existsSync(path.join(dataDir, '.setup-done')) && looksConfigured(data)) return true;
  } catch (e) { /* ignore */ }
  return looksConfigured(data);
}

/** Call once after store load to stamp upgrades so they never get the QR gate. */
function migrateIfNeeded(store) {
  try {
    const data = store.load();
    if (data.onboardingComplete || data.onboardingSkipped) return false;
    if (!looksConfigured(data)) return false;
    const updated = store.sanitize(data, { onboardingComplete: true });
    store.save(updated);
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { looksConfigured, isOnboardingDone, migrateIfNeeded };
