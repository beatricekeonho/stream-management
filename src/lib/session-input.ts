export interface OutlookSessionInput {
  email: string;
  appPassword: string;
  accessToken: string;
  clientId: string;
  refreshToken: string;
}

export interface SessionInput {
  cookies: string;
  token: string;
  refreshToken: string;
  gmailAppPassword: string;
  gmailEmail: string;
  outlook: OutlookSessionInput;
}

const emptyOutlook = (): OutlookSessionInput => ({ email: '', appPassword: '', accessToken: '', clientId: '', refreshToken: '' });

/** Menerima objek outlook atau string pipa: email|password|refresh_token|client_id */
const parseOutlook = (value: unknown): OutlookSessionInput => {
  if (typeof value === 'string') {
    const [email, password, refreshToken, clientId] = value.split('|').map((part) => part.trim());
    return { email: email || '', appPassword: (password || '').replace(/\s+/g, ''), accessToken: '', clientId: clientId || '', refreshToken: refreshToken || '' };
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const source = value as Record<string, unknown>;
    return {
      email: typeof source.email === 'string' ? source.email.trim() : '',
      appPassword: typeof source.appPassword === 'string' ? source.appPassword.replace(/\s+/g, '') : typeof source.password === 'string' ? source.password.replace(/\s+/g, '') : '',
      accessToken: typeof source.accessToken === 'string' ? source.accessToken.trim() : '',
      clientId: typeof source.clientId === 'string' ? source.clientId.trim() : '',
      refreshToken: typeof source.refreshToken === 'string' ? source.refreshToken : '',
    };
  }
  return emptyOutlook();
};

/**
 * Menerima header cookies mentah, array JSON cookies, atau objek
 * { "cookies"/"cookie": "...", "token"/"access_token": "...", "refresh_token": "...", "gmailAppPassword": "...", "gmailEmail": "..." }.
 */
export function parseSessionInput(raw: string): SessionInput {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    let parsed: Record<string, unknown> | null = null;
    let parseFailed = false;
    try {
      const candidate = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) parsed = candidate;
    } catch {
      parseFailed = true;
    }
    if (parsed) {
      const source = parsed.cookies ?? parsed.cookie;
      const cookies = typeof source === 'string' ? source : Array.isArray(source) ? JSON.stringify(source) : '';
      const rawToken = typeof parsed.token === 'string' ? parsed.token : typeof parsed.access_token === 'string' ? parsed.access_token : '';
      const token = rawToken.replace(/^Bearer\s+/i, '').trim();
      const refreshToken = typeof parsed.refresh_token === 'string' ? parsed.refresh_token : '';
      const gmailAppPassword = typeof parsed.gmailAppPassword === 'string' ? parsed.gmailAppPassword.replace(/\s+/g, '') : '';
      const gmailEmail = typeof parsed.gmailEmail === 'string' ? parsed.gmailEmail.trim() : '';
      const outlook = parseOutlook(parsed.outlook);
      if (cookies || token || gmailAppPassword || outlook.appPassword || outlook.accessToken) return { cookies, token, refreshToken, gmailAppPassword, gmailEmail, outlook };
      if (trimmed.startsWith('{')) throw new Error(`JSON sesi tidak punya field yang dikenal (ditemukan: ${Object.keys(parsed).slice(0, 8).join(', ') || 'kosong'})`);
    } else if (parseFailed && trimmed.startsWith('{')) {
      throw new Error('JSON sesi tidak valid (mungkin terpotong). Salin ulang seluruh nilai dari browser.');
    }
  }
  return { cookies: trimmed, token: '', refreshToken: '', gmailAppPassword: '', gmailEmail: '', outlook: emptyOutlook() };
}
