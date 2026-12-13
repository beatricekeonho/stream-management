import { fetchOtpFromImap } from './imap-otp';

export { extractOtp } from './imap-otp';

/** Membaca OTP Disney terbaru dari inbox Gmail lewat IMAP (inbox dan spam). */
export async function fetchDisneyOtp(options: { email: string; appPassword: string; after: number; timeoutMs?: number; pollMs?: number }): Promise<string | null> {
  return fetchOtpFromImap({
    host: 'imap.gmail.com',
    user: options.email,
    pass: options.appPassword,
    after: options.after,
    digits: 6,
    senderHint: 'disney',
    timeoutMs: options.timeoutMs,
    pollMs: options.pollMs,
    folders: ['INBOX', '[Gmail]/Spam'],
  });
}
