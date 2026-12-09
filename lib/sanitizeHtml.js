// Allow-list style HTML sanitizer for custom boards.
// Multi-pass scrub for common XSS patterns in custom board HTML.
// Editors can intentionally embed scripts when the PIN is open; this mainly
// stops accidental / mesh-sourced payload bypasses of the old single-pass filter.

const BLOCKED_TAGS = /<\/?(script|iframe|object|embed|link|meta|base|form|input|button|textarea|select|option|svg|math|frame|frameset|style|applet)(\s[^>]*)?>/gi;
const EVENT_ATTRS = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
// Slash-delimited or unquoted event handlers: <img/src=x/onerror=alert(1)>
const SLASH_EVENT = /\/on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>\/]+)/gi;
const JS_URL = /\s(href|src|action|formaction|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi;
const DATA_URL_SCRIPT = /\s(href|src)\s*=\s*("\s*data:text\/html[^"]*"|'\s*data:text\/html[^']*'|data:text\/html[^\s>]+)/gi;
const LOOSE_EVENT = /\s+on[a-z]+\s*=\s*[^\s>]+/gi;
const JS_PROTO_ENTITY = /javascript\s*:|java&#x0*9;script|java&#0*9;script/gi;

function onePass(s) {
  s = s.replace(BLOCKED_TAGS, '');
  s = s.replace(EVENT_ATTRS, '');
  s = s.replace(SLASH_EVENT, '');
  s = s.replace(LOOSE_EVENT, '');
  s = s.replace(JS_URL, '');
  s = s.replace(DATA_URL_SCRIPT, '');
  s = s.replace(JS_PROTO_ENTITY, '');
  s = s.replace(/expression\s*\(/gi, '');
  s = s.replace(/url\s*\(\s*["']?\s*javascript:/gi, 'url(');
  return s;
}

function sanitizeHtml(input) {
  let s = String(input == null ? '' : input).slice(0, 50000);
  // Multi-pass collapses nested split tags like <scr<script>ipt>
  for (let i = 0; i < 6; i++) {
    const next = onePass(s);
    if (next === s) break;
    s = next;
  }
  s = s.replace(/<\/?script\b[^>]*>/gi, '');
  s = s.replace(/<\/?iframe\b[^>]*>/gi, '');
  // Residual on* handlers anywhere in a tag
  s = s.replace(/\s*\/?on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return s;
}

module.exports = { sanitizeHtml };
