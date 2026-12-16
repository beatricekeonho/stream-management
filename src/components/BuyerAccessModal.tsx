'use client';
import { useEffect, useState } from 'react';
import { Copy, X } from 'lucide-react';
import { StreamAccount, ServiceType, StreamProfile } from '@/types/stream';
import { buildBuyerMessage, defaultTypeText, durationDays } from '@/lib/buyer-message';
import { parseBuyerText } from '@/lib/buyer-input';

interface ActiveCode {
  accountId: string;
  profileId: string;
  expiresAt: string | null;
}

const services: ServiceType[] = ['Netflix', 'Disney+'];

export default function BuyerAccessModal({ accounts, fixedAccountId, fixedProfileId, notify, onClose }: {
  accounts: StreamAccount[];
  fixedAccountId?: string;
  fixedProfileId?: string;
  notify: (message: string) => void;
  onClose: () => void;
}) {
  const fixedAccount = accounts.find((account) => account.id === fixedAccountId);
  const fixedProfile = fixedAccount?.profiles.find((profile) => profile.id === fixedProfileId);
  const [service, setService] = useState<ServiceType>(fixedAccount?.service ?? 'Netflix');
  const [codes, setCodes] = useState<ActiveCode[]>([]);
  const [form, setForm] = useState({
    seller: '@KWanita',
    buyer: '',
    plan: '1u',
    duration: '1w',
    location: '',
    device: '',
    pin: fixedProfile && /^\d{4}$/.test(fixedProfile.pin) ? fixedProfile.pin : '',
    maxDevices: '',
    type: defaultTypeText(fixedAccount?.service ?? 'Netflix', '1u', fixedAccount?.profiles.length ?? 0),
    purchaseDate: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16),
  });
  const [message, setMessage] = useState('');
  const [quickInput, setQuickInput] = useState('');
  const [picked, setPicked] = useState<{ account: string; profile: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/access')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (!cancelled && data?.codes) setCodes(data.codes); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const activeCodesFor = (accountId: string) => codes.filter((code) => code.accountId === accountId && (!code.expiresAt || new Date(code.expiresAt).getTime() > Date.now()));
  const slotsLeftFor = (account: StreamAccount) => Math.max(0, (account.maxUsers ?? 1) - activeCodesFor(account.id).length);
  const requestedUsers = (plan: string) => {
    const match = plan.match(/(\d+)\s*(?:u|user|users)\b/i);
    return match ? Number(match[1]) : 0;
  };
  const availableFor = (value: ServiceType, requiredUsers = 0) =>
    (() => {
      const candidates = accounts.filter((account) => account.service === value && slotsLeftFor(account) > 0);
      if (!requiredUsers) return candidates;
      const enough = candidates.filter((account) => (account.maxUsers ?? 1) >= requiredUsers);
      const exact = enough.filter((account) => (account.maxUsers ?? 1) === requiredUsers);
      return exact.length ? exact : enough.length ? enough : candidates;
    })().map((account) => {
        const active = activeCodesFor(account.id);
        const profile = [...account.profiles].sort((a, b) => active.filter((code) => code.profileId === a.id).length - active.filter((code) => code.profileId === b.id).length)[0];
        const profileIsFree = profile && !active.some((code) => code.profileId === profile.id);
        return profileIsFree ? { account, profile } : null;
      })
      .filter((entry): entry is { account: StreamAccount; profile: StreamProfile } => Boolean(entry));
  const available = availableFor(service);
  const slotsLeft = accounts.filter((account) => account.service === service).reduce((total, account) => total + slotsLeftFor(account), 0);
  const slotsOccupied = accounts.filter((account) => account.service === service).reduce((total, account) => total + activeCodesFor(account.id).length, 0);

  const chooseService = (value: ServiceType) => {
    setService(value);
    setForm((current) => ({ ...current, type: defaultTypeText(value, current.plan, 0) }));
  };

  const generate = async (override?: typeof form, serviceOverride?: ServiceType) => {
    const values = override ?? form;
    const activeService = serviceOverride ?? service;
    const base = new Date(values.purchaseDate);
    if (Number.isNaN(base.getTime())) return notify('Tanggal pembelian tidak valid');
    const candidates = availableFor(activeService, requestedUsers(values.plan));
    const target = fixedAccountId && fixedProfileId && fixedAccount
      ? { accountId: fixedAccountId, profileId: fixedProfileId, account: fixedAccount, profile: fixedProfile }
      : candidates[0]
        ? { accountId: candidates[0].account.id, profileId: candidates[0].profile.id, account: candidates[0].account, profile: candidates[0].profile }
        : null;
    if (!target) return notify('Tidak ada profil kosong untuk layanan ini');
    const expiresAt = new Date(base.getTime() + durationDays(values.duration) * 86400000).toISOString();
    const maxDevices = Number(values.maxDevices) || (target.account.accountType === 'semi private' ? 2 : 1);
    const response = await fetch('/api/access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: target.accountId, profileId: target.profileId, buyerUsername: values.buyer || undefined, plan: values.plan, duration: values.duration, location: values.location, device: values.device, pin: values.pin || undefined, maxDevices, startedAt: base.toISOString(), expiresAt }),
    });
    const created = await response.json().catch(() => null);
    if (!response.ok) return notify(created?.error || 'Gagal membuat kode akses');
    const dataPin = values.pin || (/^\d{4}$/.test(target.profile?.pin || '') ? target.profile!.pin : '');
    setPicked({ account: target.account.name, profile: target.profile?.name ?? 'Profil' });
    setMessage(buildBuyerMessage({
      service: target.account.service,
      email: target.account.email,
      profile: target.profile?.name ?? 'Profil',
      pin: dataPin || '-',
      plan: values.plan,
      typeText: values.type || defaultTypeText(target.account.service, values.plan, target.account.profiles.length),
      duration: values.duration,
      expiresAt,
      accessCode: created.code,
      accessUrl: `${window.location.origin}/akses`,
      sellerUsername: values.seller,
    }));
    notify('Kode akses dibuat.');
    fetch('/api/access').then((res) => (res.ok ? res.json() : null)).then((data) => { if (data?.codes) setCodes(data.codes); }).catch(() => {});
  };

  const applyQuick = async () => {
    const parsed = parseBuyerText(quickInput);
    const serviceMatch: ServiceType | undefined = parsed.plan ? (/disney/i.test(parsed.plan) ? 'Disney+' : /netflix/i.test(parsed.plan) ? 'Netflix' : undefined) : undefined;
    const activeService = fixedProfileId ? service : serviceMatch ?? service;
    if (serviceMatch && !fixedProfileId) chooseService(serviceMatch);
    const merged = {
      ...form,
      buyer: parsed.buyer ?? form.buyer,
      seller: parsed.seller ?? form.seller,
      plan: parsed.plan ?? form.plan,
      duration: parsed.duration ?? form.duration,
      location: parsed.location ?? form.location,
      device: parsed.device ?? form.device,
      purchaseDate: parsed.purchaseDate ?? form.purchaseDate,
      type: parsed.plan ? defaultTypeText(activeService, parsed.plan, 0) : form.type,
    };
    setForm(merged);
    if (/tanggal|purchase date/i.test(quickInput) && !parsed.purchaseDate) return notify('Format tanggal pembelian tidak dikenali. Gunakan mis. 12/12/26, 2026-12-12, atau 12 Des 2026.');
    await generate(merged, activeService);
  };

  const inputClass = 'rounded-xl bg-[#F3ECE8] px-4 py-3 text-sm outline-none';
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-[#1F191A]/45 p-4">
      <div className="my-6 w-full max-w-lg rounded-2xl bg-white p-6">
        <div className="flex justify-between"><h3 className="text-lg font-semibold">Akses buyer</h3><button onClick={onClose}><X className="h-4 w-4" /></button></div>
        {!fixedProfileId && (
          <div className="mt-4 flex gap-2">
            {services.map((value) => (
              <button key={value} onClick={() => chooseService(value)} className={`rounded-full border px-4 py-2 text-xs font-semibold ${service === value ? 'border-[#6B1D1D] bg-[#6B1D1D] text-white' : 'border-[#D6C9C2]'}`}>{value}</button>
            ))}
            <span className="ml-auto self-center text-[11px] text-[#7D6E70]"><b className="text-[#47624A]">{slotsLeft}</b> ready · {slotsOccupied} terisi</span>
          </div>
        )}
        <textarea rows={5} value={quickInput} onChange={(event) => setQuickInput(event.target.value)} placeholder={'Tempel data buyer, mis.:\n— username seller : @Laerichandesu\n— tanggal pembelian : 12/12/26\n— spesifik plan : 1u\n— durasi : 1w\n— lokasi : pekalongan\n— device : vivo y16'} className="mt-4 w-full resize-none rounded-xl bg-[#F3ECE8] p-4 font-mono text-xs leading-5 outline-none" />
        <button onClick={applyQuick} className="mt-2 w-full rounded-full bg-[#1F191A] py-2.5 text-xs font-semibold text-white">Isi otomatis &amp; generate</button>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <input value={form.seller} onChange={(event) => setForm({ ...form, seller: event.target.value })} placeholder="Username seller" className={`${inputClass} col-span-2`} />
          <input value={form.buyer} onChange={(event) => setForm({ ...form, buyer: event.target.value })} placeholder="Username buyer (penyewa)" className={`${inputClass} col-span-2`} />
          <input type="datetime-local" value={form.purchaseDate} onChange={(event) => setForm({ ...form, purchaseDate: event.target.value })} className={`${inputClass} col-span-2`} />
          <input value={form.plan} onChange={(event) => setForm({ ...form, plan: event.target.value })} placeholder="Plan (1u / disney)" className={inputClass} />
          <input value={form.duration} onChange={(event) => setForm({ ...form, duration: event.target.value })} placeholder="Durasi (1w / 7 hari)" className={inputClass} />
          <input value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })} placeholder="Type (mis. 10 users)" className={`${inputClass} col-span-2`} />
          <input value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} placeholder="Lokasi" className={inputClass} />
          <input value={form.device} onChange={(event) => setForm({ ...form, device: event.target.value })} placeholder="Device" className={inputClass} />
          <input maxLength={4} value={form.pin} onChange={(event) => setForm({ ...form, pin: event.target.value.replace(/\D/g, '') })} placeholder="PIN profil" className={inputClass} />
          <select value={form.maxDevices} onChange={(event) => setForm({ ...form, maxDevices: event.target.value })} className={inputClass}><option value="">Device: otomatis</option><option value="1">1 device</option><option value="2">2 device</option><option value="3">3 device</option></select>
        </div>
        <button onClick={() => generate()} className="mt-4 w-full rounded-full border border-[#6B1D1D] py-3 text-sm font-semibold text-[#6B1D1D]">Buat kode akses &amp; pesan</button>
        {message && (
          <>
            <p className="mt-4 text-xs text-[#7D6E70]">Akun: {picked?.account} · Profil: {picked?.profile}</p>
            <textarea readOnly rows={14} value={message} className="mt-2 w-full resize-none rounded-xl bg-[#F3ECE8] p-4 font-mono text-xs leading-6 outline-none" />
            <button onClick={() => { navigator.clipboard?.writeText(message); notify('Pesan buyer disalin.'); }} className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[#6B1D1D] py-3 text-sm font-semibold text-white"><Copy className="h-4 w-4" />Salin pesan buyer</button>
          </>
        )}
      </div>
    </div>
  );
}
