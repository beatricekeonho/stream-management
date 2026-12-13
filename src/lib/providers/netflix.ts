import { StreamDevice, StreamProfile } from '@/types/stream';
import { normalizeCookieHeader } from '../crypto';
import { parseSessionInput, OutlookSessionInput } from '../session-input';
import { extractReactContext, parseNetflixAccount, parseNetflixMembership } from './netflix-parser';
import { fetchNetflixOtp } from '../outlook-otp';

export interface ProviderSyncResult {
  valid: boolean;
  email: string;
  plan: string;
  profiles: StreamProfile[];
  devices: StreamDevice[];
  daysLeft?: number;
  billingDate?: string;
  paymentMethod?: string;
}

const WEB_BASE = process.env.NETFLIX_BASE_URL || 'https://www.netflix.com';
const SIGN_OUT_DEVICE_PERSISTED_QUERY = { id: '9deb6006-22b3-4362-9fb2-9ed88ba30869', version: 102 };
const UPDATE_PROFILE_INFO_PERSISTED_QUERY = { id: 'cfd14150-9a88-4075-8278-e9fb8ce4baa0', version: 102 };
const UPDATE_PROFILE_ACCESS_PIN_PERSISTED_QUERY = { id: 'd1528f2f-ed01-4dc1-b870-ee91bb2c3850', version: 102 };

const MOCK_SYNC: ProviderSyncResult = {
  valid: true,
  email: 'AdlaiMulock946947@outlook.com',
  plan: 'Premium',
  profiles: [
    { id: 'p1', name: 'Adlai Mulok', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Adlai', pin: '1234', isLocked: true, isOwner: true, lastWatched: 'Carry-On', lastActive: 'Nonton 9 Des' },
    { id: 'p2', name: 'Mahesa B', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Mahesa', pin: '2222', isLocked: true, lastWatched: 'The Shadow Strays', lastActive: 'Nonton 8 jam lalu' },
    { id: 'p3', name: 'Kheirnatan', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Kheir', pin: '3333', isLocked: true, lastWatched: 'Gladiator II', lastActive: 'Nonton 26 mnt lalu' },
  ],
  devices: [
    { id: 'd1', name: 'Android Phone Chrome - Browser Seluler', type: 'HP', lastActive: '10/12/26, 20.43.22 WIB', isTrusted: true, isCurrentDashboard: true },
    { id: 'd2', name: 'Oppo - Ponsel Android', type: 'HP', lastActive: '10/12/26, 20.46.29 WIB', profileName: 'Kheirnatan', lastWatched: 'Terikat Janji · Episode 3', isTrusted: true },
    { id: 'd3', name: 'Netflix - Perangkat Android', type: 'TV', lastActive: '10/12/26, 11.12.09 WIB', profileName: 'Kheirnatan', lastWatched: 'The Lord of the Rings', isTrusted: false },
  ],
};

export class NetflixCookieService {
  protected cookieHeader: string;
  protected token: string;
  protected refreshToken: string;
  protected gmailAppPassword: string;
  protected gmailEmail: string;
  protected outlook: OutlookSessionInput;

  constructor(rawCookies: string) {
    const session = parseSessionInput(rawCookies);
    this.cookieHeader = session.cookies ? normalizeCookieHeader(session.cookies) : '';
    this.token = session.token;
    this.refreshToken = session.refreshToken;
    this.gmailAppPassword = session.gmailAppPassword;
    this.gmailEmail = session.gmailEmail;
    this.outlook = session.outlook;
  }

  protected getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
    };
    if (this.cookieHeader) headers.Cookie = this.cookieHeader;
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async fetchPage(path: string): Promise<string> {
    const response = await fetch(`${WEB_BASE}${path}`, {
      headers: { ...this.getHeaders(), Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      cache: 'no-store',
    });
    if (response.status === 401 || response.status === 403) throw new Error('Sesi Netflix ditolak. Tempel ulang cookies dari browser.');
    if (!response.ok) throw new Error(`Netflix error (HTTP ${response.status})`);
    const html = await response.text();
    if (!extractReactContext(html)) {
      if (response.url.includes('/mfa') || html.includes('/mfa')) throw new Error('Netflix meminta verifikasi MFA. Verifikasi sekali di browser, lalu salin cookies terbaru.');
      throw new Error('Data akun Netflix tidak ditemukan. Cookies mungkin tidak valid atau sudah kedaluwarsa.');
    }
    return html;
  }

  async validateAndSync(): Promise<ProviderSyncResult> {
    if (!this.cookieHeader) {
      if (process.env.ALLOW_MOCK_DATA === 'true') return MOCK_SYNC;
      throw new Error('Cookies Netflix belum diisi');
    }
    const [accountHtml, membershipHtml] = await Promise.all([this.fetchPage('/manageaccountaccess'), this.fetchPage('/account/membership')]);
    const synced = parseNetflixAccount(accountHtml);
    const membership = parseNetflixMembership(membershipHtml);
    return { valid: true, email: synced.email, plan: membership.plan, daysLeft: membership.daysLeft, billingDate: membership.billingDate, paymentMethod: membership.paymentMethod, profiles: synced.profiles, devices: synced.devices };
  }

  private async webGraphql(operationName: string, variables: Record<string, unknown>, persistedQuery: { id: string; version: number }): Promise<{ errors?: unknown[] } | null> {
    const response = await fetch(`${WEB_BASE}/graphql`, {
      method: 'POST',
      headers: {
        ...this.getHeaders(),
        'Content-Type': 'application/json',
        'Origin': WEB_BASE,
        'Referer': `${WEB_BASE}/account/profiles`,
        'x-netflix.context.operation-name': operationName,
      },
      body: JSON.stringify({ operationName, variables, extensions: { persistedQuery } }),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Netflix error (HTTP ${response.status})`);
    return (await response.json().catch(() => null)) as { errors?: unknown[] } | null;
  }

  async kickDevice(deviceId: string, _actionGrant?: string): Promise<boolean> {
    const payload = await this.webGraphql('SignOutDevice', { esn: deviceId }, SIGN_OUT_DEVICE_PERSISTED_QUERY);
    return !payload?.errors?.length;
  }

  async updateProfilePin(profileId: string, newPin: string): Promise<boolean> {
    if (!/^\d{4}$/.test(newPin)) throw new Error('PIN harus 4 digit angka');
    const payload = await this.webGraphql('UpdateProfileAccessPin', { profileGuid: profileId, profilePin: newPin, requirePinToCreateProfiles: false }, UPDATE_PROFILE_ACCESS_PIN_PERSISTED_QUERY);
    return !payload?.errors?.length;
  }

  async updateProfileName(profileId: string, name: string): Promise<boolean> {
    if (!name.trim()) throw new Error('Nama profil tidak boleh kosong');
    const payload = await this.webGraphql('updateProfileInfo', { id: profileId, name: name.trim() }, UPDATE_PROFILE_INFO_PERSISTED_QUERY);
    return !payload?.errors?.length;
  }

  async updateProfileAvatar(profileId: string, avatarKey: string): Promise<boolean> {
    const payload = await this.webGraphql('updateProfileInfo', { id: profileId, avatarKey }, UPDATE_PROFILE_INFO_PERSISTED_QUERY);
    return !payload?.errors?.length;
  }

  async getHouseholdCode(): Promise<{ code: string; expiresIn: number; signInCode?: string; householdCode?: string }> {
    const { email, appPassword, accessToken, clientId, refreshToken } = this.outlook;
    if (!email || (!appPassword && !accessToken && !(clientId && refreshToken))) {
      if (process.env.ALLOW_MOCK_DATA === 'true') return { code: String(Math.floor(1000 + Math.random() * 9000)), expiresIn: 120 };
      throw new Error('Kredensial Outlook belum diisi untuk membaca OTP Netflix');
    }
    const after = Date.now() - 10 * 60000;
    const [signInCode, householdCode] = await Promise.all([
      fetchNetflixOtp({ email, appPassword, accessToken, clientId, refreshToken, after, digits: 4, timeoutMs: 15000 }),
      fetchNetflixOtp({ email, appPassword, accessToken, clientId, refreshToken, after, digits: 6, timeoutMs: 15000 }),
    ]);
    if (!signInCode && !householdCode) throw new Error('Kode Netflix (sign-in/household) tidak ditemukan di Outlook');
    return { code: householdCode || signInCode || '', expiresIn: 900, signInCode: signInCode || undefined, householdCode: householdCode || undefined };
  }
}
