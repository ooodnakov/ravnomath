import { randomUUID } from 'node:crypto';
import tls from 'node:tls';
import type { AppLogger, EmailMessage, Mailer, SendMailInput } from '../types.ts';

export interface BuildMimeMessageInput {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageDomain?: string;
}

export interface SendRawEmailPayload {
  from: string;
  fromHeader: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  rawMessage: string;
}

export interface CreateMailerOptions {
  host?: string;
  port?: number;
  user?: string;
  pass?: string;
  from?: string;
  logger?: AppLogger | null;
  sendRaw?: ((payload: SendRawEmailPayload) => Promise<void> | void) | null;
}

const DEFAULT_SMTP_HOST = '';
const DEFAULT_SMTP_PORT = 465;
const DEFAULT_SMTP_USER = '';
const DEFAULT_MESSAGE_DOMAIN = 'localhost';
const DEFAULT_FROM_NAME = 'Математика';
const SMTP_TIMEOUT_MS = 15_000;

function sanitizeHeaderValue(value: unknown): string {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeMimeWord(text: string): string {
  const clean = sanitizeHeaderValue(text);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function extractAddress(raw: unknown): string {
  const clean = sanitizeHeaderValue(raw);
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(clean);
  if (angle) return angle[1];
  return clean;
}

function formatFromHeader(fromRaw: string, fallbackUser: string): string {
  const clean = sanitizeHeaderValue(fromRaw);
  if (!clean) {
    return `${encodeMimeWord(DEFAULT_FROM_NAME)} <${fallbackUser}>`;
  }
  const match = /^(.*?)<([^<>\s]+@[^<>\s]+)>$/.exec(clean);
  if (match) {
    const display = match[1].trim().replace(/^"|"$/g, '');
    const addr = match[2].trim();
    return display ? `${encodeMimeWord(display)} <${addr}>` : `<${addr}>`;
  }
  return `${encodeMimeWord(DEFAULT_FROM_NAME)} <${clean}>`;
}

function chunkBase64(text: unknown): string {
  const b64 = Buffer.from(String(text || ''), 'utf8').toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

function escapeHtml(value: unknown): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildMimeMessage({
  from,
  to,
  subject,
  text,
  html,
  messageDomain = DEFAULT_MESSAGE_DOMAIN,
}: BuildMimeMessageInput): string {
  const boundary = `anymath_${randomUUID().replace(/-/g, '')}`;
  const date = new Date().toUTCString();
  const messageId = `<${randomUUID()}@${messageDomain}>`;
  const cleanTo = extractAddress(to);

  const headers = [
    `From: ${from}`,
    `To: <${cleanTo}>`,
    `Subject: ${encodeMimeWord(subject)}`,
    `Date: ${date}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    chunkBase64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    chunkBase64(html || `<pre>${escapeHtml(text)}</pre>`),
    `--${boundary}--`,
  ];

  const raw = `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n`;
  // RFC 5321 dot-stuffing for DATA body safety
  return raw.replace(/(^|\r\n)\./g, '$1..');
}

interface EditorialEmailHtmlOptions {
  greeting: string;
  lead?: string;
  heading?: string;
  bodyParagraphs?: string[];
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}

function renderEditorialEmailHtml({
  greeting,
  lead = '',
  heading = '',
  bodyParagraphs = [],
  ctaLabel = '',
  ctaUrl = '',
  footerNote = '',
}: EditorialEmailHtmlOptions): string {
  const cleanCtaUrl = String(ctaUrl || '').trim();
  const cleanCtaLabel = sanitizeHeaderValue(ctaLabel);
  const headingHtml = heading
    ? `<p style="margin:0 0 10px;font-family:Georgia,'Times New Roman',serif;font-size:18px;line-height:1.35;font-weight:600;color:#151b20;">${escapeHtml(heading)}</p>`
    : '';
  const leadHtml = lead
    ? `<p style="margin:0 0 22px;color:#46515c;">${escapeHtml(lead)}</p>`
    : '';
  const paragraphsHtml = bodyParagraphs
    .filter((line) => typeof line === 'string' && line.trim())
    .map((line) => `<p style="margin:0 0 14px;color:#46515c;">${escapeHtml(line.trim())}</p>`)
    .join('\n        ');
  const ctaHtml =
    cleanCtaUrl && cleanCtaLabel
      ? `<p style="margin:8px 0 22px;">
          <a href="${escapeHtml(cleanCtaUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1f4fd8;color:#ffffff;text-decoration:none;font-weight:500;font-size:15px;">${escapeHtml(cleanCtaLabel)}</a>
        </p>
        <p style="margin:0 0 8px;font-size:13px;color:#6c7782;">Если кнопка не открывается, скопируйте ссылку в браузер:</p>
        <p style="margin:0 0 18px;font-size:13px;word-break:break-all;color:#1a44be;">${escapeHtml(cleanCtaUrl)}</p>`
      : '';
  const footerHtml = footerNote
    ? `<hr style="border:0;border-top:1px solid #e4e8ec;margin:18px 0 14px;" />
        <p style="margin:0;font-size:12px;color:#6c7782;">${escapeHtml(footerNote)}</p>`
    : '';

  return `<!doctype html>
<html lang="ru">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px 16px;background:#eef1f3;color:#151b20;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d5dbe1;border-radius:14px;">
    <tr>
      <td style="padding:28px 30px 10px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td width="28" height="28" align="center" valign="middle" style="width:28px;height:28px;background:#1f4fd8;border-radius:7px;padding:0;vertical-align:middle;text-align:center;">
              <div style="width:12px;height:2px;background:#ffffff;border-radius:1px;margin:0 auto 4px auto;font-size:0;line-height:0;overflow:hidden;"></div>
              <div style="width:12px;height:2px;background:#ffffff;border-radius:1px;margin:0 auto;font-size:0;line-height:0;overflow:hidden;"></div>
            </td>
            <td width="10" style="width:10px;font-size:0;line-height:0;">&nbsp;</td>
            <td valign="middle" style="font-family:Georgia,'Times New Roman',serif;font-size:19px;line-height:28px;font-weight:600;color:#151b20;vertical-align:middle;">Математика</td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 30px 28px;font-size:15px;line-height:1.6;color:#151b20;">
        <p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>
        ${headingHtml}
        ${leadHtml}
        ${paragraphsHtml}
        ${ctaHtml}
        ${footerHtml}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildVerificationEmail({
  fullName = '',
  verifyUrl,
}: {
  fullName?: string;
  verifyUrl: string;
}): EmailMessage {
  const safeName = sanitizeHeaderValue(fullName);
  const greeting = safeName ? `Здравствуйте, ${safeName}.` : 'Здравствуйте.';
  const subject = 'Подтвердите почту — Математика';

  const text = [
    greeting,
    '',
    'Чтобы подтвердить электронную почту для вашего аккаунта на платформе «Математика», перейдите по ссылке:',
    verifyUrl,
    '',
    'Ссылка действует 24 часа. Если вы не регистрировались на платформе, просто проигнорируйте это письмо.',
  ].join('\n');

  const html = renderEditorialEmailHtml({
    greeting,
    lead: 'Подтвердите электронную почту, чтобы завершить настройку аккаунта на платформе «Математика».',
    ctaLabel: 'Подтвердить почту',
    ctaUrl: verifyUrl,
    footerNote: 'Ссылка действует 24 часа. Если вы не запрашивали это письмо, просто проигнорируйте его.',
  });

  return { subject, text, html };
}

export function buildPasswordResetEmail({
  fullName = '',
  resetUrl,
}: {
  fullName?: string;
  resetUrl: string;
}): EmailMessage {
  const safeName = sanitizeHeaderValue(fullName);
  const greeting = safeName ? `Здравствуйте, ${safeName}.` : 'Здравствуйте.';
  const subject = 'Сброс пароля — Математика';

  const text = [
    greeting,
    '',
    'Мы получили запрос на сброс пароля для вашего аккаунта на платформе «Математика». Перейдите по ссылке, чтобы задать новый пароль:',
    resetUrl,
    '',
    'Ссылка действует 1 час. Если вы не запрашивали сброс пароля, просто проигнорируйте это письмо — текущий пароль останется прежним.',
  ].join('\n');

  const html = renderEditorialEmailHtml({
    greeting,
    lead: 'Мы получили запрос на сброс пароля для вашего аккаунта на платформе «Математика». Перейдите по кнопке ниже, чтобы задать новый пароль.',
    ctaLabel: 'Задать новый пароль',
    ctaUrl: resetUrl,
    footerNote: 'Ссылка действует 1 час. Если вы не запрашивали сброс пароля, просто проигнорируйте это письмо.',
  });

  return { subject, text, html };
}

export function buildNotificationEmail({
  fullName = '',
  title,
  body = '',
  ctaLabel = 'Открыть в кабинете',
  ctaUrl = '',
}: {
  fullName?: string;
  title: string;
  body?: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): EmailMessage {
  const safeName = sanitizeHeaderValue(fullName);
  const greeting = safeName ? `Здравствуйте, ${safeName}.` : 'Здравствуйте.';
  const cleanTitle = sanitizeHeaderValue(title) || 'Уведомление';
  const cleanBody = String(body || '').replace(/\r\n?/g, '\n').trim();
  const cleanCtaLabel = sanitizeHeaderValue(ctaLabel) || 'Открыть в кабинете';
  const cleanCtaUrl = String(ctaUrl || '').trim();
  const subject = `${cleanTitle} — Математика`;

  const textLines = [greeting, '', cleanTitle];
  if (cleanBody) textLines.push(cleanBody);
  if (cleanCtaUrl) {
    textLines.push('', `${cleanCtaLabel}: ${cleanCtaUrl}`);
  }
  textLines.push('', 'Отключить уведомления на почту можно в разделе «Профиль».');
  const text = textLines.join('\n');

  const bodyParagraphs = cleanBody ? cleanBody.split(/\n+/) : [];
  const html = renderEditorialEmailHtml({
    greeting,
    heading: cleanTitle,
    bodyParagraphs,
    ctaLabel: cleanCtaUrl ? cleanCtaLabel : '',
    ctaUrl: cleanCtaUrl,
    footerNote:
      'Вы получили это письмо, потому что в профиле включены уведомления на почту. Отключить их можно в разделе «Профиль».',
  });

  return { subject, text, html };
}

interface SmtpSendInput {
  host: string;
  port: number;
  user: string;
  pass: string;
  envelopeFrom: string;
  to: string | null;
  rawMessage: string | null;
  timeoutMs?: number;
}

interface SmtpResponse {
  code: number;
  text: string;
}

function sendViaImplicitTlsSmtp({
  host,
  port,
  user,
  pass,
  envelopeFrom,
  to,
  rawMessage,
  timeoutMs = SMTP_TIMEOUT_MS,
}: SmtpSendInput): Promise<{ ok: true }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    let waiting: { resolve: (resp: SmtpResponse) => void; reject: (err: Error) => void } | null = null;

    const sock = tls.connect({
      host,
      port,
      servername: host,
      minVersion: 'TLSv1.2',
    });

    const timer = setTimeout(() => {
      finish(new Error('SMTP connection timeout'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    function finish(err: unknown, value?: { ok: true }): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // ignore socket close error
      }
      if (err) reject(err);
      else resolve(value ?? { ok: true });
    }

    function drainResponse(): void {
      if (!waiting) return;
      const lines = buffer.split(/\r?\n/);
      // Check if we have a complete final SMTP line (`XYZ ...` followed by CRLF)
      let completeIdx = -1;
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          completeIdx = i;
          break;
        }
      }
      if (completeIdx === -1) return;
      const responseLines = lines.slice(0, completeIdx + 1);
      buffer = lines.slice(completeIdx + 1).join('\r\n');
      const lastLine = responseLines[responseLines.length - 1];
      const code = Number(lastLine.slice(0, 3));
      const { resolve: res } = waiting;
      waiting = null;
      res({ code, text: responseLines.join('\n') });
    }

    function readResponse(): Promise<SmtpResponse> {
      return new Promise((res, rej) => {
        waiting = { resolve: res, reject: rej };
        drainResponse();
      });
    }

    async function command(line: string | null, expectedCodes: number[]): Promise<SmtpResponse> {
      if (line !== null) {
        sock.write(`${line}\r\n`);
      }
      const resp = await readResponse();
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(`SMTP ${resp.code}: ${resp.text.slice(0, 200)}`);
      }
      return resp;
    }

    sock.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      drainResponse();
    });

    sock.once('error', (err) => finish(err));
    sock.once('close', () => {
      if (!settled) finish(new Error('SMTP connection closed unexpectedly'));
    });

    sock.once('secureConnect', () => {
      void (async () => {
        try {
          const ehloDomain = envelopeFrom.split('@')[1] || DEFAULT_MESSAGE_DOMAIN;
          await command(null, [220]);
          await command(`EHLO ${ehloDomain}`, [250]);
          const authToken = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
          await command(`AUTH PLAIN ${authToken}`, [235]);
          if (rawMessage && to) {
            await command(`MAIL FROM:<${envelopeFrom}>`, [250]);
            await command(`RCPT TO:<${to}>`, [250, 251]);
            await command('DATA', [354]);
            sock.write(`${rawMessage}\r\n.\r\n`);
            const dataResp = await readResponse();
            if (dataResp.code !== 250) {
              throw new Error(`SMTP DATA ${dataResp.code}: ${dataResp.text.slice(0, 200)}`);
            }
          }
          try {
            await command('QUIT', [221]);
          } catch {
            // QUIT failure after accepted DATA does not invalidate delivery
          }
          finish(null, { ok: true });
        } catch (err) {
          finish(err);
        }
      })();
    });
  });
}

export function createMailer({
  host = process.env.SMTP_HOST || DEFAULT_SMTP_HOST,
  port = Number(process.env.SMTP_PORT || DEFAULT_SMTP_PORT),
  user = process.env.SMTP_USER || DEFAULT_SMTP_USER,
  pass = process.env.SMTP_PASS || process.env.MAIL_PASSWORD || '',
  from = process.env.SMTP_FROM || '',
  logger = null,
  sendRaw = null,
}: CreateMailerOptions = {}): Mailer {
  const cleanHost = String(host || DEFAULT_SMTP_HOST).trim();
  const cleanPort = Number.isFinite(port) && port > 0 ? port : DEFAULT_SMTP_PORT;
  const cleanUser = String(user || DEFAULT_SMTP_USER).trim();
  const cleanPass = String(pass || '').trim();
  const fromHeader = formatFromHeader(from, cleanUser);
  const envelopeFrom = extractAddress(from || cleanUser);
  const enabled = Boolean(sendRaw || (cleanHost && cleanUser && cleanPass));

  async function sendMail({ to, subject, text, html }: SendMailInput): Promise<{ ok: true }> {
    if (!enabled) {
      throw new Error('SMTP mailer is not configured');
    }
    const cleanTo = extractAddress(to);
    if (!cleanTo || !cleanTo.includes('@')) {
      throw new Error('Invalid recipient email');
    }
    const messageDomain = envelopeFrom.split('@')[1] || DEFAULT_MESSAGE_DOMAIN;
    const rawMessage = buildMimeMessage({
      from: fromHeader,
      to: cleanTo,
      subject,
      text,
      html,
      messageDomain,
    });

    if (typeof sendRaw === 'function') {
      await sendRaw({ from: envelopeFrom, fromHeader, to: cleanTo, subject, text, html, rawMessage });
    } else {
      await sendViaImplicitTlsSmtp({
        host: cleanHost,
        port: cleanPort,
        user: cleanUser,
        pass: cleanPass,
        envelopeFrom,
        to: cleanTo,
        rawMessage,
      });
    }

    logger?.info?.('email_sent', { to: cleanTo, from: envelopeFrom });
    return { ok: true };
  }

  async function verifyConnection(): Promise<{ ok: boolean; configured: boolean }> {
    if (!enabled) return { ok: false, configured: false };
    if (typeof sendRaw === 'function') return { ok: true, configured: true };
    await sendViaImplicitTlsSmtp({
      host: cleanHost,
      port: cleanPort,
      user: cleanUser,
      pass: cleanPass,
      envelopeFrom,
      to: null,
      rawMessage: null,
    });
    return { ok: true, configured: true };
  }

  return {
    enabled,
    from: envelopeFrom,
    sendMail,
    verifyConnection,
    buildVerificationEmail,
    buildPasswordResetEmail,
    buildNotificationEmail,
  };
}
