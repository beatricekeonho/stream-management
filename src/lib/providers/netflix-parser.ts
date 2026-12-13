import { StreamDevice, StreamProfile } from '@/types/stream';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => (value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {});
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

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

/** Netflix menanam objek JS, bukan JSON ketat (mis. `\'`); buang escape yang tidak valid untuk JSON. */
const sanitizeEscapes = (raw: string): string => {
  const BACKSLASH = String.fromCharCode(92);
  const allowed = '"' + BACKSLASH + '/bfnrtu';
  let output = '';
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === BACKSLASH) {
      const next = raw[index + 1];
      if (next && allowed.includes(next)) output += char;
    } else {
      output += char;
    }
  }
  return output;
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
  const graphql = object(object(models.graphql).data);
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
