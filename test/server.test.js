const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packfocus-'));
Object.assign(process.env, {
  DATA_DIR: path.join(dir, 'data'), UPLOAD_DIR: path.join(dir, 'uploads'), RATE_LIMIT: '1000',
  ALLOWED_ORIGINS: 'https://shop.example', GEMINI_API_KEY: 'your_gemini_api_key_here',
  OPENROUTER_API_KEY: 'test-key', OPENROUTER_MODEL: '', SMTP_USER: '', SMTP_PASS: '', COMPANY_EMAIL: '',
  SMALLEST_API_KEY: '', ELEVENLABS_API_KEY: '', OPENAI_API_KEY: ''
});
const { app, sessions, getSession, removeOldSessions, removeOldFiles, findContactInfo } = require('../server');
const { buildEmail, isEmail } = require('../lib/leads');
const { cleanSpecs } = require('../lib/mockup');

// Only calls to this test server use the real network. AI calls are answered here.
const realFetch = globalThis.fetch;
let base, server, aiCalls, aiReply;
globalThis.fetch = async (url, options) => {
  if (String(url).startsWith(base)) return realFetch(url, options);
  assert.match(String(url), /openrouter\.ai/);
  aiCalls.push(JSON.parse(options.body));
  const reply = aiReply(aiCalls.length);
  return new Response(JSON.stringify(reply ? { choices: [{ message: { content: reply } }] } : { error: { message: 'model is down' } }));
};

const post = (url, body, headers = {}) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
async function upload(content, name = 'logo.png', type = 'image/png') {
  const form = new FormData();
  form.append('logo', new Blob([content], { type }), name);
  return fetch(`${base}/api/upload-logo`, { method: 'POST', body: form });
}
const redLogo = () => sharp({ create: { width: 80, height: 40, channels: 4, background: 'red' } }).png().toBuffer();

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => { aiCalls = []; aiReply = () => 'Sure thing!'; sessions.clear(); });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

test('only listed websites can use the API', async () => {
  assert.equal((await post('/api/chat', { message: 'hi' }, { Origin: 'https://evil.example' })).status, 403);
  const ok = await post('/api/chat', { message: 'hi' }, { Origin: 'https://shop.example' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://shop.example');
  const preflight = await fetch(`${base}/api/chat`, { method: 'OPTIONS', headers: { Origin: 'https://shop.example' } });
  assert.equal(preflight.status, 204);
  assert.equal((await post('/api/chat', { message: 'hi' }, { Origin: base })).status, 200);
});

test('visitors without a session ID get separate conversations', async () => {
  const a = await (await post('/api/chat', { message: 'my secret box' })).json();
  const b = await (await post('/api/chat', { message: 'hello' })).json();
  assert.notEqual(a.sessionId, b.sessionId);
  assert.ok(!JSON.stringify(aiCalls[1].messages.slice(1)).includes('secret'));
  await post('/api/chat', { message: 'again', sessionId: a.sessionId });
  assert.ok(JSON.stringify(aiCalls[2].messages).includes('my secret box'));
});

test('the next model is tried, and a fixed reply is used when all fail', async () => {
  aiReply = call => (call === 1 ? null : 'Second model');
  assert.equal((await (await post('/api/chat', { message: 'hi' })).json()).reply, 'Second model');
  aiReply = () => null;
  const data = await (await post('/api/chat', { message: 'what is the price?' })).json();
  assert.equal(data.source, 'fixed');
  assert.match(data.reply, /£/);
});

test('uploads become clean PNG files', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><script>alert(1)</script><rect width="50" height="50" fill="blue"/></svg>';
  const res = await upload(svg, '../../evil.svg', 'image/svg+xml');
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.match(data.filename, /^logo-[\w-]+\.png$/);
  const file = await fetch(base + data.url);
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.match(file.headers.get('content-security-policy'), /sandbox/);
  assert.ok(!Buffer.from(await file.arrayBuffer()).includes('alert'));
  assert.equal((await upload('<html><script>1</script></html>', 'x.png')).status, 400);
  assert.equal((await upload(Buffer.alloc(11 * 1024 * 1024))).status, 400);
});

test('files outside the upload folder cannot be used', async () => {
  for (const logoFilename of ['../public/achivex_logo.png', '../.env', '..\\.env', 'generated', '/etc/passwd', ['x'], {}]) {
    const res = await post('/api/generate-demo', { logoFilename, productType: 'Mailer Box' });
    assert.equal(res.status, 404, String(logoFilename));
    assert.equal((await post('/api/chat', { logoFilename })).status, 404);
  }
});

test('a mockup is made without any working AI', async () => {
  aiReply = () => null;
  const { filename } = await (await upload(await redLogo())).json();
  for (const specs of [undefined, { width: 12, height: 4, depth: 9, color: '#1a1a1a', printStyle: 'logo-top' },
    { width: '"><script>', height: -5, depth: 1e9, color: 'red"/><image href="file:///x"', printStyle: '__proto__' }]) {
    const res = await post('/api/generate-demo', { logoFilename: filename, productType: 'Food & Gift Box', specs, sessionId: 'session-123' });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(data.usedAI, false);
    const meta = await sharp(Buffer.from(await (await fetch(base + data.imageUrl)).arrayBuffer())).metadata();
    assert.equal(meta.format, 'png');
    assert.equal(meta.width, 512);
  }
  assert.equal((await post('/api/generate-demo', { logoFilename: filename, productType: '<script>' })).status, 400);
});

test('box specs are cleaned', () => {
  assert.deepEqual(cleanSpecs({ width: 'x', height: 500, depth: 2.5, color: '#FFF', printStyle: 'nope', material: 'a\nb' }),
    { width: 6, height: 100, depth: 2.5, color: '#fff', printStyle: 'logo-front', material: 'a b' });
});

test('leads are validated and saved', async () => {
  assert.equal((await post('/api/submit-lead', { email: 'nope' })).status, 400);
  assert.equal((await post('/api/submit-lead', { email: 'amy@example.com', name: 'Amy' })).status, 200);
  await post('/api/chat', { message: 'I am Bob Stone and my email is bob@example.com.' });
  await new Promise(resolve => setTimeout(resolve, 50));
  const saved = fs.readFileSync(path.join(dir, 'data', 'leads.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(saved.map(l => [l.name, l.email]), [['Amy', 'amy@example.com'], ['Bob Stone', 'bob@example.com']]);
  assert.equal(findContactInfo('no address here'), null);
});

test('lead emails escape what the visitor typed', () => {
  const bad = '<a href="https://evil.example">click</a>';
  const { html } = buildEmail({ name: bad, company: bad, email: 'a@b.co' }, [{ role: 'user', text: bad }]);
  assert.ok(!html.includes('<a '));
  ['a@b.co,c@d.co', 'a@b.co\nBcc: x@y.z', 'a b@c.d', '<a@b.co>'].forEach(e => assert.equal(isEmail(e), false, e));
});

test('old conversations and files are removed', async () => {
  getSession('old-session').lastAccess = 0;
  getSession('new-session');
  removeOldSessions();
  assert.deepEqual([...sessions.keys()], ['new-session']);
  const { filename } = await (await upload(await redLogo())).json();
  const file = path.join(process.env.UPLOAD_DIR, filename);
  removeOldFiles();
  assert.ok(fs.existsSync(file));
  fs.utimesSync(file, 0, 0);
  removeOldFiles();
  assert.ok(!fs.existsSync(file));
});

test('bad requests get a clear answer', async () => {
  assert.equal((await post('/api/chat', {})).status, 400);
  assert.equal((await post('/api/chat', { message: ['a'] })).status, 400);
  assert.equal((await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/api/tts`, { method: 'POST' })).status, 400);
  assert.equal((await post('/api/chat', { message: 'x'.repeat(60000) })).status, 413);
});
