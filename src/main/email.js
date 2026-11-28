'use strict';

// SMTP delivery helpers. Pure Node (nodemailer is pure JS), so this module can
// be exercised by node:test without launching Electron.

const nodemailer = require('nodemailer');

const BASIC_EMAIL = /^[^\s@]+@[^\s@]+$/;
const DEFAULT_SMTP_PORT = 587;

// Presets are used only when the configured host is empty. port/secure values
// in them are defaults: a deliberately non-default configured port still wins.
const PROVIDER_PRESETS = {
  smtp: { host: '', port: DEFAULT_SMTP_PORT, secure: false },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true },
  ses: { host: 'email-smtp.<region>.amazonaws.com', port: DEFAULT_SMTP_PORT, secure: false },
  mailgun: { host: 'smtp.mailgun.org', port: DEFAULT_SMTP_PORT, secure: false },
  sendgrid: { host: 'smtp.sendgrid.net', port: DEFAULT_SMTP_PORT, secure: false },
  workspace: { host: 'smtp.gmail.com', port: DEFAULT_SMTP_PORT, secure: false },
  // Host is derived from the signed-in account (personal vs Microsoft 365).
  microsoft: { host: '', port: DEFAULT_SMTP_PORT, secure: false },
};

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toPort(value) {
  if (value == null || value === '') return null;
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

const PERSONAL_MICROSOFT_DOMAINS = new Set([
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'live.co.uk', 'hotmail.co.uk',
]);

// Personal Microsoft mailboxes use smtp-mail.outlook.com; Microsoft 365
// mailboxes use smtp.office365.com. Both accept XOAUTH2 on port 587/STARTTLS.
function smtpHostForMicrosoft(address) {
  const value = trimmed(address).toLowerCase();
  const domain = value.includes('@') ? value.split('@').pop() : '';
  return PERSONAL_MICROSOFT_DOMAINS.has(domain)
    ? 'smtp-mail.outlook.com'
    : 'smtp.office365.com';
}

function presetHost(provider, email, smtp) {
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.smtp;
  if (provider === 'microsoft') {
    return trimmed(smtp.host) || smtpHostForMicrosoft(email.oauth && email.oauth.signedInAs);
  }
  if (provider !== 'ses') return preset.host;
  // config.js has no SES region field yet; accept a few natural locations and
  // fall back to the usual default region.
  const region = trimmed(email.region)
    || trimmed(email.sesRegion)
    || trimmed(smtp.region)
    || trimmed(process.env.AWS_REGION)
    || 'us-east-1';
  return preset.host.replace('<region>', region);
}

// Returns a normalized copy of config.email.smtp. Never mutates the config.
function resolveSmtp(config) {
  const email = isObject(config && config.email) ? config.email : {};
  const smtp = isObject(email.smtp) ? email.smtp : {};
  const provider = typeof email.provider === 'string' ? email.provider : 'smtp';
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.smtp;

  const host = trimmed(smtp.host);
  const configuredPort = toPort(smtp.port);
  const configuredSecure = toBoolean(smtp.secure);

  // getEffectiveConfig() supplies port 587 / secure false even when the user
  // never touched them. When relying on a preset, those defaults must not mask
  // the preset's own port/security (e.g. Gmail's 465 + implicit TLS).
  const port = !host && configuredPort === DEFAULT_SMTP_PORT
    ? preset.port
    : (configuredPort ?? preset.port);
  const secure = host
    ? (configuredSecure ?? preset.secure)
    : (configuredSecure === true ? true : preset.secure);

  return {
    ...smtp,
    provider,
    host: host || presetHost(provider, email, smtp),
    port,
    secure,
    user: trimmed(smtp.user),
    pass: typeof smtp.pass === 'string' ? smtp.pass : '',
    fromName: trimmed(smtp.fromName),
    fromAddress: trimmed(smtp.fromAddress),
  };
}

function buildTransport(config) {
  const smtp = resolveSmtp(config);
  if (!smtp.host) throw new Error('SMTP host is not configured');
  const options = { host: smtp.host, port: smtp.port, secure: smtp.secure };

  if (smtp.provider === 'microsoft') {
    const oauth = isObject(config && config.email && config.email.oauth) ? config.email.oauth : {};
    const accessToken = trimmed(oauth.accessToken);
    if (!accessToken) {
      throw new Error('Microsoft sign-in is required. Open Admin → Email → Sign in with Microsoft.');
    }
    // Nodemailer builds the SASL XOAUTH2 string. A provision callback lets it
    // ask for a fresh token mid-send if Microsoft rejects the cached one.
    options.auth = {
      type: 'OAuth2',
      user: smtp.user,
      accessToken,
      provisionCallback: typeof oauth.refreshCallback === 'function'
        ? oauth.refreshCallback
        : (_user, _renew, callback) => callback(new Error('Microsoft token expired; sign in again in Admin → Email.')),
    };
  } else if (smtp.user) {
    options.auth = { user: smtp.user, pass: smtp.pass };
  }
  return nodemailer.createTransport(options);
}

// Minimal {{token}} substitution for the configured body template. Unknown
// tokens become empty strings; values are stringified. In HTML templates the
// substituted values are escaped so a guest-supplied address cannot inject
// markup — the template itself is trusted admin content.
const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

function renderBody(template, vars = {}, { escape = false } = {}) {
  if (typeof template !== 'string') return '';
  const source = isObject(vars) ? vars : {};
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, key) => {
    if (!Object.prototype.hasOwnProperty.call(source, key)) return '';
    const value = source[key];
    if (value == null) return '';
    return escape ? escapeHtml(value) : String(value);
  });
}

// Plain-text alternative for HTML messages. Keeps the same words and line
// breaks, so text-only mail clients and screen readers still get the message.
function htmlToText(html) {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, "'")
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Renders the configured template into nodemailer's text/html fields. HTML
// bodies always carry an auto-generated plain-text alternative.
function renderEmailBody(config, vars = {}) {
  const email = isObject(config && config.email) ? config.email : {};
  const template = typeof email.bodyTemplate === 'string' ? email.bodyTemplate : '';
  if (email.bodyFormat === 'html') {
    const html = renderBody(template, vars, { escape: true });
    return { text: htmlToText(html), html };
  }
  return { text: renderBody(template, vars) };
}

async function sendMessage(transporter, { to, subject, text, html, attachments, from } = {}) {
  if (!transporter || typeof transporter.sendMail !== 'function') {
    throw new TypeError('sendMessage requires a nodemailer transporter');
  }
  const recipient = trimmed(to);
  if (!BASIC_EMAIL.test(recipient)) throw new TypeError('A valid recipient email address is required');

  const message = {
    to: recipient,
    subject: typeof subject === 'string' ? subject : '',
    text: typeof text === 'string' ? text : '',
  };
  if (typeof html === 'string') message.html = html;
  if (attachments != null) {
    if (!Array.isArray(attachments)) throw new TypeError('attachments must be an array');
    message.attachments = attachments;
  }
  if (from != null) message.from = from;

  try {
    return await transporter.sendMail(message);
  } catch (err) {
    const detail = (err && err.message) || String(err);
    throw new Error(`SMTP send failed: ${detail}`);
  }
}

// Verifies the transport by sending a tiny message. `createTransport` is
// injectable so tests can verify the message without touching the network.
async function sendTestEmail(config, to, { createTransport = buildTransport } = {}) {
  const recipient = trimmed(to);
  if (!BASIC_EMAIL.test(recipient)) throw new TypeError('A valid recipient email address is required');

  const smtp = resolveSmtp(config);
  if (!smtp.host) throw new Error('SMTP host is not configured');

  const transport = createTransport(config);
  // Use the real template so the test doubles as a formatting preview.
  const body = renderEmailBody(config, {
    email: recipient,
    name: 'Guest',
    photoCount: 2,
    count: 2,
    date: new Date().toLocaleDateString(),
  });
  await sendMessage(transport, {
    from: { name: smtp.fromName || undefined, address: smtp.fromAddress || recipient },
    to: recipient,
    subject: 'Photobooth test email',
    ...body,
  });
}

module.exports = {
  PROVIDER_PRESETS,
  smtpHostForMicrosoft,
  resolveSmtp,
  buildTransport,
  renderBody,
  renderEmailBody,
  htmlToText,
  sendMessage,
  sendTestEmail,
};
