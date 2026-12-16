import { StreamDevice, StreamProfile } from '@/types/stream';
import { normalizeCookieHeader } from '../crypto';
import { parseSessionInput, OutlookSessionInput, PendingMfa } from '../session-input';
import { extractOtp } from '../imap-otp';
import { fetchOutlookInbox } from '../outlook-reader';
import { extractReactContext, findScreenStates, parseNetflixAccount, parseNetflixMembership, readEscapedString } from './netflix-parser';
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
const ADD_PROFILE_PERSISTED_QUERY = { id: 'cca89a76-1986-49a9-9c8f-afaa2c098ead', version: 102 };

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
  protected rawSession: string;
  protected updatedSessionPayload: string | null = null;
  protected pendingMfa: PendingMfa | null;

  constructor(rawCookies: string) {
    const session = parseSessionInput(rawCookies);
    this.rawSession = rawCookies;
    this.cookieHeader = session.cookies ? normalizeCookieHeader(session.cookies) : '';
    this.token = session.token;
    this.refreshToken = session.refreshToken;
    this.gmailAppPassword = session.gmailAppPassword;
    this.gmailEmail = session.gmailEmail;
    this.outlook = session.outlook;
    this.pendingMfa = session.pendingMfa;
  }

  getUpdatedSessionPayload(): string | null {
    return this.updatedSessionPayload;
  }

  protected getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36',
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
    this.mergeSetCookies(response);
    if (response.status === 401 || response.status === 403) throw new Error('Sesi Netflix ditolak. Tempel ulang cookies dari browser.');
    if (!response.ok) throw new Error(`Netflix error (HTTP ${response.status})`);
    const html = await response.text();
    if (response.url.includes('/mfa')) throw new Error('MFA Netflix diperlukan. Klik "Selesaikan MFA" di panel atau verifikasi di browser lalu tempel cookies baru.');
    if (!extractReactContext(html)) throw new Error('Data akun Netflix tidak ditemukan. Cookies mungkin tidak valid atau sudah kedaluwarsa.');
    return html;
  }

  private mergeSetCookies(response: Response): void {
    const lines = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    if (!lines.length) return;
    const jar = new Map(this.cookieHeader.split(';').map((c) => c.trim()).filter(Boolean).map((c) => { const index = c.indexOf('='); return [c.slice(0, index), c.slice(index + 1)]; }));
    for (const line of lines) {
      const pair = line.split(';')[0];
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!name) continue;
      if (value === '') jar.delete(name); else jar.set(name, value);
    }
    this.cookieHeader = [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  private async mfaScreen(variables: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await fetch(`${WEB_BASE}/graphql`, {
      method: 'POST',
      headers: { ...this.getHeaders(), 'Content-Type': 'application/json', Origin: WEB_BASE, Referer: `${WEB_BASE}/mfa`, 'x-netflix.context.operation-name': 'CLCSScreenUpdate' },
      body: JSON.stringify({ operationName: 'CLCSScreenUpdate', variables, extensions: { persistedQuery: { id: 'f3662c17-588f-42e0-b6eb-f5b06b224492', version: 102 } } }),
      cache: 'no-store',
    });
    this.mergeSetCookies(response);
    if (!response.ok) throw new Error(`Netflix MFA error (HTTP ${response.status})`);
    return (await response.json()) as Record<string, unknown>;
  }

  private async completeMfa(html: string): Promise<void> {
    const { apiKey } = this.outlook;
    if (!apiKey) throw new Error('MFA Netflix diperlukan. Isi outlookApiKey pada sesi akun, atau verifikasi manual di browser lalu tempel cookies baru.');
    const serverState = readEscapedString(html, '"serverState":"');
    const serverScreenUpdate = readEscapedString(html, 'requestScreenUpdate_serverScreenUpdate":"');
    if (!serverState || !serverScreenUpdate) throw new Error('Halaman MFA Netflix tidak dikenali');
    const sendAt = Date.now();
    const sent = await this.mfaScreen({ format: 'HTML', imageFormat: 'PNG', locale: 'id-DE', serverState, serverScreenUpdate, inputFields: [] });
    const sentStates = findScreenStates(sent);
    this.pendingMfa = { serverState: sentStates?.serverState ?? serverState, serverScreenUpdate: sentStates?.serverScreenUpdate ?? serverScreenUpdate, sentAt: sendAt };
    this.persistUpdatedSession();
    const code = await this.waitForOutlookCode(sendAt - 5000, 30000);
    if (!code) throw new Error('Kode MFA belum masuk ke Outlook. Tunggu emailnya lalu klik Selesaikan MFA lagi.');
    await this.mfaScreen({ format: 'HTML', imageFormat: 'PNG', locale: 'id-DE', serverState: this.pendingMfa.serverState, serverScreenUpdate: this.pendingMfa.serverScreenUpdate, inputFields: [{ name: 'challengeOtp', value: { stringValue: code } }] });
    this.pendingMfa = null;
    this.persistUpdatedSession();
  }

  /** Melanjutkan MFA yang kodenya sudah terkirim: pakai OTP yang masuk, verifikasi, lalu simpan cookies. */
  async completePendingMfa(): Promise<{ verified: boolean; message: string }> {
    if (!this.pendingMfa) return { verified: false, message: 'Tidak ada MFA yang menunggu.' };
    if (Date.now() - this.pendingMfa.sentAt > 20 * 60000) {
      this.pendingMfa = null;
      this.persistUpdatedSession();
      return { verified: false, message: 'MFA kedaluwarsa. Klik Selesaikan MFA untuk memulai lagi.' };
    }
    try {
      const codes = await this.latestOutlookCodes(this.pendingMfa.sentAt - 15000);
      if (!codes.length) return { verified: false, message: 'Kode OTP belum masuk ke Outlook.' };
      for (const code of codes) {
        try {
          await this.mfaScreen({ format: 'HTML', imageFormat: 'PNG', locale: 'id-DE', serverState: this.pendingMfa.serverState, serverScreenUpdate: this.pendingMfa.serverScreenUpdate, inputFields: [{ name: 'challengeOtp', value: { stringValue: code } }] });
        } catch {
          continue;
        }
        const again = await this.getMfaPage();
        if (!again) {
          this.pendingMfa = null;
          this.persistUpdatedSession();
          return { verified: true, message: 'MFA berhasil diverifikasi.' };
        }
      }
      return { verified: false, message: 'Kode yang tersedia tidak diterima Netflix. Ulangi MFA saat email baru masuk.' };
    } catch (error) {
      return { verified: false, message: error instanceof Error ? error.message : 'MFA gagal' };
    }
  }

  private async latestOutlookCodes(after: number): Promise<string[]> {
    const { email, appPassword, refreshToken, clientId, apiKey } = this.outlook;
    if (!apiKey) return [];
    const inbox = await fetchOutlookInbox({ apiKey, credentials: [email, appPassword, refreshToken, clientId].join('|') });
    const codes: string[] = [];
    // Email bisa masuk beberapa detik sebelum sentAt tercatat, jadi beri toleransi 2 menit.
    const threshold = after - 2 * 60000;
    // API tidak menjamin urutan email: coba kode terbaru dulu.
    const messages = [...inbox.messages].sort((a, b) => (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0));
    for (const message of messages) {
      if (!(message.fromEmail || '').toLowerCase().includes('netflix')) continue;
      const received = message.date ? Date.parse(message.date) : 0;
      if (received && received < threshold) continue;
      const content = [message.subject, message.body || message.preview || ''].filter(Boolean).join('\n');
      const code = extractOtp(content, 6);
      if (code && !codes.includes(code)) codes.push(code);
      if (codes.length >= 4) break;
    }
    return codes;
  }

  private async latestOutlookCode(after: number): Promise<string | null> {
    return (await this.latestOutlookCodes(after))[0] ?? null;
  }

  private async waitForOutlookCode(after: number, timeoutMs: number): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    do {
      const code = await this.latestOutlookCode(after);
      if (code) return code;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    } while (Date.now() < deadline);
    return null;
  }

  private async getMfaPage(): Promise<string | null> {
    const response = await fetch(`${WEB_BASE}/mfa`, { headers: { ...this.getHeaders(), Accept: 'text/html' }, redirect: 'follow', cache: 'no-store' });
    this.mergeSetCookies(response);
    const html = await response.text();
    return response.url.includes('/mfa') ? html : null;
  }

  /** Menjalankan verifikasi MFA saja (tanpa sync penuh). */
  async verifyMfa(): Promise<{ verified: boolean; message: string }> {
    try {
      const html = await this.getMfaPage();
      if (!html) return { verified: true, message: 'Sesi tidak memerlukan MFA.' };
      if (this.pendingMfa && Date.now() - this.pendingMfa.sentAt < 20 * 60000) return this.completePendingMfa();
      await this.completeMfa(html);
      const again = await this.getMfaPage();
      if (again) return { verified: false, message: 'MFA belum lepas. Tunggu email OTP lalu klik Selesaikan MFA lagi.' };
      return { verified: true, message: 'MFA berhasil diverifikasi.' };
    } catch (error) {
      return { verified: false, message: error instanceof Error ? error.message : 'MFA gagal dijalankan' };
    }
  }

  private persistUpdatedSession(): void {
    try {
      const original = JSON.parse(this.rawSession) as Record<string, unknown>;
      const next: Record<string, unknown> = { ...original, cookies: this.cookieHeader };
      if (this.pendingMfa) next.pendingMfa = this.pendingMfa;
      else delete next.pendingMfa;
      this.updatedSessionPayload = JSON.stringify(next);
    } catch {
      this.updatedSessionPayload = this.cookieHeader;
    }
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
    const send = () => fetch(`${WEB_BASE}/graphql`, {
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
    let response = await send();
    this.mergeSetCookies(response);
    if (response.url.includes('/mfa')) throw new Error('MFA Netflix diperlukan. Klik "Selesaikan MFA" di panel atau verifikasi di browser lalu tempel cookies baru.');
    if (!response.ok) throw new Error(`Netflix error (HTTP ${response.status})`);
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('json')) throw new Error('Netflix mengembalikan respons tak terduga untuk aksi ini');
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

  /** Tambah profil baru (Netflix). */
  async addProfile(name: string, avatarKey = 'icon25', isKids = false): Promise<boolean> {
    if (!name.trim()) throw new Error('Nama profil tidak boleh kosong');
    const payload = await this.webGraphql('AddProfile', { name: name.trim(), avatarKey, isKids }, ADD_PROFILE_PERSISTED_QUERY);
    return !payload?.errors?.length;
  }

  async getHouseholdCode(): Promise<{ code: string; expiresIn: number; signInCode?: string; householdCode?: string }> {
    const { email, appPassword, accessToken, clientId, refreshToken, apiKey } = this.outlook;
    if (!apiKey && (!email || (!appPassword && !accessToken && !(clientId && refreshToken)))) {
      if (process.env.ALLOW_MOCK_DATA === 'true') return { code: String(Math.floor(1000 + Math.random() * 9000)), expiresIn: 120 };
      throw new Error('Kredensial Outlook belum diisi untuk membaca OTP Netflix');
    }
    let signInCode: string | null = null;
    let householdCode: string | null = null;
    if (apiKey) {
      const inbox = await fetchOutlookInbox({ apiKey, credentials: [email, appPassword, refreshToken, clientId].join('|') });
      // Urutkan terbaru dulu: API tidak menjamin urutan email.
      const messages = inbox.messages
        .map((message) => ({ subject: message.subject || '', content: [message.subject, message.body || message.preview || ''].filter(Boolean).join('\n'), date: message.date ? Date.parse(message.date) : NaN }))
        .sort((a, b) => (Number.isFinite(b.date) ? b.date : 0) - (Number.isFinite(a.date) ? a.date : 0));
      const findCode = (digits: number, options: { subject?: RegExp; content?: RegExp } = {}) => {
        for (const message of messages) {
          if (options.subject && !options.subject.test(message.subject)) continue;
          if (options.content && !options.content.test(message.content)) continue;
          const code = extractOtp(message.content, digits);
          if (code) return code;
        }
        return null;
      };
      // Kode masuk (4 digit) dari email sign-in.
      signInCode = findCode(4, { subject: /masuk|sign[- ]?in|login/i });
      // Kode verifikasi generik bisa dipakai untuk ganti email/password akun: jangan pernah dibagikan.
      // Hanya email yang benar-benar menyebut household yang boleh tampil sebagai kode rumah tangga.
      householdCode = findCode(6, { content: /household|rumah tangga/i });
    } else {
      const after = Date.now() - 10 * 60000;
      const [signIn, household] = await Promise.all([
        fetchNetflixOtp({ email, appPassword, accessToken, clientId, refreshToken, after, digits: 4, timeoutMs: 15000 }),
        fetchNetflixOtp({ email, appPassword, accessToken, clientId, refreshToken, after, digits: 6, timeoutMs: 15000 }),
      ]);
      signInCode = signIn;
      householdCode = household;
    }
    if (!signInCode && !householdCode) throw new Error('Kode Netflix (sign-in/household) tidak ditemukan di Outlook');
    return { code: signInCode || householdCode || '', expiresIn: 900, signInCode: signInCode || undefined, householdCode: householdCode || undefined };
  }
}
