// Very small allow-list HTML sanitizer for custom boards.
// Strips scripts, handlers, and dangerous tags/attrs. Not a full HTML parser.

const BLOCKED_TAGS = /<\/?(script|iframe|object|embed|link|meta|base|form|input|button|textarea|select|option|svg|math|frame|frameset)(\s[^>]*)?>/gi;
const EVENT_ATTRS = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL = /\s(href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi;
const DATA_URL_SCRIPT = /\s(href|src)\s*=\s*("\s*data:text\/html[^"]*"|'\s*data:text\/html[^']*'|data:text\/html[^\s>]+)/gi;

function sanitizeHtml(input) {
  let s = String(input == null ? '' : input).slice(0, 50000);
  s = s.replace(BLOCKED_TAGS, '');
  s = s.replace(EVENT_ATTRS, '');
  s = s.replace(JS_URL, '');
  s = s.replace(DATA_URL_SCRIPT, '');
  // Remove style expressions that can run script in old engines
  s = s.replace(/expression\s*\(/gi, '');
  s = s.replace(/url\s*\(\s*["']?\s*javascript:/gi, 'url(');
  return s;
}

module.exports = { sanitizeHtml };
