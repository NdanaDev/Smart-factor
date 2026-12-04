import nodemailer from 'nodemailer';

// How codes reach people (docs/flows.md, sign-up):
//  - email: real, over SMTP when SMTP_URL is set;
//  - SMS: the Africa's Talking SANDBOX (simulated; shows in their online simulator).
// Without those settings, codes are printed to the server console so the flow
// can still be tested locally. `transport` says which one was used.

const AT_SANDBOX_URL = 'https://api.sandbox.africastalking.com/version1/messaging';

export function createMailer({ smtpUrl, from, log = console.log }) {
  if (!smtpUrl) {
    return {
      transport: 'console',
      async send({ to, subject, text }) {
        log(`[mail:console] to=${to} subject="${subject}" ${text}`);
        return { transport: 'console' };
      },
    };
  }
  const transporter = nodemailer.createTransport(smtpUrl);
  return {
    transport: 'smtp',
    async send({ to, subject, text }) {
      await transporter.sendMail({ from, to, subject, text });
      return { transport: 'smtp' };
    },
  };
}

export function createSms({ username, apiKey, fetch = globalThis.fetch, timeoutMs = 5000, log = console.log }) {
  if (!username || !apiKey) {
    return {
      transport: 'console',
      async send({ to, message }) {
        log(`[sms:console] to=${to} ${message}`);
        return { transport: 'console' };
      },
    };
  }
  if (username !== 'sandbox') throw new Error('createSms: only the Africa\'s Talking sandbox is allowed in the prototype (AT_USERNAME=sandbox)');
  return {
    transport: 'africastalking-sandbox',
    async send({ to, message }) {
      const res = await fetch(AT_SANDBOX_URL, {
        method: 'POST',
        headers: { apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, to, message }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Africa's Talking sandbox answered ${res.status}`);
      return { transport: 'africastalking-sandbox' };
    },
  };
}
