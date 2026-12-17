// Saves every lead to data/leads.jsonl and emails it when SMTP is set up.
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const { env, escapeHtml } = require('./util');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const EMAIL_PATTERN = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:.]+$/;

const isEmail = value => value.length <= 254 && EMAIL_PATTERN.test(value);

function buildEmail(lead, history) {
  const row = (label, value) => (value ? `
    <tr>
      <td style="padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-weight: bold; width: 130px;">${label}:</td>
      <td style="padding: 8px 0; border-bottom: 1px solid #f3f4f6;">${escapeHtml(value)}</td>
    </tr>` : '');

  const chat = history.map(turn => {
    const fromBot = turn.role === 'model';
    return `<div style="text-align: ${fromBot ? 'left' : 'right'}; margin-bottom: 12px;">
      <span style="font-size: 11px; color: #6b7280; display: block; margin-bottom: 2px;">${fromBot ? 'AI Assistant' : 'Customer'}</span>
      <div style="display: inline-block; padding: 8px 12px; border-radius: 8px; background-color: ${fromBot ? '#f3f4f6' : '#e0e7ff'}; max-width: 80%; text-align: left; font-size: 14px;">
        ${escapeHtml(turn.text).replace(/\n/g, '<br>')}
      </div>
    </div>`;
  }).join('');

  const companyName = env('COMPANY_NAME', 'PackVibe Solutions');
  return {
    from: { name: `${companyName} Bot`, address: env('SMTP_USER') },
    to: env('COMPANY_EMAIL'),
    replyTo: lead.email,
    subject: `New lead: ${lead.name || lead.email}${lead.company ? ` (${lead.company})` : ''}`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; padding: 24px; border-radius: 12px;">
        <h2 style="color: #1a1a2e; margin-top: 0;">New packaging lead</h2>
        <p>A customer shared these details in the chat. They were typed by the visitor and are not verified.</p>
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
          ${row('Name', lead.name)}${row('Company', lead.company)}${row('Email', lead.email)}${row('Phone', lead.phone)}${row('Business type', lead.businessType)}
        </table>
        <h3 style="color: #374151; border-top: 1px solid #e5e7eb; padding-top: 16px;">Chat history</h3>
        <div style="padding: 16px; border-radius: 8px; background-color: #fafafa;">${chat || 'No messages.'}</div>
      </div>`
  };
}

// The lead is written to disk first, so an email problem never loses it.
async function saveLead(lead, history) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const entry = { savedAt: new Date().toISOString(), ...lead, chat: history };
  fs.appendFileSync(path.join(DATA_DIR, 'leads.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 });

  if (!env('SMTP_USER') || !env('SMTP_PASS') || !env('COMPANY_EMAIL')) {
    console.log('New lead saved to data/leads.jsonl. Email is not set up.');
    return { emailed: false };
  }
  try {
    const port = Number(env('SMTP_PORT', '587'));
    const transporter = nodemailer.createTransport({
      host: env('SMTP_HOST', 'smtp.gmail.com'),
      port,
      secure: port === 465,
      auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
      connectionTimeout: 10000,
      socketTimeout: 20000
    });
    await transporter.sendMail(buildEmail(lead, history));
    return { emailed: true };
  } catch (err) {
    console.error('The lead was saved, but the email could not be sent:', err.message);
    return { emailed: false };
  }
}

module.exports = { saveLead, buildEmail, isEmail };
