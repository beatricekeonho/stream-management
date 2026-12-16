import { NextResponse } from 'next/server';
import { decryptCookie, encryptCookie } from '@/lib/crypto';
import { createProvider } from '@/lib/providers';
import { DisneyCookieService } from '@/lib/providers/disney';
import { NetflixCookieService } from '@/lib/providers/netflix';
import { getMockAccountsDB } from '@/lib/mock-db';
import { isSupabaseConfigured, createAdminClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/auth';
import { audit, findAccount } from '@/lib/repository';
import { parseLooseSessionJson, parseSessionInput, normalizeSessionPayload } from '@/lib/session-input';
import { z } from 'zod';

export const maxDuration = 60;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const mockAccountsDB = getMockAccountsDB();
    const body = z.object({action:z.enum(['KICK_DEVICE','KICK_UNTRUSTED','KICK_ALL','TRUST_ALL','TOGGLE_TRUST','UPDATE_PIN','UPDATE_NAME','UPDATE_AVATAR','TOGGLE_AUTOKICK','REQUEST_OTP','VERIFY_OTP','SYNC','UPDATE_SESSION','UPDATE_QUOTA','UPDATE_NOTES','ADD_PROFILE','UPDATE_STATUS','MFA_VERIFY']),deviceId:z.string().max(200).optional(),profileId:z.string().max(200).optional(),newPin:z.string().regex(/^\d{4}$/).optional(),profileName:z.string().trim().min(1).max(50).optional(),avatarId:z.string().max(200).optional(),avatarUrl:z.string().max(500).optional(),avatarKey:z.string().max(200).optional(),isKids:z.boolean().optional(),status:z.enum(['Aktif','Perlu tindakan','Expired']).optional(),passcode:z.string().regex(/^\d{4,6}$/).optional(),actionGrant:z.string().max(5000).optional(),session:z.string().min(3).max(100000).optional(),maxUsers:z.number().int().min(1).max(50).optional(),accountType:z.string().max(60).optional(),notes:z.string().max(5000).optional()}).parse(await req.json());
    const user=isSupabaseConfigured()?await currentUser():null;
    if(isSupabaseConfigured()&&!user)return NextResponse.json({error:'Unauthorized'},{status:401});
    const account = user ? await findAccount(user.id,id) : mockAccountsDB.find((a) => a.id === id);

    if (!account) return NextResponse.json({ error: 'Akun tidak ditemukan' }, { status: 404 });

    let queuedMessage = '';
    const rawCookies = decryptCookie(account.encryptedCookies);
    if (body.action === 'UPDATE_SESSION' && !body.session) return NextResponse.json({ error: 'Sesi baru wajib diisi' }, { status: 400 });
    // Sesi lama yang rusak (mis. cookies tidak valid) tidak boleh memblokir UPDATE_SESSION:
    // provider sementara ini hanya dipakai kalau tidak ada sesi baru yang tersimpan.
    const service = (() => {
      try { return createProvider(account.service, rawCookies); }
      catch (error) {
        if (body.action !== 'UPDATE_SESSION') throw error;
        return createProvider(account.service, account.service === 'Netflix' ? 'NetflixId=placeholder' : '{"token":"placeholder"}');
      }
    })();

    if (body.action === 'REQUEST_OTP' || body.action === 'VERIFY_OTP') {
      if (!(service instanceof DisneyCookieService)) return NextResponse.json({ error: 'OTP hanya didukung untuk Disney+' }, { status: 400 });
      if (body.action === 'REQUEST_OTP') {
        const email = await service.requestKickOtp();
        const session = parseSessionInput(rawCookies);
        if (session.gmailAppPassword) {
          const actionGrant = await service.autoVerifyOtp(session.gmailAppPassword);
          if (actionGrant) return NextResponse.json({ actionGrant, email });
        }
        return NextResponse.json({ otpSent: true, email });
      }
      return NextResponse.json({ actionGrant: await service.verifyKickOtp(body.passcode!) });
    }

    const ensureGrant = async (): Promise<string | undefined> => {
      if (!(service instanceof DisneyCookieService)) return undefined;
      const { gmailAppPassword } = parseSessionInput(rawCookies);
      if (!gmailAppPassword) throw new Error('OTP diperlukan: isi gmailAppPassword pada sesi akun');
      await service.requestKickOtp();
      const grant = await service.autoVerifyOtp(gmailAppPassword);
      if (!grant) throw new Error('Kode OTP Disney+ tidak ditemukan di Gmail');
      return grant;
    };

    if (body.action === 'KICK_DEVICE') {
      const accepted = await service.kickDevice(body.deviceId!, body.actionGrant ?? (await ensureGrant()));
      if (!accepted) return NextResponse.json({ error: 'Provider menolak logout perangkat (grant kedaluwarsa?)' }, { status: 400 });
      account.devices = account.devices.filter((d) => d.id !== body.deviceId);
      if(user)await createAdminClient().from('devices').delete().eq('account_id',id).eq('id',body.deviceId!);
    }

    if (body.action === 'KICK_UNTRUSTED' || body.action === 'KICK_ALL') {
      const targets = body.action === 'KICK_ALL'
        ? account.devices.filter((d) => !d.isCurrentDashboard)
        : account.devices.filter((d) => !d.isTrusted && !d.isCurrentDashboard);
      const kicked: string[] = [];
      const failed: string[] = [];
      if (targets.length) {
        const grant = await ensureGrant();
        for (const dev of targets) {
          try {
            if (await service.kickDevice(dev.id, grant)) kicked.push(dev.id);
            else failed.push(dev.name);
          } catch {
            failed.push(dev.name);
          }
        }
      }
      // Hanya perangkat yang benar-benar dikeluarkan provider yang dihapus dari panel,
      // supaya sync berikutnya tidak memunculkannya lagi seolah berhasil.
      account.devices = account.devices.filter((d) => !kicked.includes(d.id));
      if (user && kicked.length) await createAdminClient().from('devices').delete().eq('account_id', id).in('id', kicked);
      if (failed.length) queuedMessage = `${failed.length} perangkat gagal dikeluarkan (ditolak sesi Netflix). Coba lagi setelah MFA/sesi valid.`;
    }

    if (body.action === 'KICK_ALL') {
      const removable = account.devices.filter((d) => !d.isCurrentDashboard);
      if (removable.length) {
        const grant = await ensureGrant();
        for (const dev of removable) {
          await service.kickDevice(dev.id, grant);
        }
      }
      account.devices = account.devices.filter((d) => d.isCurrentDashboard);
      if(user)await createAdminClient().from('devices').delete().eq('account_id',id).eq('is_current_dashboard',false);
    }

    if (body.action === 'SYNC' || body.action === 'UPDATE_SESSION') {
      let sessionPayload = body.session;
      if (body.action === 'UPDATE_SESSION' && body.session) {
        // Merge dengan sesi lama supaya menempel sebagian field (mis. credentials) tidak menghapus cookies/token.
        const trimmedSession = body.session.trim();
        const incoming = parseLooseSessionJson(body.session) ?? (/^[\[{]/.test(trimmedSession) ? null : { cookies: trimmedSession });
        if (incoming) {
          const existingRaw = rawCookies.trim();
          let existing: Record<string, unknown> | null = null;
          if (existingRaw.startsWith('{')) existing = parseLooseSessionJson(existingRaw);
          else if (existingRaw) existing = { cookies: existingRaw };
          if (existing) {
            const merged = { ...existing, ...incoming };
            delete merged.pendingMfa;
            sessionPayload = JSON.stringify(merged);
          } else {
            sessionPayload = normalizeSessionPayload(body.session);
          }
        }
      }
      const encryptedSession = body.action === 'UPDATE_SESSION' ? encryptCookie(sessionPayload!) : null;
      if (encryptedSession) {
        account.encryptedCookies = encryptedSession;
        const parsedSession = parseSessionInput(sessionPayload!);
        console.log('[UPDATE_SESSION]', JSON.stringify({ outlook: { email: Boolean(parsedSession.outlook.email), appPassword: Boolean(parsedSession.outlook.appPassword), accessToken: Boolean(parsedSession.outlook.accessToken), clientId: Boolean(parsedSession.outlook.clientId), refreshToken: Boolean(parsedSession.outlook.refreshToken) }, hasToken: Boolean(parsedSession.token), hasRefresh: Boolean(parsedSession.refreshToken), hasCredentials: Boolean(parsedSession.credentials) }));
        if (user) { const saved = await createAdminClient().from('accounts').update({ encrypted_cookies: encryptedSession, updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user.id); if (saved.error) throw saved.error; }
      }
      const activeService = encryptedSession ? createProvider(account.service, sessionPayload!) : service;
      const synced = await activeService.validateAndSync();
      if (synced.email) account.email = synced.email;
      account.plan = synced.plan || account.plan;
      if (typeof synced.daysLeft === 'number') account.daysLeft = synced.daysLeft;
      if (synced.billingDate) account.billingDate = synced.billingDate;
      if (synced.paymentMethod) account.paymentMethod = synced.paymentMethod;
      const previousDeviceIds = account.devices.map((device) => device.id);
      const knownDevices = new Map(account.devices.map((device) => [device.id, device]));
      account.devices = synced.devices.map((device) => ({ ...device, isTrusted: knownDevices.get(device.id)?.isTrusted ?? false, isCurrentDashboard: knownDevices.get(device.id)?.isCurrentDashboard }));
      const knownProfiles = new Map(account.profiles.map((profile) => [profile.id, profile]));
      const previousProfileIds = account.profiles.map((profile) => profile.id);
      account.profiles = synced.profiles.map((profile) => ({ ...profile, pin: knownProfiles.get(profile.id)?.pin || profile.pin }));
      account.lastSync = new Date().toLocaleString('id-ID');
      if (user) {
        const db = createAdminClient();
        const accountUpdate = await db.from('accounts').update({ ...(encryptedSession ? { encrypted_cookies: encryptedSession } : {}), email: account.email, plan: account.plan, days_left: account.daysLeft, billing_date: account.billingDate, payment_method: account.paymentMethod || null, last_sync: new Date().toISOString(), status: 'Aktif', updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user.id);
        if (accountUpdate.error) throw accountUpdate.error;
        const deviceRows = account.devices.map((device) => ({ account_id: id, id: device.id, name: device.name, type: device.type, last_active: device.lastActive, profile_name: device.profileName || null, profile_id: device.profileId || null, last_watched: device.lastWatched || null, location: device.location || null, session_started_at: device.sessionStartedAt || null, is_trusted: Boolean(device.isTrusted), is_current_dashboard: Boolean(device.isCurrentDashboard) }));
        if (deviceRows.length) { const upsert = await db.from('devices').upsert(deviceRows, { onConflict: 'account_id,id' }); if (upsert.error) throw upsert.error; }
        const removedDeviceIds = previousDeviceIds.filter((deviceId) => !account.devices.some((device) => device.id === deviceId));
        if (removedDeviceIds.length) { const removed = await db.from('devices').delete().eq('account_id', id).in('id', removedDeviceIds); if (removed.error) throw removed.error; }
        const profileRows = account.profiles.map((profile) => ({ account_id: id, id: profile.id, name: profile.name, avatar: profile.avatar || '', encrypted_pin: profile.pin || null, is_locked: Boolean(profile.isLocked), is_owner: Boolean(profile.isOwner), last_watched: profile.lastWatched || null, last_active: profile.lastActive || null }));
        if (profileRows.length) { const upsert = await db.from('profiles').upsert(profileRows, { onConflict: 'account_id,id' }); if (upsert.error) throw upsert.error; }
        // Profil yang sudah tidak ada di Netflix dihapus, kecuali yang masih disewa aktif.
        const removedProfileIds = previousProfileIds.filter((profileId) => !account.profiles.some((profile) => profile.id === profileId));
        if (removedProfileIds.length) {
          const { data: rented } = await db.from('access_codes').select('profile_id').eq('account_id', id).eq('active', true).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
          const rentedIds = new Set((rented || []).map((row) => row.profile_id));
          const deletable = removedProfileIds.filter((profileId) => !rentedIds.has(profileId));
          if (deletable.length) { const removed = await db.from('profiles').delete().eq('account_id', id).in('id', deletable); if (removed.error) throw removed.error; }
        }
      }
    }

    if (body.action === 'UPDATE_QUOTA') {
      account.maxUsers = body.maxUsers!;
      if (body.accountType) account.accountType = body.accountType;
      if (user) await createAdminClient().from('accounts').update({ max_users: body.maxUsers, account_type: body.accountType || account.accountType || null, updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user.id);
    }

    if (body.action === 'UPDATE_NOTES') {
      account.notes = body.notes || '';
      if (user) await createAdminClient().from('accounts').update({ notes: account.notes || null, updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user.id);
    }

    if (body.action === 'ADD_PROFILE') {
      const accepted = await service.addProfile(body.profileName!, body.avatarKey, body.isKids);
      if (!accepted) return NextResponse.json({ error: 'Provider menolak tambah profil' }, { status: 400 });
      const synced = await service.validateAndSync();
      const knownProfiles = new Map(account.profiles.map((profile) => [profile.id, profile]));
      account.profiles = synced.profiles.map((profile) => ({ ...profile, pin: knownProfiles.get(profile.id)?.pin || profile.pin }));
      if (user) {
        const profileRows = account.profiles.map((profile) => ({ account_id: id, id: profile.id, name: profile.name, avatar: profile.avatar || '', encrypted_pin: profile.pin || null, is_locked: Boolean(profile.isLocked), is_owner: Boolean(profile.isOwner), last_watched: profile.lastWatched || null, last_active: profile.lastActive || null }));
        if (profileRows.length) { const upsert = await createAdminClient().from('profiles').upsert(profileRows, { onConflict: 'account_id,id' }); if (upsert.error) throw upsert.error; }
      }
    }

    let mfaResult: { verified: boolean; message: string } | null = null;
    if (body.action === 'MFA_VERIFY') {
      if (!(service instanceof NetflixCookieService) || service instanceof DisneyCookieService) return NextResponse.json({ error: 'MFA hanya didukung untuk Netflix' }, { status: 400 });
      // Jangan return di sini: cookies/pendingMfa hasil verifikasi harus ikut tersimpan di bawah.
      mfaResult = await service.verifyMfa();
    }

    if (body.action === 'UPDATE_STATUS') {
      account.status = body.status!;
      if (user) await createAdminClient().from('accounts').update({ status: body.status, updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user.id);
    }

    if (body.action === 'TOGGLE_AUTOKICK') {
      account.autoKick = !account.autoKick;
      if(user)await createAdminClient().from('accounts').update({auto_kick:account.autoKick,updated_at:new Date().toISOString()}).eq('id',id).eq('owner_id',user.id);
    }

    if (body.action === 'TOGGLE_TRUST') {
      const dev = account.devices.find((d) => d.id === body.deviceId);
      if (dev) dev.isTrusted = !dev.isTrusted;
      if(user&&dev)await createAdminClient().from('devices').update({is_trusted:dev.isTrusted}).eq('account_id',id).eq('id',body.deviceId!);
    }

    if (body.action === 'TRUST_ALL') {
      account.devices.forEach((device) => { device.isTrusted = true; });
      if(user)await createAdminClient().from('devices').update({is_trusted:true}).eq('account_id',id);
    }

    if (body.action === 'UPDATE_PIN') {
      if (account.service === 'Netflix' && user) {
        const queued = await createAdminClient().from('worker_jobs').insert({ account_id: id, action: 'SET_PIN', payload: { profileId: body.profileId, pin: body.newPin } });
        if (queued.error) throw queued.error;
        queuedMessage = 'PIN dititipkan ke worker di VPS. Diproses tiap ±15 menit selama sesi akun valid (tidak tertahan MFA/login ulang).';
      } else {
        const accepted = await service.updateProfilePin(body.profileId!, body.newPin!);
        if (!accepted) return NextResponse.json({ error: 'Provider menolak perubahan PIN' }, { status: 400 });
        const prof = account.profiles.find((p) => p.id === body.profileId);
        if (prof) prof.pin = body.newPin!;
        if(user)await createAdminClient().from('profiles').update({encrypted_pin:body.newPin}).eq('account_id',id).eq('id',body.profileId!);
      }
    }

    if (body.action === 'UPDATE_NAME') {
      const accepted = await service.updateProfileName(body.profileId!, body.profileName!);
      if (!accepted) return NextResponse.json({ error: 'Provider menolak perubahan nama profil' }, { status: 400 });
      const prof = account.profiles.find((p) => p.id === body.profileId);
      if (prof) prof.name = body.profileName!;
      if(user)await createAdminClient().from('profiles').update({name:body.profileName}).eq('account_id',id).eq('id',body.profileId!);
    }

    if (body.action === 'UPDATE_AVATAR') {
      const accepted = await service.updateProfileAvatar(body.profileId!, body.avatarId!);
      if (!accepted) return NextResponse.json({ error: 'Provider menolak perubahan avatar' }, { status: 400 });
      const prof = account.profiles.find((p) => p.id === body.profileId);
      if (prof) prof.avatar = body.avatarId!;
      if(user)await createAdminClient().from('profiles').update({avatar:body.avatarUrl||body.avatarId}).eq('account_id',id).eq('id',body.profileId!);
    }

    const updatedSession = service.getUpdatedSessionPayload();
    if (updatedSession) {
      const encrypted = encryptCookie(updatedSession);
      account.encryptedCookies = encrypted;
      if (user) { const saved = await createAdminClient().from('accounts').update({ encrypted_cookies: encrypted }).eq('id', id).eq('owner_id', user.id); if (saved.error) throw saved.error; }
    }

    if(user){await audit(user.id,id,body.action,'Aksi akun berhasil dijalankan');const fresh=await findAccount(user.id,id);return NextResponse.json(mfaResult?{...fresh,...mfaResult}:queuedMessage?{...fresh,message:queuedMessage}:fresh);}
    return NextResponse.json(mfaResult?{...account,...mfaResult}:queuedMessage?{...account,message:queuedMessage}:account);
  } catch (err: unknown) {
    console.error('[POST /api/accounts/:id/action]', err);
    const message = err instanceof Error ? err.message : 'Aksi gagal dijalankan';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
