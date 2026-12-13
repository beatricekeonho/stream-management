import { StreamDevice, StreamProfile } from '@/types/stream';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => (value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {});
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const BACKSLASH = String.fromCharCode(92);

/** Mengambil objek JSON dari `netflix.reactContext = {...};` yang tersemat di HTML Netflix. */
export function extractReactContext(html: string): JsonObject | null {
  const marker = 'netflix.reactContext = ';
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const from = html.indexOf('{', start + marker.length);
  if (from < 0) return null;
  const BACKSLASH = String.fromCharCode(92);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = from; index < html.length; index++) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === BACKSLASH) escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(sanitizeEscapes(html.slice(from, index + 1))) as JsonObject;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Netflix menanam objek JS, bukan JSON ketat (mis. `\'` atau `\x40`); rapikan escape agar valid untuk JSON. */
const sanitizeEscapes = (raw: string): string => {
  const allowed = '"' + BACKSLASH + '/bfnrtu';
  let output = '';
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char !== BACKSLASH) {
      output += char;
      continue;
    }
    const next = raw[index + 1];
    if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(raw.slice(index + 2, index + 4))) {
      output += String.fromCharCode(parseInt(raw.slice(index + 2, index + 4), 16));
      index += 3;
      continue;
    }
    const validUnicode = next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(index + 2, index + 6));
    if (next && (next === 'u' ? validUnicode : allowed.includes(next))) output += char;
  }
  return output;
};

/** Decode isi string literal JS (mis. `{\"a\":1}`) menjadi teks mentah. */
const decodeJsString = (raw: string): string => {
  const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', [BACKSLASH]: BACKSLASH, "'": "'", '"': '"' };
  let output = '';
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char !== BACKSLASH) {
      output += char;
      continue;
    }
    const next = raw[index + 1];
    if (next === 'u') {
      output += String.fromCharCode(parseInt(raw.slice(index + 2, index + 6), 16));
      index += 5;
    } else if (next === 'x') {
      output += String.fromCharCode(parseInt(raw.slice(index + 2, index + 4), 16));
      index += 3;
    } else {
      output += escapes[next] ?? next;
      index++;
    }
  }
  return output;
};

/** Model graphql kadang dikirim di beberapa script terpisah: netflix.reactContext.models.graphql = JSON.parse('...'). */
const extractGraphqlModel = (html: string): JsonObject | null => {
  const marker = "netflix.reactContext.models.graphql = JSON.parse('";
  const merged: JsonObject = {};
  let index = html.indexOf(marker);
  while (index >= 0) {
    let raw = '';
    let cursor = index + marker.length;
    for (; cursor < html.length; cursor++) {
      const char = html[cursor];
      if (char === BACKSLASH) {
        raw += char + (html[cursor + 1] ?? '');
        cursor++;
        continue;
      }
      if (char === "'") break;
      raw += char;
    }
    try {
      Object.assign(merged, object(JSON.parse(decodeJsString(raw)).data));
    } catch {
      // Script ini bukan JSON yang valid; lanjut ke berikutnya.
    }
    index = html.indexOf(marker, cursor + 1);
  }
  return Object.keys(merged).length ? { data: merged } : null;
};

export interface NetflixSyncedAccount {
  email: string;
  profiles: StreamProfile[];
  devices: StreamDevice[];
}

const deviceType = (hardware: string): StreamDevice['type'] => {
  const value = hardware.toLowerCase();
  if (value.includes('tv') || value.includes('console') || value.includes('stream')) return 'TV';
  if (value.includes('phone')) return 'HP';
  if (value.includes('tablet') || value.includes('pad')) return 'Tablet';
  return 'Web / PC';
};

const guidFromRef = (ref: string) => ref.match(/"guid":"([^"]+)"/)?.[1] ?? '';

const fieldValue = (node: unknown) => object(node).value;

export interface NetflixMembership {
  plan: string;
  billingDate: string;
  paymentMethod: string;
  daysLeft?: number;
}

const MONTHS: Record<string, number> = { januari: 0, februari: 1, maret: 2, april: 3, mei: 4, juni: 5, juli: 6, agustus: 7, september: 8, oktober: 9, november: 10, desember: 11 };

const parseLocalizedDate = (value: string): number => {
  const direct = Date.parse(value);
  if (Number.isFinite(direct)) return direct;
  const match = value.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (!match) return NaN;
  const month = MONTHS[match[2].toLowerCase()];
  if (month === undefined) return NaN;
  return new Date(Number(match[3]), month, Number(match[1])).getTime();
};

export const readEscapedString = (source: string, marker: string): string | null => readValue(source, marker);
export const findStringByKey = (node: unknown, name: string): string[] => findStrings(node, name);
/** Mencari pasangan serverState + serverScreenUpdate dalam satu objek. */
export const findScreenStates = (node: unknown): { serverState: string; serverScreenUpdate: string } | null => {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findScreenStates(item);
      if (found) return found;
    }
    return null;
  }
  if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (typeof record.serverState === 'string' && typeof record.serverScreenUpdate === 'string') return { serverState: record.serverState, serverScreenUpdate: record.serverScreenUpdate };
    for (const value of Object.values(record)) {
      const found = findScreenStates(value);
      if (found) return found;
    }
  }
  return null;
};

const readValue = (source: string, marker: string): string | null => {
  const start = source.indexOf(marker);
  if (start < 0) return null;
  let raw = '';
  for (let index = start + marker.length; index < source.length; index++) {
    const char = source[index];
    if (char === BACKSLASH) { raw += char + (source[index + 1] ?? ''); index++; continue; }
    if (char === '"') break;
    raw += char;
  }
  return decodeJsString(raw);
};

const findStrings = (node: unknown, name: string, out: string[] = []): string[] => {
  if (Array.isArray(node)) {
    node.forEach((value) => findStrings(value, name, out));
    return out;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === name && typeof value === 'string') out.push(value);
      findStrings(value, name, out);
    }
  }
  return out;
};

/** Memetakan HTML halaman /account/membership Netflix ke info langganan. */
export function parseNetflixMembership(html: string): NetflixMembership {
  const context = extractReactContext(html);
  if (!context) throw new Error('Data keanggotaan Netflix tidak ditemukan di halaman.');
  const fields = object(object(object(object(context.models).flow).data).fields);
  const planFields = object(object(fields.currentPlan).fields);
  const plan = text(object(planFields.localizedPlanName).value);
  const billingDate = text(fieldValue(fields.nextBillingDate));
  const paymentMethods = array(fieldValue(fields.paymentMethods)).map(object);
  const paymentMethod = text(object(object(paymentMethods[0]).value).displayText ? object(object(object(paymentMethods[0]).value).displayText).value : '');
  const nextMs = parseLocalizedDate(billingDate);
  return { plan, billingDate, paymentMethod, daysLeft: Number.isFinite(nextMs) ? Math.max(0, Math.ceil((nextMs - Date.now()) / 86400000)) : undefined };
}

/** Memetakan HTML halaman akun Netflix (reactContext) ke data panel. */
export function parseNetflixAccount(html: string): NetflixSyncedAccount {
  const context = extractReactContext(html);
  if (!context) throw new Error('Data akun Netflix tidak ditemukan di halaman. Sesi mungkin perlu verifikasi ulang di browser.');
  const models = object(context.models);
  const userInfo = object(object(models.userInfo).data);
  const profilesModel = object(object(models.profilesModel).data);
  const graphql = object(extractGraphqlModel(html)?.data ?? object(models.graphql).data);
  const profileEntries = array(object(profilesModel).profiles).map(object);

  const profiles: StreamProfile[] = profileEntries.map((profile) => ({
    id: text(profile.guid),
    name: text(profile.firstName) || 'Profil',
    avatar: text(object(profile.avatarImages)['100']) || text(object(profile.avatarImages)['80']),
    pin: '••••',
    isLocked: profile.isProfileLocked === true,
    isOwner: profile.isAccountOwner === true,
  })).filter((profile) => profile.id);

  const devices: StreamDevice[] = Object.entries(graphql)
    .filter(([key]) => key.startsWith('Device:'))
    .map(([, value]) => object(value))
    .map((device) => {
      const lastAccessed = object(device.lastAccessed);
      const profileId = guidFromRef(text(lastAccessed.profile));
      const profileName = text(profileEntries.find((profile) => text(profile.guid) === profileId)?.firstName);
      return {
        id: text(device.esn),
        name: text(device.localizedName) || 'Perangkat Netflix',
        type: deviceType(text(object(object(device.deviceType).properties).hardwareMajorCategory)),
        lastActive: text(lastAccessed.formattedLastUpdatedTime) || '-',
        profileName: profileName || undefined,
        profileId: profileId || undefined,
        isTrusted: false,
        isCurrentDashboard: device.isCurrentDevice === true,
      };
    })
    .filter((device) => device.id);

  return { email: text(userInfo.emailAddress), profiles, devices };
}
