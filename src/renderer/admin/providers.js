'use strict';

// SMTP provider presets and admin-panel guides, shared by the renderer and
// node:test. Keep the host, port and secure values in sync with
// src/main/email.js. The guides only contain static text, so they can be
// rendered straight into the admin form without injecting user input.
(function expose(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SmtpPresets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  const PRESETS = {
    smtp: {
      host: '', port: 587, secure: false,
      note: 'Custom SMTP relay: enter the host, port and security settings supplied by your provider.',
    },
    gmail: {
      host: 'smtp.gmail.com', port: 465, secure: true,
      note: 'Gmail: use a 16-character App Password, not your normal Google password.',
    },
    workspace: {
      host: 'smtp.gmail.com', port: 587, secure: false,
      note: 'Google Workspace: use an App Password if allowed, otherwise ask your admin for an SMTP relay.',
    },
    ses: {
      host: '', port: 587, secure: false,
      note: 'Amazon SES SMTP: set your region; leave host blank to build the endpoint automatically.',
    },
    mailgun: {
      host: 'smtp.mailgun.org', port: 587, secure: false,
      note: 'Mailgun: use the SMTP credentials from your domain settings, not your Mailgun login.',
    },
    sendgrid: {
      host: 'smtp.sendgrid.net', port: 587, secure: false,
      note: 'SendGrid: user is literally “apikey”, password is your API key.',
    },
    microsoft: {
      host: '', port: 587, secure: false,
      note: 'Microsoft OAuth: sign in with a personal or work account. No SMTP password is used.',
    },
  };

  // Longer form documentation shown in a <details> block in the Email panel.
  // Each guide explains the credentials, port/TLS choice and the typical
  // failure mode, so the admin does not have to guess why a send was rejected.
  const GUIDES = {
    smtp: {
      title: 'Custom SMTP relay',
      steps: [
        'Enter the host, port and security settings given to you by your provider.',
        'Port 465 means implicit TLS: turn “Use TLS” on. Port 587 means STARTTLS: leave it off.',
        'Use the full SMTP username and password. Many providers require an app password or API key rather than the account password.',
        'Set From address to an address the relay is authorised to send from.',
      ],
      warning: 'This app supports username/password SMTP only. Providers that require OAuth2 will not work.',
    },
    gmail: {
      title: 'Gmail',
      steps: [
        'Turn on 2-Step Verification at myaccount.google.com/security.',
        'If Google says “The setting that you are looking for is not available for your account”, add a phone number or authenticator app under 2-Step Verification — a passkey or security key on its own does not qualify. Check you are signed into the same Gmail address you are configuring, and wait a few minutes after enabling it.',
        'Go to myaccount.google.com/apppasswords, choose app “Mail”, and create a password (name it e.g. “Photo Booth”).',
        'Google shows 16 characters in four groups like “abcd efgh ijkl mnop”. Paste only the 16 characters — the spaces are not part of the password.',
        'SMTP user and From address must be the full Gmail address, e.g. someone@gmail.com.',
        'Port 465 with “Use TLS” on is already filled in. Save changes, then use Send test email.',
      ],
      warning: 'Your normal Google sign-in password will be rejected with 535 BadCredentials. A passkey- or security-key-only account can report 2-Step Verification as on yet still be refused an App Password. Changing your Google password revokes every App Password, so generate a new one.',
    },
    workspace: {
      title: 'Google Workspace',
      steps: [
        'If App Passwords are allowed for your account, follow the Gmail guide using your full work address.',
        'Otherwise ask your administrator for the Workspace SMTP relay host and credentials, then switch Provider to SMTP.',
        'Port 587 with “Use TLS” off (STARTTLS) is filled in for the Gmail route.',
      ],
      warning: 'Workspace admins often disable App Passwords and SMTP AUTH. This app has no Google OAuth2 support, so a relay is the dependable option.',
    },
    ses: {
      title: 'Amazon SES',
      steps: [
        'Create SMTP credentials in the SES console. These are different from your AWS login access keys.',
        'Enter the region below, e.g. ap-southeast-2. Leave SMTP host blank so the endpoint email-smtp.<region>.amazonaws.com is built for you.',
        'Port 587 with “Use TLS” off (STARTTLS) is filled in.',
        'Verify the From address or domain in SES, otherwise SES will reject messages.',
      ],
      warning: 'New SES accounts start in sandbox mode: recipients must also be verified until you request production access.',
    },
    mailgun: {
      title: 'Mailgun',
      steps: [
        'In Mailgun, open Sending → Domain settings → SMTP credentials.',
        'Use the full SMTP username and password shown there, not your Mailgun login.',
        'Port 587 with “Use TLS” off (STARTTLS) is filled in.',
        'Set From address to an address on your authorised Mailgun domain.',
      ],
      warning: 'Sandbox domains only deliver to authorised recipients. Use a verified custom domain for guest emails.',
    },
    sendgrid: {
      title: 'SendGrid',
      steps: [
        'Create an API key with Mail Send permission at Settings → API Keys.',
        'SMTP user is literally “apikey” in lowercase. SMTP password is the API key itself.',
        'Port 587 with “Use TLS” off (STARTTLS) is filled in.',
        'Verify a single sender or domain and use it as the From address.',
      ],
      warning: 'Do not paste your SendGrid login password; it will be rejected. The API key is the password.',
    },
    microsoft: {
      title: 'Microsoft OAuth (personal or work)',
      steps: [
        'In the Microsoft Entra admin centre (entra.microsoft.com), create an App registration named “Santa Photo Booth”. For supported account types choose “Accounts in any organizational directory and personal Microsoft accounts”.',
        'Under Authentication → Add a platform → Mobile and desktop applications, add the redirect URI http://localhost/callback. The port is chosen automatically and ignored when matching.',
        'Under API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online → Delegated permissions, add SMTP.Send. Offline access is requested automatically so the sign-in survives restarts.',
        'Paste the Application (client) ID into the field below. Leave Tenant as “common” to allow both personal and work accounts; a work account may need an administrator to grant consent.',
        'Click “Sign in with Microsoft”, choose the personal or work mailbox you want to send from, and approve. Your browser will say you can close the window.',
        'The app fills SMTP user, From address and the correct host automatically: smtp-mail.outlook.com for Hotmail/Live/Outlook.com, smtp.office365.com for Microsoft 365. Port 587 with “Use TLS” off means STARTTLS. Save changes, then Send test email.',
      ],
      warning: 'No password is used. Tokens are encrypted with the OS keychain where available. Microsoft 365 may require SMTP AUTH enabled on the mailbox; a few newly created personal Outlook.com accounts have SMTP AUTH disabled by Microsoft with no user-side fix — if you see 535 5.7.139, use another sending provider.',
    },
  };

  function presetFor(provider) {
    return PRESETS[provider] || PRESETS.smtp;
  }

  function guideFor(provider) {
    return GUIDES[provider] || GUIDES.smtp;
  }

  // 465 is implicit TLS; 587 is STARTTLS. Mixing them produces OpenSSL's
  // WRONG_VERSION_NUMBER error, so catch it before the config is saved.
  function tlsMismatchError(port, secure) {
    const value = Number(port);
    if (value === 465 && !secure) return 'Port 465 needs “Use TLS” turned on (implicit TLS).';
    if (value === 587 && secure) return 'Port 587 needs “Use TLS” turned off (STARTTLS).';
    return null;
  }

  return { PRESETS, GUIDES, presetFor, guideFor, tlsMismatchError };
});
