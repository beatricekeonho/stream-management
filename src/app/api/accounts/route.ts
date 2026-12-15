import { NextResponse } from 'next/server';
import { encryptCookie } from '@/lib/crypto';
import { createProvider } from '@/lib/providers';
import { StreamAccount } from '@/types/stream';
import { getMockAccountsDB } from '@/lib/mock-db';
import { isSupabaseConfigured } from '@/lib/supabase/server';
import { currentUser } from '@/lib/auth';
import { insertAccount, listAccounts } from '@/lib/repository';
import { normalizeSessionPayload } from '@/lib/session-input';
import { z } from 'zod';

const mockAccountsDB: StreamAccount[] = getMockAccountsDB([
  {
    id: 'acc-1',
    name: 'NETFLIX 8 DESEMBER',
    email: 'AdlaiMulock946947@outlook.com',
    service: 'Netflix',
    status: 'Aktif',
    plan: 'Premium',
    daysLeft: 19,
    billingDate: '29 Des 2026',
    encryptedCookies: encryptCookie('NetflixId=mock_session_token_123; SecureNetflixId=mock_secure_456'),
    autoKick: false,
    paymentMethod: 'Visa •••• 8842',
    lastSync: '2 menit lalu',
    devices: [
      { id: 'd1', name: 'Android Phone Chrome - Browser Seluler', type: 'HP', lastActive: '10/12/26, 20.43.22 WIB', isTrusted: true, isCurrentDashboard: true },
      { id: 'd2', name: 'Oppo - Ponsel Android', type: 'HP', lastActive: '10/12/26, 20.46.29 WIB', profileName: 'Kheirnatan', lastWatched: 'Terikat Janji · Episode 3', isTrusted: true },
      { id: 'd3', name: 'Netflix - Perangkat Android', type: 'TV', lastActive: '10/12/26, 11.12.09 WIB', profileName: 'Kheirnatan', lastWatched: 'The Lord of the Rings: The Return of the King', isTrusted: true },
    ],
    profiles: [
      { id: 'p1', name: 'Adlai Mulok', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Adlai', pin: '1234', isLocked: true, isOwner: true, lastWatched: 'Carry-On', lastActive: 'Nonton 9 Des' },
      { id: 'p2', name: 'Mahesa B', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Mahesa', pin: '5512', isLocked: true, lastWatched: 'The Shadow Strays', lastActive: 'Nonton 8 jam lalu' },
      { id: 'p3', name: 'Kheirnatan', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Kheir', pin: '8890', isLocked: true, lastWatched: 'Gladiator II', lastActive: 'Nonton 26 mnt lalu' },
      { id: 'p4', name: 'Albert poy', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Albert', pin: '4411', isLocked: true, lastActive: 'Belum ada aktivitas' },
    ],
    logs: [
      { id: 'l1', action: 'Sinkronisasi sesi', detail: 'Profil dan perangkat berhasil diperbarui', time: 'Hari ini, 09.42' },
      { id: 'l2', action: 'Perangkat ditandai', detail: 'Oppo ditandai sebagai perangkat aman', time: 'Kemarin, 20.46' },
    ],
  },
]);

export async function GET() {
  if (isSupabaseConfigured()) {
    const user = await currentUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    return NextResponse.json(await listAccounts(user.id));
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_MOCK_DATA !== 'true') return NextResponse.json({ error: 'Database belum dikonfigurasi' }, { status: 503 });
  return NextResponse.json(mockAccountsDB);
}

export async function POST(req: Request) {
  try {
    const input = z.object({ name:z.string().trim().max(100).optional(), service:z.enum(['Netflix','Disney+']), cookies:z.string().min(3).max(100000), note:z.string().max(5000).optional() }).parse(await req.json());
    const { name, service, cookies, note } = input;

    const provider = createProvider(service, cookies);
    let syncedData = null;
    let syncError: string | null = null;
    try {
      syncedData = await provider.validateAndSync();
    } catch (error) {
      syncError = error instanceof Error ? error.message : 'Gagal memvalidasi sesi';
    }

    const newAccount: StreamAccount = {
      id: `acc-${Date.now()}`,
      name: name || `${service.toUpperCase()} BARU`,
      email: name?.includes('@') ? name : syncedData?.email ?? '',
      service,
      status: syncedData ? 'Aktif' : 'Perlu tindakan',
      plan: syncedData?.plan || '-',
      daysLeft: syncedData?.daysLeft ?? 0,
      billingDate: syncedData?.billingDate || '-',
      maxUsers: service === 'Disney+' ? 10 : 1,
      accountType: service === 'Disney+' ? '10 user' : '1 user 1 profile',
      encryptedCookies: encryptCookie(normalizeSessionPayload(cookies)),
      autoKick: false,
      lastSync: 'baru saja',
      paymentMethod: syncedData?.paymentMethod,
      notes: note || undefined,
      devices: (syncedData?.devices ?? []).map((device) => ({ ...device, isTrusted: true })),
      profiles: syncedData?.profiles ?? [],
    };

    if (isSupabaseConfigured()) {
      const user=await currentUser();
      if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
      const { id: _id, ...accountInput } = newAccount;
      const saved = await insertAccount(user.id,accountInput);
      return NextResponse.json(syncError ? { ...saved, syncError } : saved, { status: 201 });
    }
    if(process.env.NODE_ENV==='production'&&process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Database belum dikonfigurasi'},{status:503});
    mockAccountsDB.push(newAccount);return NextResponse.json(syncError ? { ...newAccount, syncError } : newAccount,{status:201});
  } catch (err: unknown) {
    console.error('[POST /api/accounts]', err);
    const message = err instanceof Error ? err.message : typeof err === 'object' && err && 'message' in err ? String(err.message) : 'Gagal memvalidasi cookies';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
