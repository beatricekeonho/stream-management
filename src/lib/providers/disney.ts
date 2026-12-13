import { NetflixCookieService, ProviderSyncResult } from './netflix';
import { parseDisneyAccepted, parseDisneyActionGrant, parseDisneyDevices, parseDisneyExchangedGrant, parseDisneyIdentityEmail, parseDisneyProfiles, parseDisneySubscription } from './disney-parser';
import { AUTHENTICATE_WITH_OTP_MUTATION, EXCHANGE_ACCESS_TOKEN_FOR_ACTION_GRANT_MUTATION, IDENTITY_INFO_QUERY, LIST_ACCOUNT_DEVICES_QUERY, LOGOUT_ACCOUNT_DEVICE_MUTATION, PROFILE_VIEW_DATA_QUERY, REQUEST_OTP_MUTATION, UPDATE_PROFILE_AVATAR_MUTATION, UPDATE_PROFILE_NAME_MUTATION, UPDATE_PROFILE_PIN_MUTATION } from './disney-queries';
import { fetchDisneyOtp } from '../gmail-otp';

const API_BASE = process.env.DISNEY_API_BASE_URL || 'https://disney.api.edge.bamgrid.com';

// Header publik yang dikirim web Disney+ ke API bamgrid (tanpa token/cookies).
const API_HEADERS: Record<string, string> = {
  'Accept': 'application/json; charset=utf-8',
  'Accept-Language': 'en-US',
  'Origin': 'https://www.disneyplus.com',
  'Referer': 'https://www.disneyplus.com/',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36',
  'x-application-version': '1.1.2',
  'x-bamsdk-client-id': 'disney-svod-3d9324fc',
  'x-bamsdk-platform': 'javascript/macosx/chrome',
  'x-bamsdk-version': '36.0.8',
  'x-dss-edge-accept': 'vnd.dss.edge+json; version=2',
};

const MOCK_SYNC: ProviderSyncResult = {
  valid: true,
  email: 'disney-owner@gmail.com',
  plan: 'Disney+ Premium',
  profiles: [
    { id: 'disney-main', name: 'Profil Utama', avatar: '', pin: '0000', isLocked: false, isOwner: true, lastActive: 'Baru disinkronkan' },
    { id: 'disney-buyer', name: 'Profil Buyer', avatar: '', pin: '0000', isLocked: true, lastActive: 'Belum ada aktivitas' },
  ],
  devices: [
    { id: 'disney-browser', name: 'Browser owner', type: 'Web / PC', lastActive: 'Baru saja', isTrusted: true, isCurrentDashboard: true },
  ],
};

/** Mencari nilai subscriptionId pertama di dalam payload account-details. */
const findSubscriptionId = (value: unknown): string => {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findSubscriptionId(item);
      if (found) return found;
    }
    return '';
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.subscriptionId === 'string') return record.subscriptionId;
    for (const nested of Object.values(record)) {
      const found = findSubscriptionId(nested);
      if (found) return found;
    }
  }
  return '';
};

const formatDate = (value: string) => (value ? new Date(value).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '-');

/** Adapter Disney+. API bamgrid memakai bearer token, bukan cookies; token disimpan dalam payload sesi terenkripsi. */
export class DisneyCookieService extends NetflixCookieService {
  private apiHeaders(contentType?: string): Record<string, string> {
    const headers: Record<string, string> = { ...API_HEADERS };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (contentType) headers['Content-Type'] = contentType;
    return headers;
  }

  private async ensureOk(response: Response): Promise<void> {
    if (response.status === 401 || response.status === 403) throw new Error('Sesi Disney+ ditolak. Salin ulang token dari browser.');
    if (!response.ok) throw new Error(`Disney API error (HTTP ${response.status})`);
  }

  private updatedSessionPayload: string | null = null;

  getUpdatedSessionPayload(): string | null {
    return this.updatedSessionPayload;
  }

  /** Refresh access token lewat endpoint OIDC Disney memakai refresh token dari sesi. */
  private async refreshAccessToken(): Promise<void> {
    if (!this.refreshToken) throw new Error('Refresh token tidak ada. Tempel ulang sesi Disney+ dari browser.');
    const base = process.env.DISNEY_IDENTITY_BASE_URL || 'https://login.disney.com';
    const response = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'DTCI-DISNEYPLUS.WEB', refresh_token: this.refreshToken }).toString(),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Refresh token Disney+ ditolak. Tempel ulang sesi dari browser.');
    const json = (await response.json()) as Record<string, unknown>;
    const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
    if (!accessToken) throw new Error('Refresh token Disney+ tidak mengembalikan access token');
    this.token = accessToken;
    if (typeof json.refresh_token === 'string') this.refreshToken = json.refresh_token;
    const next: Record<string, unknown> = { ...json };
    if (this.gmailAppPassword) next.gmailAppPassword = this.gmailAppPassword;
    if (this.cookieHeader) next.cookies = this.cookieHeader;
    this.updatedSessionPayload = JSON.stringify(next);
  }

  private async getScreen(path: string): Promise<unknown> {
    let response = await fetch(`${API_BASE}${path}`, { headers: this.apiHeaders(), cache: 'no-store' });
    if (response.status === 401 || response.status === 403) {
      await this.refreshAccessToken();
      response = await fetch(`${API_BASE}${path}`, { headers: this.apiHeaders(), cache: 'no-store' });
    }
    await this.ensureOk(response);
    return response.json();
  }

  private async graphql(operationName: string, query: string, variables: Record<string, unknown> = {}): Promise<unknown> {
    const send = () => fetch(`${API_BASE}/v1/public/graphql`, {
      method: 'POST',
      headers: this.apiHeaders('application/json'),
      body: JSON.stringify({ operationName, query, variables }),
      cache: 'no-store',
    });
    let response = await send();
    if (response.status === 401 || response.status === 403) {
      await this.refreshAccessToken();
      response = await send();
    }
    await this.ensureOk(response);
    return response.json();
  }

  private async accountEmail(): Promise<string> {
    const email = parseDisneyIdentityEmail(await this.graphql('identityInfoQuery', IDENTITY_INFO_QUERY));
    if (!email) throw new Error('Email akun Disney+ tidak ditemukan');
    return email;
  }

  private otpRequestedAt = 0;

  /** Kirim kode OTP ke email akun. Mengembalikan email yang disensor untuk ditampilkan di UI. */
  async requestKickOtp(): Promise<string> {
    const email = await this.accountEmail();
    const payload = await this.graphql('requestOtp', REQUEST_OTP_MUTATION, { input: { email, reason: 'Login' } });
    if (!parseDisneyAccepted(payload, 'requestOtp')) throw new Error('Disney menolak permintaan OTP. Coba lagi beberapa saat lagi.');
    this.otpRequestedAt = Date.now();
    return email.replace(/^(.).*(@.*)$/, '$1•••$2');
  }

  private async authenticateOtp(passcode: string): Promise<string> {
    const email = await this.accountEmail();
    const grant = parseDisneyActionGrant(await this.graphql('authenticateWithOtp', AUTHENTICATE_WITH_OTP_MUTATION, { input: { email, passcode } }));
    if (!grant) throw new Error('Kode OTP salah atau kedaluwarsa');
    return grant;
  }

  /** Tukar kode OTP dengan actionGrant (berlaku ±15 menit untuk banyak aksi kick). */
  async verifyKickOtp(passcode: string): Promise<string> {
    return this.authenticateOtp(passcode);
  }

  /** Ambil OTP otomatis dari inbox Gmail (IMAP) lalu tukar dengan actionGrant. Null bila gagal. */
  async autoVerifyOtp(gmailAppPassword: string): Promise<string | null> {
    try {
      const email = this.gmailEmail || await this.accountEmail();
      const code = await fetchDisneyOtp({ email, appPassword: gmailAppPassword, after: this.otpRequestedAt || Date.now() - 60000 });
      return code ? await this.authenticateOtp(code) : null;
    } catch (error) {
      console.error('[Disney OTP]', error);
      return null;
    }
  }

  /** Kode verifikasi Disney+ asli: baca OTP terbaru dari Gmail, minta baru hanya bila belum ada. */
  override async getHouseholdCode(): Promise<{ code: string; expiresIn: number }> {
    if (!this.gmailAppPassword) throw new Error('gmailAppPassword belum diisi pada sesi akun Disney+');
    const email = await this.accountEmail();
    const mailbox = this.gmailEmail || email;
    const recent = await fetchDisneyOtp({ email: mailbox, appPassword: this.gmailAppPassword, after: Date.now() - 10 * 60000, timeoutMs: 8000 });
    if (recent) return { code: recent, expiresIn: 900 };
    await this.graphql('requestOtp', REQUEST_OTP_MUTATION, { input: { email, reason: 'Login' } });
    const code = await fetchDisneyOtp({ email: mailbox, appPassword: this.gmailAppPassword, after: Date.now() - 5000, timeoutMs: 45000 });
    if (!code) throw new Error('Kode OTP Disney+ tidak ditemukan di Gmail');
    return { code, expiresIn: 900 };
  }

  override async kickDevice(deviceId: string, actionGrant?: string): Promise<boolean> {
    if (!actionGrant) throw new Error('OTP_REQUIRED');
    const payload = await this.graphql('logoutAccountDeviceWithActionGrant', LOGOUT_ACCOUNT_DEVICE_MUTATION, { input: { actionGrant, deviceId } });
    return parseDisneyAccepted(payload, 'logoutAccountDeviceWithActionGrant');
  }

  override async updateProfileName(profileId: string, name: string): Promise<boolean> {
    if (!name.trim()) throw new Error('Nama profil tidak boleh kosong');
    return parseDisneyAccepted(await this.graphql('updateProfileName', UPDATE_PROFILE_NAME_MUTATION, { input: { profileId, profileName: name.trim() } }), 'updateProfileName');
  }

  override async updateProfileAvatar(profileId: string, avatarId: string): Promise<boolean> {
    return parseDisneyAccepted(await this.graphql('updateProfileAvatar', UPDATE_PROFILE_AVATAR_MUTATION, { input: { avatarId, profileId, userSelected: true } }), 'updateProfileAvatar');
  }

  override async updateProfilePin(profileId: string, newPin: string): Promise<boolean> {
    if (!/^\d{4}$/.test(newPin)) throw new Error('PIN harus 4 digit angka');
    const exchange = await this.graphql('exchangeAccessTokenForActionGrant', EXCHANGE_ACCESS_TOKEN_FOR_ACTION_GRANT_MUTATION, { input: { accessToken: this.token } });
    const actionGrant = parseDisneyExchangedGrant(exchange);
    if (!actionGrant) throw new Error('Action grant untuk mengubah PIN tidak didapat');
    return parseDisneyAccepted(await this.graphql('updateProfilePinWithActionGrant', UPDATE_PROFILE_PIN_MUTATION, { input: { actionGrant, newPin, profileId } }), 'updateProfilePinWithActionGrant');
  }

  override async validateAndSync(): Promise<ProviderSyncResult> {
    if (!this.token) {
      if (process.env.ALLOW_MOCK_DATA === 'true') return MOCK_SYNC;
      throw new Error('Token akses Disney+ belum diisi. Gunakan format {"cookies":"...","token":"..."}.');
    }
    const email = this.accountEmail().catch(() => '');
    const subscription = (async () => {
      const details = await this.getScreen('/screens/v2/account/account-details');
      const subscriptionId = findSubscriptionId(details);
      if (!subscriptionId) throw new Error('subscriptionId Disney+ tidak ditemukan pada account-details');
      return parseDisneySubscription(await this.getScreen(`/screens/v1/account/subscription-details?subscriptionId=${encodeURIComponent(subscriptionId)}`));
    })();
    const profiles = this.graphql('profileViewData', PROFILE_VIEW_DATA_QUERY)
      .then(parseDisneyProfiles)
      .catch((error) => { console.error('[Disney profiles]', error); return []; });
    const devices = this.graphql('listAccountDevices', LIST_ACCOUNT_DEVICES_QUERY)
      .then(parseDisneyDevices)
      .catch((error) => { console.error('[Disney devices]', error); return []; });
    const [summary, syncedProfiles, syncedDevices, accountEmail] = await Promise.all([subscription, profiles, devices, email]);
    return {
      valid: true,
      email: accountEmail,
      plan: summary.plan,
      daysLeft: summary.daysLeft,
      billingDate: formatDate(summary.nextBillingDate),
      paymentMethod: summary.paymentMethod,
      profiles: syncedProfiles,
      devices: syncedDevices,
    };
  }
}
