import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Email HTML menyisakan warna hex (#232323) dan URL (…/116036) yang mirip kode OTP.
const sanitizeOtpContent = (content: string): string => content
  .replace(/https?:\/\/\S+/gi, ' ')
  .replace(/#[0-9a-f]{3,8}\b/gi, ' ');

export const extractOtp = (content: string, digits = 6): string | null => {
  content = sanitizeOtpContent(content);
  const length = Math.max(4, Math.min(8, digits));
  const patterns = [
    new RegExp(`(?:one[- ]time passcode|passcode|one[- ]time code|sign[- ]in code|kode sandi|sandi sekali pakai|kode masuk|kode verifikasi|verification code|kode)[\\s\\S]{0,200}?(\\d{${length}})(?!\\d)`, 'i'),
  ];
  if (length === 4) patterns.push(/\b(?!19\d\d\b|20\d\d\b)(\d{4})\b(?![\s-]?\d)/);
  else patterns.push(new RegExp(`\\b(\\d{${length}})\\b`));
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (match) return match[1];
  }
  return null;
};

export interface ImapOtpOptions {
  host: string;
  port?: number;
  user: string;
  pass?: string;
  accessToken?: string;
  after: number;
  digits?: number;
  senderHint?: string;
  timeoutMs?: number;
  pollMs?: number;
  folders?: string[];
  acceptSubject?: (subject: string) => boolean;
}

/**
 * Membaca OTP terbaru dari inbox IMAP. Mendukung basic auth (app password)
 * maupun OAuth2/XOAUTH2 (access token). Mengembalikan null bila tidak ketemu.
 */
export async function fetchOtpFromImap(options: ImapOtpOptions): Promise<string | null> {
  const { host, port = 993, user, pass, accessToken, after, digits = 6, senderHint, timeoutMs = 30000, pollMs = 4000, folders = ['INBOX'], acceptSubject } = options;
  if (!pass && !accessToken) throw new Error('Kredensial email belum diisi (app password atau access token)');
  const client = new ImapFlow({
    host,
    port,
    secure: true,
    auth: pass ? { user, pass } : { user, accessToken: accessToken! },
    logger: false,
  });
  await client.connect();
  const logged = new Set<string>();
  try {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const folder of folders) {
        let lock;
        try {
          lock = await client.getMailboxLock(folder);
        } catch {
          continue;
        }
        try {
          const uids = (await client.search({ all: true }, { uid: true })) || [];
          for (const uid of uids.reverse().slice(0, 12)) {
            for await (const message of client.fetch([uid], { envelope: true, internalDate: true, source: true }, { uid: true })) {
              if (!message.source) continue;
              const fromAddress = (message.envelope?.from?.[0]?.address || '').toLowerCase();
              const subject = message.envelope?.subject || '';
              if (acceptSubject && !acceptSubject(subject)) continue;
              const senderMatches = senderHint ? fromAddress.includes(senderHint) : /passcode|kode sandi|one-time|verification|sign-in/i.test(subject);
              if (!senderMatches && !/passcode|kode sandi|one-time|verification|sign-in|kode masuk/i.test(subject)) continue;
              const received = message.internalDate instanceof Date ? message.internalDate.getTime() : 0;
              const parsed = await simpleParser(message.source);
              const html = typeof parsed.html === 'string' ? parsed.html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ') : '';
              const content = [parsed.subject, parsed.text || html].filter(Boolean).join('\n');
              const code = extractOtp(content, digits);
              const logKey = `${folder}:${uid}`;
              if (!logged.has(logKey)) {
                logged.add(logKey);
                console.log('[Mail OTP]', host, folder, '|', parsed.subject, '| umur:', received ? Math.round((Date.now() - received) / 1000) + 's' : '?', '| kode:', code ? 'ditemukan' : 'tidak ada');
              }
              if (code && (received === 0 || received >= after - 15000)) return code;
            }
          }
        } finally {
          lock.release();
        }
      }
      await sleep(pollMs);
    } while (Date.now() < deadline);
    return null;
  } finally {
    await client.logout().catch(() => {});
  }
}
