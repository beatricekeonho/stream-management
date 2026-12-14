export interface OutlookSessionInput {
  email: string;
  appPassword: string;
  accessToken: string;
  clientId: string;
  refreshToken: string;
  apiKey: string;
}

export interface PendingMfa {
  serverState: string;
  serverScreenUpdate: string;
  sentAt: number;
}

export interface SessionInput {
  cookies: string;
  token: string;
  refreshToken: string;
  gmailAppPassword: string;
  gmailEmail: string;
  credentials: string;
  outlook: OutlookSessionInput;
  pendingMfa: PendingMfa | null;
}

const emptyOutlook = (): OutlookSessionInput => ({ email: '', appPassword: '', accessToken: '', clientId: '', refreshToken: '', apiKey: '' });

/** Menerima objek outlook atau string pipa (urutan bebas): email|password|refresh_token|client_id */
const parseOutlook = (value: unknown): OutlookSessionInput => {
  if (typeof value === 'string') {
    const parts = value.split('|').map((part) => part.trim()).filter(Boolean);
    const result = emptyOutlook();
    const rest: string[] = [];
    for (const part of parts) {
      if (!result.email && part.includes('@')) { result.email = part; continue; }
      if (!result.clientId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)) { result.clientId = part; continue; }
      rest.push(part);
    }
    rest.sort((a, b) => b.length - a.length);
    if (rest.length === 1) {
      if (result.clientId) result.refreshToken = rest[0];
      else result.appPassword = rest[0].replace(/\s+/g, '');
    } else if (rest.length >= 2) {
      result.refreshToken = rest[0];
      result.appPassword = rest[1].replace(/\s+/g, '');
    }
    return result;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const source = value as Record<string, unknown>;
    return {
      email: typeof source.email === 'string' ? source.email.trim() : '',
      appPassword: typeof source.appPassword === 'string' ? source.appPassword.replace(/\s+/g, '') : typeof source.password === 'string' ? source.password.replace(/\s+/g, '') : '',
      accessToken: typeof source.accessToken === 'string' ? source.accessToken.trim() : '',
      clientId: typeof source.clientId === 'string' ? source.clientId.trim() : '',
      refreshToken: typeof source.refreshToken === 'string' ? source.refreshToken : '',
      apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
    };
  }
  return emptyOutlook();
};

/**
 * Menerima header cookies mentah, array JSON cookies, atau objek
 * { "cookies"/"cookie": "...", "token"/"access_token": "...", "refresh_token": "...", "gmailAppPassword": "...", "gmailEmail": "..." }.
 */
export const parseLooseSessionJson = (text: string): Record<string, unknown> | null => {
  const attempts = [text, text + '}', text + '}}', text + '}}}', text + '"', text + '"}', text + '"}}', text + '"}}}'];
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {}
  }
  return null;
};

export function parseSessionInput(raw: string): SessionInput {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart >= 0) {
    const parsed = parseLooseSessionJson(jsonEnd > jsonStart ? trimmed.slice(jsonStart, jsonEnd + 1) : trimmed.slice(jsonStart)) ?? parseLooseSessionJson(trimmed.slice(jsonStart));
    if (parsed) {
      const source = parsed.cookies ?? parsed.cookie;
      const cookies = typeof source === 'string' ? source : Array.isArray(source) ? JSON.stringify(source) : '';
      const rawToken = typeof parsed.token === 'string' ? parsed.token : typeof parsed.access_token === 'string' ? parsed.access_token : '';
      const token = rawToken.replace(/^Bearer\s+/i, '').trim();
      const refreshToken = typeof parsed.refresh_token === 'string' ? parsed.refresh_token : '';
      const gmailAppPassword = typeof parsed.gmailAppPassword === 'string' ? parsed.gmailAppPassword.replace(/\s+/g, '') : '';
      const gmailEmail = typeof parsed.gmailEmail === 'string' ? parsed.gmailEmail.trim() : '';
      const credentialsSource = parsed.credentials;
      const credentials = typeof credentialsSource === 'string'
        ? credentialsSource.trim()
        : credentialsSource && typeof credentialsSource === 'object' && !Array.isArray(credentialsSource)
          ? [typeof (credentialsSource as Record<string, unknown>).email === 'string' ? ((credentialsSource as Record<string, unknown>).email as string).trim() : '', typeof (credentialsSource as Record<string, unknown>).password === 'string' ? ((credentialsSource as Record<string, unknown>).password as string).trim() : ''].filter(Boolean).join('|')
          : '';
      const outlook = parseOutlook(parsed.outlook);
      if (!outlook.apiKey && typeof parsed.outlookApiKey === 'string') outlook.apiKey = parsed.outlookApiKey.trim();
      const pendingSource = parsed.pendingMfa && typeof parsed.pendingMfa === 'object' && !Array.isArray(parsed.pendingMfa) ? parsed.pendingMfa as Record<string, unknown> : {};
      const pendingMfa: PendingMfa | null = typeof pendingSource.serverState === 'string' && typeof pendingSource.serverScreenUpdate === 'string' && typeof pendingSource.sentAt === 'number'
        ? { serverState: pendingSource.serverState, serverScreenUpdate: pendingSource.serverScreenUpdate, sentAt: pendingSource.sentAt }
        : null;
      const hasKnownField = ['cookies', 'cookie', 'token', 'access_token', 'refresh_token', 'gmailAppPassword', 'outlook', 'outlookApiKey', 'credentials'].some((field) => field in parsed);
      if (hasKnownField) return { cookies, token, refreshToken, gmailAppPassword, gmailEmail, credentials, outlook, pendingMfa };
      if (trimmed.startsWith('{')) throw new Error(`JSON sesi tidak punya field yang dikenal (ditemukan: ${Object.keys(parsed).slice(0, 8).join(', ') || 'kosong'}). Field yang didukung: cookies, token/access_token, refresh_token, gmailAppPassword, gmailEmail, credentials, outlook, outlookApiKey.`);
    } else if (trimmed.startsWith('{')) {
      throw new Error('JSON sesi tidak valid (mungkin terpotong). Salin ulang seluruh nilai dari browser.');
    }
  }
  return { cookies: trimmed, token: '', refreshToken: '', gmailAppPassword: '', gmailEmail: '', credentials: '', outlook: emptyOutlook(), pendingMfa: null };
}
