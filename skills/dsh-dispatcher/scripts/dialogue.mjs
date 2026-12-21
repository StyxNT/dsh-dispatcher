import { clean } from './dsh.mjs';

export const MAX_TEXT = 32000;

const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi;
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s@?#]+)@/gi;
const HOME = /(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/\s"'<>|,;]+/gi;
const HEADER = /^([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie|www-authenticate|api[-_]?key|x-[a-z0-9-]*(?:api[-_]?key|auth(?:orization)?|token|secret|key|session|cookie))[ \t]*:[ \t]*)[^\r\n]*/gim;
const ASSIGN = /((?:密码|密钥|令牌|口令|password|passwd|passphrase|passcode|pwd|secret|token|api[_-]?key|apikey|credential|private[_-]?key|authorization)(?:[_.-][A-Za-z0-9]+)*["']?[ \t]*[:=：][ \t]*)((?:"(?:[^"\\\r\n]|\\.)*")|(?:'(?:[^'\\\r\n]|\\.)*')|(?:(?:Bearer|Basic|Token)[ \t]+)?[^"'\s,;}]+)/gi;

function sanitizeFull(input) {
  let s = typeof input === 'string' ? input : input == null ? '' : String(input);
  const token = '[REDACTED]';
  s = s.replace(PEM, () => token);
  s = s.replace(URL_LOGIN, (m, scheme) => scheme + token + '@');
  s = s.replace(HOME, '~');
  s = s.replace(HEADER, (m, prefix) => prefix + token);
  s = s.replace(ASSIGN, (m, prefix, value) => {
    const quote = /^["']/.test(value) ? value[0] : '';
    return prefix + quote + token + quote;
  });
  s = s.replace(/(\b(?:set-cookie|cookie)["']?\s*[:=]\s*)[^\r\n]*/gi,'$1[REDACTED]');
  s = s.replace(/\b(?:Bearer|Basic)[ \t]+[\w.+/=-]{8,}/gi, match=>match.split(/[ \t]/)[0]+' [REDACTED]');
  s = clean(s);
  return s;
}

export function sanitizeText(text) {
  return sanitizeFull(text).slice(0, MAX_TEXT);
}

export function sanitizeEntry(text) {
  const sanitized = sanitizeFull(text);
  return { text: sanitized.slice(0, MAX_TEXT), truncated: sanitized.length > MAX_TEXT };
}
