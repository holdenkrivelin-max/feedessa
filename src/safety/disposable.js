// Disposable / throwaway email domains. Bundled list (CC0, github.com/disposable-email-domains), no API.
// A domain is blocked when it, or any parent domain, is on the list (sub.mailinator.com -> mailinator.com).
const fs = require('fs');
const path = require('path');

const EXTRA = ['example-disposable.test']; // used by the tests; never a real provider
const SET = new Set([...fs.readFileSync(path.join(__dirname, 'disposable-domains.txt'), 'utf8').split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#')), ...EXTRA]);

function isDisposable(email) {
  const at = String(email || '').lastIndexOf('@');
  if (at < 0) return false;
  const parts = String(email).slice(at + 1).trim().toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < parts.length - 1; i++) if (SET.has(parts.slice(i).join('.'))) return true;
  return false;
}
module.exports = { isDisposable, size: () => SET.size };
