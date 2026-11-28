'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROVIDER_PRESETS,
  resolveSmtp,
  buildTransport,
  renderBody,
  sendMessage,
  sendTestEmail,
} = require('../src/main/email');

function configFor(provider, smtp = {}, emailExtras = {}) {
  return {
    email: {
      provider,
      smtp: {
        host: '',
        port: 587,
        secure: false,
        user: '',
        pass: '',
        fromName: 'Santa Photos',
        fromAddress: '',
        ...smtp,
      },
      subject: 'Your Santa photos',
      bodyTemplate: 'Hi {{name}}, {{count}} photos are attached.',
      ...emailExtras,
    },
  };
}

test('provider presets resolve host, port and secure when host is empty', () => {
  const expected = [
    ['gmail', 'smtp.gmail.com', 465, true],
    ['ses', 'email-smtp.us-east-1.amazonaws.com', 587, false],
    ['mailgun', 'smtp.mailgun.org', 587, false],
    ['sendgrid', 'smtp.sendgrid.net', 587, false],
    ['o365', 'smtp.office365.com', 587, false],
    ['workspace', 'smtp.gmail.com', 587, false],
    ['smtp', '', 587, false],
  ];

  for (const [provider, host, port, secure] of expected) {
    assert.equal(PROVIDER_PRESETS[provider].host.length > 0, host.length > 0);
    const smtp = resolveSmtp(configFor(provider));
    assert.equal(smtp.host, host, provider);
    assert.equal(smtp.port, port, provider);
    assert.equal(smtp.secure, secure, provider);
  }
});

test('SES uses the configured region in the preset host', () => {
  const smtp = resolveSmtp(configFor('ses', {}, { region: 'ap-southeast-2' }));
  assert.equal(smtp.host, 'email-smtp.ap-southeast-2.amazonaws.com');
});

test('an explicit host wins over presets, with its port and security', () => {
  const smtp = resolveSmtp(configFor('gmail', {
    host: 'smtp.example.com', port: 2525, secure: true,
    user: ' user@example.com ', pass: 'secret', fromName: ' Booth ', fromAddress: ' booth@example.com ',
  }));

  assert.equal(smtp.host, 'smtp.example.com');
  assert.equal(smtp.port, 2525);
  assert.equal(smtp.secure, true);
  assert.equal(smtp.user, 'user@example.com');
  assert.equal(smtp.pass, 'secret');
  assert.equal(smtp.fromName, 'Booth');
  assert.equal(smtp.fromAddress, 'booth@example.com');
});

test('a deliberately non-default port survives preset host resolution', () => {
  const smtp = resolveSmtp(configFor('gmail', { port: 2525 }));
  assert.equal(smtp.host, 'smtp.gmail.com');
  assert.equal(smtp.port, 2525);
  assert.equal(smtp.secure, true);
});

test('buildTransport creates a nodemailer transporter with the resolved settings', () => {
  const transporter = buildTransport(configFor('gmail', { user: 'u@example.com', pass: 'pw' }));
  assert.equal(typeof transporter.sendMail, 'function');
  assert.equal(transporter.options.host, 'smtp.gmail.com');
  assert.equal(transporter.options.port, 465);
  assert.equal(transporter.options.secure, true);
  assert.deepEqual(transporter.options.auth, { user: 'u@example.com', pass: 'pw' });

  assert.throws(() => buildTransport(configFor('smtp')), /SMTP host is not configured/);
});

test('renderBody replaces {{tokens}} and leaves unknown values empty', () => {
  const vars = { name: 'Sam', count: 3, nothing: null };
  const rendered = renderBody('Hi {{ name }}, {{count}} photos. {{missing}} {{nothing}}', vars);
  assert.equal(rendered, 'Hi Sam, 3 photos.  ');
  assert.deepEqual(vars, { name: 'Sam', count: 3, nothing: null });
  assert.equal(renderBody(null, vars), '');
});

test('sendMessage rejects invalid input and wraps transport errors', async () => {
  const messages = [];
  const transporter = { sendMail: async (message) => { messages.push(message); return { messageId: '1' }; } };

  const info = await sendMessage(transporter, {
    from: { name: 'Booth', address: 'booth@example.com' },
    to: 'family@example.com',
    subject: 'Photos',
    text: 'hello',
    attachments: [{ filename: 'a.jpg', path: '/tmp/a.jpg' }],
  });
  assert.equal(info.messageId, '1');
  assert.equal(messages[0].to, 'family@example.com');
  assert.equal(messages[0].attachments.length, 1);

  await assert.rejects(() => sendMessage(transporter, { to: 'nope' }), /valid recipient/);
  await assert.rejects(
    () => sendMessage({ sendMail: async () => { throw new Error('ECONNECTION'); } }, { to: 'a@b' }),
    /SMTP send failed: ECONNECTION/,
  );
});

test('sendTestEmail verifies the transport and defaults from to the recipient', async () => {
  const sent = [];
  const fake = (config) => {
    assert.equal(config.email.provider, 'gmail');
    return { sendMail: async (message) => { sent.push(message); } };
  };

  const result = await sendTestEmail(
    configFor('gmail', { fromName: 'Santa Photos' }),
    ' family@example.com ',
    { createTransport: fake },
  );
  assert.equal(result, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'family@example.com');
  assert.deepEqual(sent[0].from, { name: 'Santa Photos', address: 'family@example.com' });
  assert.match(sent[0].text, /test email/i);

  await assert.rejects(
    () => sendTestEmail(configFor('gmail'), 'bad-address', { createTransport: fake }),
    /valid recipient/,
  );
});
