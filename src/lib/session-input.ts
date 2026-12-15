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

/** Menerima objek outlook atau string pipa (urutan bebas): email|password|refresh_token|client_id|api_key */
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
    if (rest.length >= 3) {
      // Format 5 bagian: email|password|refresh_token|client_id|api_key (urutan bagian dipertahankan).
      result.appPassword = rest[0].replace(/\s+/g, '');
      result.refreshToken = rest[1];
      // Bagian ke-5 kadang berisi email lain, bukan API key.
      result.apiKey = rest[2].includes('@') ? '' : rest[2].trim();
    } else if (rest.length === 2) {
      const [longest, shortest] = [...rest].sort((a, b) => b.length - a.length);
      result.refreshToken = longest;
      result.appPassword = shortest.replace(/\s+/g, '');
    } else if (rest.length === 1) {
      if (result.clientId) result.refreshToken = rest[0];
      else result.appPassword = rest[0].replace(/\s+/g, '');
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

const findJsonStart = (text: string) => {
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '{' || text[index] === '[') return index;
  }
  return -1;
};

/**
 * Menormalkan input ala JSON/JavaScript lalu menutup bagian yang terpotong:
 * string yang belum selesai, koma/kolon menggantung, dan kurung yang belum ditutup.
 */
const repairJson = (text: string): string | null => {
  // Keyboard/Notes kadang mengubah kutip biasa menjadi kutip keriting.
  text = text.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  const stack: string[] = [];
  let out = '';
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (quote) {
      if (char === '\r') continue;
      if (char === '\n') { out += '\\n'; escaped = false; continue; }
      if (char === '\t') { out += '\\t'; escaped = false; continue; }
      if (escaped) {
        if (char === '"') out += '\\"';
        else if (char === '\\') out += '\\\\';
        else if (char === '/') out += '/';
        else if (char === 'n' || char === 'r' || char === 't' || char === 'b' || char === 'f' || char === 'u') out += '\\' + char;
        else if (char !== '\n') out += char;
        escaped = false;
        continue;
      }
      if (char === '\\') { escaped = true; continue; }
      if (char === quote) { out += '"'; quote = null; continue; }
      if (char === '"') { out += '\\"'; continue; }
      out += char;
      continue;
    }

    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index++;
      index++;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') { quote = char; out += '"'; continue; }
    if (char === '{' || char === '[') { stack.push(char); out += char; continue; }
    if (char === '}' || char === ']') {
      if (!stack.length) break;
      stack.pop();
      out = out.replace(/,\s*$/, '');
      out += char;
      if (!stack.length) return out;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      let end = index;
      while (end < text.length && /[\w$]/.test(text[end])) end++;
      const word = text.slice(index, end);
      index = end - 1;
      let ahead = end;
      while (ahead < text.length && /\s/.test(text[ahead])) ahead++;
      if (text[ahead] === ':') out += JSON.stringify(word);
      else if (word === 'true' || word === 'false' || word === 'null') out += word;
      else if (word === 'undefined' || word === 'NaN' || word === 'Infinity') out += 'null';
      else out += JSON.stringify(word);
      continue;
    }
    out += char;
  }

  if (quote) {
    if (escaped) out += '\\\\';
    out += '"';
  }
  out = out.replace(/[\s,]+$/, '');
  if (!out || out.endsWith(':')) return null;
  while (stack.length) {
    out = out.replace(/,\s*$/, '');
    out += stack.pop() === '{' ? '}' : ']';
  }
  return out;
};

/** Parse JSON yang mungkin terpotong, memakai beberapa titik potong terakhir sebagai cadangan. */
const parseLooseJson = (text: string): unknown | null => {
  const start = findJsonStart(text);
  if (start < 0) return null;
  let candidate = text.slice(start).trim();
  for (let attempt = 0; attempt < 60 && candidate; attempt++) {
    const repaired = repairJson(candidate);
    if (repaired) {
      try {
        const parsed = JSON.parse(repaired) as unknown;
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
    const cut = Math.max(candidate.lastIndexOf(','), candidate.lastIndexOf(':'), candidate.lastIndexOf('{'), candidate.lastIndexOf('['));
    if (cut <= 0) return null;
    candidate = candidate.slice(0, cut);
  }
  return null;
};

/** Ubah array cookie (hasil export browser) menjadi header "nama=nilai; nama=nilai". */
const cookieHeaderFromArray = (items: unknown[]): string => {
  const pairs: string[] = [];
  const metadata = /^(domain|path|expires?|expiry|maxAge|httpOnly|secure|sameSite|hostOnly|session|size|priority|sameParty|sourceScheme|sourcePort|partitionKey)$/i;
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.includes('=')) pairs.push(item.trim());
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.name === 'string' && (typeof record.value === 'string' || typeof record.value === 'number')) {
      pairs.push(`${record.name}=${record.value}`);
      continue;
    }
    for (const [name, value] of Object.entries(record)) {
      if (metadata.test(name)) continue;
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      pairs.push(`${name}=${value}`);
    }
  }
  return pairs.join('; ');
};

/**
 * Menerima header cookies mentah, array JSON cookies, atau objek
 * { "cookies"/"cookie": "...", "token"/"access_token": "...", "refresh_token": "...", "gmailAppPassword": "...", "gmailEmail": "..." }.
 */
export const parseLooseSessionJson = (text: string): Record<string, unknown> | null => {
  const parsed = parseLooseJson(text);
  if (!parsed || typeof parsed !== 'object') return null;
  if (Array.isArray(parsed)) {
    const cookies = cookieHeaderFromArray(parsed);
    return cookies ? { cookies } : null;
  }
  return parsed as Record<string, unknown>;
};

/** Simpan sesi selalu sebagai JSON supaya worker (yang membaca JSON) tetap bisa membukanya. */
export const normalizeSessionPayload = (raw: string): string => {
  const trimmed = raw.trim();
  const parsed = parseLooseJson(trimmed);
  if (Array.isArray(parsed)) {
    const cookies = cookieHeaderFromArray(parsed);
    if (cookies) return JSON.stringify({ cookies });
  } else if (parsed && typeof parsed === 'object') {
    return JSON.stringify(parsed);
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) throw new Error('JSON sesi tidak valid (mungkin terpotong). Salin ulang seluruh nilai dari browser.');
  return JSON.stringify({ cookies: trimmed });
};

export function parseSessionInput(raw: string): SessionInput {
  const trimmed = raw.trim();
  const jsonStart = findJsonStart(trimmed);
  if (jsonStart >= 0) {
    const parsed = parseLooseSessionJson(trimmed);
    if (parsed) {
      const source = parsed.cookies ?? parsed.cookie;
      const cookies = typeof source === 'string' ? source : Array.isArray(source) ? cookieHeaderFromArray(source) : '';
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
