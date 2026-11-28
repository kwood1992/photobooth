'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROVIDER_PRESETS,
  smtpHostForMicrosoft,
  resolveSmtp,
  buildTransport,
  renderBody,
  renderEmailBody,
  htmlToText,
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

test('Microsoft OAuth picks the SMTP host from the signed-in account', () => {
  assert.equal(smtpHostForMicrosoft('someone@hotmail.com'), 'smtp-mail.outlook.com');
  assert.equal(smtpHostForMicrosoft('someone@outlook.com'), 'smtp-mail.outlook.com');
  assert.equal(smtpHostForMicrosoft('someone@contoso.com'), 'smtp.office365.com');

  const personal = resolveSmtp(configFor('microsoft', {}, {
    oauth: { signedInAs: 'someone@hotmail.com' },
  }));
  assert.equal(personal.host, 'smtp-mail.outlook.com');
  assert.equal(personal.port, 587);
  assert.equal(personal.secure, false);

  const work = resolveSmtp(configFor('microsoft', {}, {
    oauth: { signedInAs: 'someone@contoso.com' },
  }));
  assert.equal(work.host, 'smtp.office365.com');
});

test('buildTransport uses OAuth2 auth for Microsoft with an access token', () => {
  const refreshCallback = () => {};
  const config = configFor('microsoft', { user: 'someone@hotmail.com' }, {
    oauth: {
      signedInAs: 'someone@hotmail.com',
      accessToken: 'access-token',
      refreshCallback,
    },
  });
  const transporter = buildTransport(config);
  assert.equal(transporter.options.host, 'smtp-mail.outlook.com');
  assert.equal(transporter.options.auth.type, 'OAuth2');
  assert.equal(transporter.options.auth.user, 'someone@hotmail.com');
  assert.equal(transporter.options.auth.accessToken, 'access-token');
  assert.equal(transporter.options.auth.provisionCallback, refreshCallback);
});

test('buildTransport refuses Microsoft sends before sign-in', () => {
  assert.throws(
    () => buildTransport(configFor('microsoft', { user: 'someone@hotmail.com' })),
    /Microsoft sign-in is required/,
  );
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

test('renderEmailBody defaults to plain text with no html part', () => {
  const config = configFor('smtp', {}, { bodyTemplate: 'Hi {{name}}' });
  assert.deepEqual(renderEmailBody(config, { name: 'Sam' }), { text: 'Hi Sam' });
});

test('renderEmailBody escapes HTML tokens and builds a plain-text alternative', () => {
  const config = configFor('smtp', {}, {
    bodyFormat: 'html',
    bodyTemplate: '<p>Hi {{ name }}</p><p>{{count}} photos for {{email}}</p>',
  });
  const body = renderEmailBody(config, {
    name: '<script>alert(1)</script>',
    count: 2,
    email: 'sam+photos@example.com',
  });

  assert.equal(
    body.html,
    '<p>Hi &lt;script&gt;alert(1)&lt;/script&gt;</p><p>2 photos for sam+photos@example.com</p>',
  );
  assert.equal(
    body.text,
    'Hi <script>alert(1)</script>\n2 photos for sam+photos@example.com',
  );
  assert.doesNotMatch(body.html, /<script>/);
});

test('htmlToText keeps line breaks, list bullets and decoded entities', () => {
  assert.equal(
    htmlToText('<h1>Photos</h1><p>Line one<br>Line two</p><ul><li>A &amp; B</li><li>C</li></ul>'),
    'Photos\nLine one\nLine two\n• A & B\n• C',
  );
  assert.equal(htmlToText(null), '');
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
  assert.match(sent[0].text, /Hi Guest, 2 photos are attached\./);
  assert.equal(sent[0].html, undefined);

  await assert.rejects(
    () => sendTestEmail(configFor('gmail'), 'bad-address', { createTransport: fake }),
    /valid recipient/,
  );
});

test('sendMessage forwards a html part when supplied', async () => {
  const messages = [];
  const transporter = { sendMail: async (message) => { messages.push(message); } };
  await sendMessage(transporter, { to: 'a@b', text: 'plain', html: '<p>rich</p>' });
  assert.equal(messages[0].text, 'plain');
  assert.equal(messages[0].html, '<p>rich</p>');
});

test('sendTestEmail previews the configured HTML template', async () => {
  const sent = [];
  const fake = () => ({ sendMail: async (message) => { sent.push(message); } });
  await sendTestEmail(
    configFor('gmail', {}, {
      bodyFormat: 'html',
      bodyTemplate: '<p>Photos for {{email}}</p>',
    }),
    'family@example.com',
    { createTransport: fake },
  );
  assert.equal(sent[0].html, '<p>Photos for family@example.com</p>');
  assert.equal(sent[0].text, 'Photos for family@example.com');
});
