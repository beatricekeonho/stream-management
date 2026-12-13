import { fetchOtpFromImap } from './imap-otp';

export interface OutlookCredentials {
  email: string;
  appPassword?: string;
  accessToken?: string;
  clientId?: string;
  refreshToken?: string;
}

const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const OUTLOOK_IMAP_SCOPE = 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access';

/** Menukar refresh token Microsoft (OAuth2) dengan access token IMAP. */
export async function refreshOutlookAccessToken(clientId: string, refreshToken: string): Promise<string> {
  const response = await fetch(MICROSOFT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken, scope: OUTLOOK_IMAP_SCOPE }).toString(),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Refresh token Outlook ditolak. Perbarui kredensial Outlook.');
  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('Microsoft tidak mengembalikan access token Outlook');
  return json.access_token;
}

/**
 * Membaca OTP Netflix (4 digit) dari inbox Outlook.
 * Mendukung app password, access token OAuth2, atau refresh token + client id.
 */
export async function fetchNetflixOtp(options: OutlookCredentials & { after: number; timeoutMs?: number; digits?: number }): Promise<string | null> {
  let accessToken = options.accessToken;
  if (!accessToken && !options.appPassword && options.refreshToken && options.clientId) {
    accessToken = await refreshOutlookAccessToken(options.clientId, options.refreshToken);
  }
  return fetchOtpFromImap({
    host: 'outlook.office365.com',
    user: options.email,
    pass: options.appPassword,
    accessToken,
    after: options.after,
    digits: options.digits ?? 4,
    senderHint: 'netflix',
    timeoutMs: options.timeoutMs,
    acceptSubject: (subject) => !/verification|verifikasi/i.test(subject),
  });
}
