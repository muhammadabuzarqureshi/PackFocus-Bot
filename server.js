require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { rateLimit } = require('express-rate-limit');
const { env, toText, toLine } = require('./lib/util');
const { askAI, hasAI, geminiAI, fixedReply, getSystemPrompt } = require('./lib/ai');
const { createMockup, cleanSpecs } = require('./lib/mockup');
const { saveLead, isEmail } = require('./lib/leads');
const { speak } = require('./lib/tts');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const GENERATED_DIR = path.join(UPLOAD_DIR, 'generated');
const FILE_TTL = 24 * 60 * 60 * 1000; // logos and mockups are deleted after a day
const SESSION_TTL = 30 * 60 * 1000;
const MAX_SESSIONS = 5000;
const ALLOWED_ORIGINS = env('ALLOWED_ORIGINS').split(',').map(o => o.trim().replace(/\/$/, '')).filter(Boolean);

fs.mkdirSync(GENERATED_DIR, { recursive: true });

// ─── Security ────────────────────────────────────────────────────────────────
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// The widget runs on other websites, so each one must be listed in ALLOWED_ORIGINS.
app.use('/api', (req, res, next) => {
  const { origin } = req.headers;
  res.vary('Origin');
  if (!origin) return next();
  let sameSite = false;
  try { sameSite = new URL(origin).host === req.headers.host; } catch { /* "null" origin */ }
  if (!sameSite && !ALLOWED_ORIGINS.includes(origin)) {
    console.warn(`Blocked a request from ${origin.slice(0, 100)}. Add it to ALLOWED_ORIGINS if it is your website.`);
    return res.status(403).json({ error: 'This website is not allowed to use the chatbot.' });
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return res.sendStatus(204);
  }
  next();
});

const limiter = (minutes, limit) => rateLimit({
  windowMs: minutes * 60 * 1000,
  limit: Number(process.env.RATE_LIMIT) || limit,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: { error: 'Too many requests. Please wait a moment and try again.' }
});
const chatLimit = limiter(1, 20);
const voiceLimit = limiter(1, 60); // one reply is read in several short pieces
const uploadLimit = limiter(10, 20);
const mockupLimit = limiter(10, 10);
const leadLimit = limiter(10, 10);

app.use(express.json({ limit: '50kb' }));
app.use('/static', express.static(PUBLIC_DIR));
app.use('/uploads', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Access-Control-Allow-Origin', '*'); // the widget draws the logo on a canvas
  next();
}, express.static(UPLOAD_DIR, { index: false, dotfiles: 'deny' }));

// ─── Uploaded logos ──────────────────────────────────────────────────────────
// Every upload is converted to a new PNG, so scripts inside SVG files are dropped.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 } });
const LOGO_NAME = /^logo-[0-9a-f-]{36}\.png$/;
const ALLOWED_FORMATS = ['jpeg', 'png', 'gif', 'webp', 'svg'];

function logoPath(filename) {
  if (typeof filename !== 'string' || !LOGO_NAME.test(filename)) return null;
  const file = path.join(UPLOAD_DIR, filename);
  return fs.existsSync(file) ? file : null;
}

function removeOldFiles() {
  for (const dir of [UPLOAD_DIR, GENERATED_DIR]) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(logo|mockup)-/.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > FILE_TTL) fs.unlinkSync(file);
      } catch (err) {
        console.warn('Could not delete an old file:', err.message);
      }
    }
  }
}

// ─── Conversations (kept in memory) ──────────────────────────────────────────
const sessions = new Map();

function getSession(requestedId) {
  const id = typeof requestedId === 'string' && /^[\w-]{8,64}$/.test(requestedId) ? requestedId : crypto.randomUUID();
  let session = sessions.get(id);
  if (!session || Date.now() - session.lastAccess > SESSION_TTL) {
    session = { id, history: [], leadCaptured: false, leadData: null };
  }
  session.lastAccess = Date.now();
  sessions.delete(id); // keeps the map ordered from oldest to newest
  sessions.set(id, session);
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  return session;
}

function removeOldSessions() {
  for (const [id, session] of sessions) {
    if (Date.now() - session.lastAccess > SESSION_TTL) sessions.delete(id);
  }
}

function cleanLead(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    name: toLine(source.name),
    email: toLine(source.email, 254),
    phone: toLine(source.phone, 40),
    company: toLine(source.company),
    businessType: toLine(source.businessType)
  };
}

// Finds an email address, and a name if one is given, in a chat message.
function findContactInfo(text) {
  const email = text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i)?.[0];
  if (!email || !isEmail(email)) return null;
  const name = text.match(/(?:my name is|i am|i'm|name is|call me|name:)\s+([\p{L}'-]+(?:\s+(?!and\b|my\b|email\b|from\b)[\p{L}'-]+){0,2})/iu)?.[1] || '';
  return cleanLead({ email, name });
}

// ─── Routes ──────────────────────────────────────────────────────────────────
// Express 5 passes errors from async handlers to the error handler at the end.
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.get('/widget.js', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'widget.js')));
app.get('/widget.css', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'widget.css')));

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    ai: geminiAI ? 'gemini' : hasAI() ? 'openrouter' : 'not set up',
    company: env('COMPANY_NAME') || null
  });
});

app.post('/api/chat', chatLimit, async (req, res) => {
  const message = toText(req.body?.message, 2000);
  const { logoFilename } = req.body || {};
  if (!message && !logoFilename) return res.status(400).json({ error: 'A message or a logo is required.' });
  if (logoFilename && !logoPath(logoFilename)) return res.status(404).json({ error: 'Logo file not found. Please upload it again.' });

  const session = getSession(req.body.sessionId);
  const customer = session.leadData || cleanLead(req.body.visitorContext);
  let content = message;
  if (logoFilename) {
    content += '\n[The customer uploaded their logo. Suggest a mockup and ask them to choose a box type]';
  }

  let reply;
  let source = 'ai';
  try {
    reply = await askAI([
      ...session.history.map(turn => ({ role: turn.role === 'model' ? 'assistant' : 'user', content: turn.text })),
      { role: 'user', content: content.trim() }
    ], getSystemPrompt(customer));
  } catch (err) {
    console.warn('Using a fixed reply:', err.message);
    reply = fixedReply(message, Boolean(logoFilename));
    source = 'fixed';
  }

  session.history.push({ role: 'user', text: message || '[Uploaded Logo]' }, { role: 'model', text: reply });
  session.history = session.history.slice(-40);

  const contact = findContactInfo(message);
  if (contact && !session.leadCaptured) {
    session.leadCaptured = true;
    session.leadData = contact;
    // Saving continues in the background so the visitor does not wait for the email.
    saveLead(contact, session.history).catch(err => {
      session.leadCaptured = false;
      console.error('Could not save the lead:', err.message);
    });
  }

  res.json({
    reply,
    source,
    sessionId: session.id,
    showProductSelector: Boolean(logoFilename),
    logoUrl: logoFilename ? `/uploads/${logoFilename}` : null
  });
});

app.post('/api/submit-lead', leadLimit, async (req, res) => {
  const lead = cleanLead(req.body);
  if (!isEmail(lead.email)) return res.status(400).json({ error: 'A valid email address is required.' });
  const session = getSession(req.body.sessionId);
  await saveLead(lead, session.history);
  session.leadCaptured = true;
  session.leadData = lead;
  res.json({ success: true, message: 'Your details were saved.', sessionId: session.id });
});

app.post('/api/upload-logo', uploadLimit, upload.single('logo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  let png;
  try {
    const image = sharp(req.file.buffer, { limitInputPixels: 50_000_000 });
    const { format } = await image.metadata();
    if (!ALLOWED_FORMATS.includes(format)) throw new Error(`format ${format} is not allowed`);
    png = await image.rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch (err) {
    console.warn('Upload refused:', err.message);
    return res.status(400).json({ error: 'Please upload a JPG, PNG, GIF, WebP or SVG image.' });
  }
  const filename = `logo-${crypto.randomUUID()}.png`;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), png);
  res.json({ success: true, filename, url: `/uploads/${filename}` });
});

// Collects style wishes such as "gold foil logo" from what the visitor wrote.
async function findStyleNotes(history) {
  const historyText = history
    .filter(turn => turn.role === 'user' && turn.text !== '[Uploaded Logo]')
    .map(turn => turn.text)
    .join('\n')
    .slice(-4000);
  if (!historyText) return '';
  if (!hasAI()) return toLine(historyText, 300);

  const prompt = `You are a design requirements extractor. Analyze the following messages sent by a customer describing their custom packaging needs:
"${historyText}"

Identify any specific styling preferences they mentioned. Look for:
- Colors (e.g. "matte black", "kraft brown", "neon pink")
- Materials or textures (e.g. "corrugated cardboard", "smooth paperboard", "glossy finish")
- Style vibes (e.g. "minimalist", "luxury", "eco-friendly")
- Logo placement or treatment (e.g. "gold foil logo", "embossed", "centered logo")
- Any other specific print guidelines they wrote.

Return ONLY a short comma-separated list of these extracted style keywords (e.g., "matte black color, minimalist layout, glossy finish"). Do NOT write any introduction, explanation, or conversational text. If no specific style preferences are mentioned, return "none".`;

  try {
    const notes = toLine(await askAI([{ role: 'user', content: prompt }], 'You extract design preferences as short comma-separated lists.'), 300);
    return /^none\b/i.test(notes) ? '' : notes;
  } catch {
    return toLine(historyText, 300);
  }
}

app.post('/api/generate-demo', mockupLimit, async (req, res) => {
  const { logoFilename, specs, sessionId } = req.body || {};
  const productType = toLine(req.body?.productType, 40);
  if (!logoFilename || !/^[\w &/-]+$/.test(productType)) {
    return res.status(400).json({ error: 'A logo and a box type are required.' });
  }
  const file = logoPath(logoFilename);
  if (!file) return res.status(404).json({ error: 'Logo file not found. Please upload it again.' });

  const styleNotes = sessionId ? await findStyleNotes(getSession(sessionId).history) : '';
  const { image, usedAI } = await createMockup(await fs.promises.readFile(file), productType, cleanSpecs(specs), styleNotes);
  const filename = `mockup-${crypto.randomUUID()}.png`;
  await fs.promises.writeFile(path.join(GENERATED_DIR, filename), image);
  res.json({
    success: true,
    usedAI,
    productType,
    logoUrl: `/uploads/${logoFilename}`,
    imageUrl: `/uploads/generated/${filename}`
  });
});

app.post('/api/tts', voiceLimit, async (req, res) => {
  const text = toText(req.body?.text, 500);
  const lang = /^[a-z]{2}/i.exec(toText(req.body?.lang, 10))?.[0].toLowerCase() || 'en';
  if (!text) return res.status(400).json({ error: 'Text is required' });
  const audio = await speak(text, lang);
  if (!audio) return res.status(502).json({ error: 'No voice service is available right now.' });
  res.type('audio/mpeg').send(audio);
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The image can be at most 10 MB.' : 'The upload could not be read.' });
  }
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Something went wrong. Please try again.' : 'The request could not be read.' });
});

if (require.main === module) {
  removeOldFiles();
  setInterval(removeOldFiles, 60 * 60 * 1000).unref();
  setInterval(removeOldSessions, 5 * 60 * 1000).unref();
  app.listen(PORT, HOST, () => {
    console.log(`PackFocus-Bot is running at http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
    console.log(`AI: ${geminiAI ? 'Gemini' : hasAI() ? 'OpenRouter' : 'no key set, using fixed replies'}`);
    if (ALLOWED_ORIGINS.length === 0) console.log('ALLOWED_ORIGINS is empty, so the widget works only on this server.');
  });
}

module.exports = { app, sessions, getSession, removeOldSessions, removeOldFiles, findContactInfo };
