const REQUEST_TIMEOUT = 45000;

// Reads an environment variable. Placeholder values copied from .env.example count as "not set".
function env(name, fallback = '') {
  const value = (process.env[name] || '').trim();
  return value && !/^your[-_]/i.test(value) ? value : fallback;
}

function toText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

// One line of text without control characters. Used for names, subjects and prompts.
function toLine(value, maxLength = 100) {
  return toText(value, maxLength).replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = { env, toText, toLine, escapeHtml, REQUEST_TIMEOUT };
