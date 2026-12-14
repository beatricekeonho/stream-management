'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CalendarClock, RefreshCw } from 'lucide-react';
import { StreamAccount } from '@/types/stream';
import { RentalCode, formatRentalDate, rentalDaysLeft, rentalStatus } from '@/lib/rental';

type Filter = 'semua' | 'aktif' | 'segera' | 'lewat';

export default function RentalsPage() {
  const [accounts, setAccounts] = useState<StreamAccount[]>([]);
  const [rentals, setRentals] = useState<RentalCode[]>([]);
  const [filter, setFilter] = useState<Filter>('semua');
  const [extendDays, setExtendDays] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ plan: '', duration: '', location: '', device: '', maxDevices: '', buyer: '' });

  const load = async () => {
    const [accountRes, accessRes] = await Promise.all([fetch('/api/accounts'), fetch('/api/access')]);
    if (accountRes.ok) setAccounts(await accountRes.json());
    if (accessRes.ok) {
      const data = await accessRes.json();
      setRentals(data.codes || []);
    }
  };

  useEffect(() => { load(); }, []);

  const accountFor = (accountId: string) => accounts.find((account) => account.id === accountId);
  const profileName = (rental: RentalCode) => accountFor(rental.accountId)?.profiles.find((profile) => profile.id === rental.profileId)?.name || 'Profil';

  const sorted = useMemo(() => [...rentals].sort((a, b) => {
    const av = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
    const bv = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
    return av - bv;
  }), [rentals]);

  const active = sorted.filter((rental) => rentalStatus(rental.expiresAt) !== 'expired');
  const expiring = active.filter((rental) => rentalStatus(rental.expiresAt) === 'soon');
  const expired = sorted.filter((rental) => rentalStatus(rental.expiresAt) === 'expired');
  const shown = filter === 'aktif' ? active : filter === 'segera' ? expiring : filter === 'lewat' ? expired : sorted;

  const cancel = async (id: string) => {
    if (!confirm('Batalkan sewa ini?')) return;
    const response = await fetch('/api/access', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    if (response.ok) load();
  };

  const extend = async (id: string) => {
    const days = Number(extendDays[id] || 25);
    if (!confirm(`Perpanjang sewa ${days} hari?`)) return;
    const response = await fetch('/api/access', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, days }) });
    if (response.ok) load();
    else alert('Gagal memperpanjang sewa');
  };

  const startEdit = (rental: RentalCode) => {
    setEditing(rental.id);
    setEditForm({ plan: rental.plan || '', duration: rental.duration || '', location: rental.location || '', device: rental.device || '', maxDevices: rental.maxDevices ? String(rental.maxDevices) : '', buyer: rental.buyerUsername || '' });
  };

  const saveEdit = async (id: string) => {
    const body: Record<string, unknown> = { id, plan: editForm.plan, duration: editForm.duration, location: editForm.location, device: editForm.device, buyerUsername: editForm.buyer };
    if (editForm.maxDevices) body.maxDevices = Number(editForm.maxDevices);
    const response = await fetch('/api/access', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.ok) { setEditing(null); load(); } else alert('Gagal menyimpan perubahan');
  };

  const badge = (expiresAt: string | null) => {
    const status = rentalStatus(expiresAt);
    const days = rentalDaysLeft(expiresAt);
    const label = days === null ? 'tanpa batas' : days <= 0 ? 'habis' : `${days} hari lagi`;
    const style = status === 'expired' ? 'bg-[#F9ECEA] text-[#991B1B]' : status === 'soon' ? 'bg-[#FBF3E4] text-[#8A5A12]' : 'bg-[#EEF2EC] text-[#47624A]';
    return <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${style}`}>{label}</span>;
  };

  return <main className="min-h-screen bg-[#F7F2EE] pb-16 text-[#1F191A]">
    <header className="border-b border-[#DED3CD] bg-white"><div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-5 py-5 md:px-9">
      <Link href="/" className="grid h-10 w-10 place-items-center rounded-full border border-[#EAE2DD]"><ArrowLeft className="h-4 w-4"/></Link>
      <div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[#7D6E70]">Workspace / Monitoring</p><h1 className="mt-1 text-xl font-semibold">Rekap sewa &amp; masa aktif</h1></div>
      <button onClick={load} className="ml-auto flex items-center gap-2 rounded-full border border-[#EAE2DD] px-4 py-2.5 text-xs font-semibold"><RefreshCw className="h-3.5 w-3.5"/>Muat ulang</button>
    </div></header>

    <div className="mx-auto max-w-6xl px-5 py-8 md:px-9">
      <div className="grid grid-cols-3 gap-3">
        <button onClick={() => setFilter('aktif')} className={`rounded-2xl border p-5 text-left ${filter === 'aktif' ? 'border-[#6B1D1D] bg-white' : 'border-[#E2D9D4] bg-white/60'}`}><p className="tabular text-3xl font-semibold">{active.length}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-[#7D6E70]">Aktif</p></button>
        <button onClick={() => setFilter('segera')} className={`rounded-2xl border p-5 text-left ${filter === 'segera' ? 'border-[#8A5A12] bg-white' : 'border-[#E2D9D4] bg-white/60'}`}><p className="tabular text-3xl font-semibold text-[#8A5A12]">{expiring.length}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-[#8A5A12]">Segera habis (≤3 hari)</p></button>
        <button onClick={() => setFilter('lewat')} className={`rounded-2xl border p-5 text-left ${filter === 'lewat' ? 'border-[#991B1B] bg-white' : 'border-[#E2D9D4] bg-white/60'}`}><p className="tabular text-3xl font-semibold text-[#991B1B]">{expired.length}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-[#991B1B]">Lewat</p></button>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        {(['semua', 'aktif', 'segera', 'lewat'] as Filter[]).map((value) => <button key={value} onClick={() => setFilter(value)} className={`rounded-full px-4 py-2 text-xs font-semibold capitalize ${filter === value ? 'bg-[#1F191A] text-white' : 'border border-[#D6C9C2]'}`}>{value}</button>)}
      </div>

      <div className="mt-5 overflow-hidden rounded-[22px] border border-[#E2D9D4] bg-white">
        {!shown.length && <div className="p-10 text-center text-sm text-[#7D6E70]"><CalendarClock className="mx-auto mb-3 h-5 w-5"/>Tidak ada sewa pada filter ini.</div>}
        {shown.map((rental) => {
          const account = accountFor(rental.accountId);
          const days = rentalDaysLeft(rental.expiresAt);
          const startAt = rental.startedAt || rental.createdAt;
          const barTotal = startAt && rental.expiresAt ? new Date(rental.expiresAt).getTime() - new Date(startAt).getTime() : 0;
          const barUsed = startAt && barTotal > 0 ? Math.min(100, Math.max(0, Math.round(((Date.now() - new Date(startAt).getTime()) / barTotal) * 100))) : null;
          return <div key={rental.id} className="border-b border-[#F0E9E5] p-5 last:border-0">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">{profileName(rental)}</p><span className="text-[10px] font-bold uppercase tracking-wider text-[#7D6E70]">{account?.service || ''}</span>{badge(rental.expiresAt)}</div>
                <p className="mt-1 truncate text-xs text-[#7D6E70]">{account?.name || 'Akun'} · {rental.buyerUsername || 'buyer'}</p>
              </div>
              <div className="flex items-center gap-3">
                <p className="text-right text-xs text-[#7D6E70]">{rental.expiresAt ? <>Berakhir<br/><span className="font-semibold text-[#1F191A]">{formatRentalDate(rental.expiresAt)}</span></> : 'Tanpa batas waktu'}</p>
                <select value={extendDays[rental.id] || '25'} onChange={(event) => setExtendDays({ ...extendDays, [rental.id]: event.target.value })} className="rounded-full border border-[#D6C9C2] bg-white px-2 py-1.5 text-[11px] font-semibold">
                  {['7', '14', '25', '30'].map((value) => <option key={value} value={value}>{value} hari</option>)}
                </select>
                <button onClick={() => extend(rental.id)} className="rounded-full bg-[#1F191A] px-3 py-1.5 text-[11px] font-semibold text-white">Perpanjang</button>
                <button onClick={() => (editing === rental.id ? setEditing(null) : startEdit(rental))} className="rounded-full border border-[#1F191A] px-3 py-1.5 text-[11px] font-semibold">{editing === rental.id ? 'Tutup' : 'Edit'}</button>
                <button onClick={() => cancel(rental.id)} className="rounded-full border border-[#6B1D1D] px-3 py-1.5 text-[11px] font-semibold text-[#6B1D1D]">Batalkan</button>
              </div>
            </div>
            <p className="mt-2 text-[11px] text-[#7D6E70]">{[rental.plan, rental.duration, rental.maxDevices ? `${rental.maxDevices} device` : '', rental.location, rental.device].filter(Boolean).join(' · ') || '—'}</p>
            <p className="mt-1 text-[11px] text-[#7D6E70]">Mulai {formatRentalDate(rental.startedAt || rental.createdAt)}{rental.expiresAt ? <> · berakhir {formatRentalDate(rental.expiresAt)} · sisa {days !== null && days > 0 ? `${days} hari` : 'habis'}</> : ''}</p>
            {editing === rental.id && <div className="mt-3 grid gap-2 rounded-xl bg-[#F8F4F1] p-3 sm:grid-cols-3">
              <input value={editForm.buyer} onChange={(event) => setEditForm({ ...editForm, buyer: event.target.value })} placeholder="Username buyer" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <input value={editForm.plan} onChange={(event) => setEditForm({ ...editForm, plan: event.target.value })} placeholder="Plan (6u)" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <input value={editForm.duration} onChange={(event) => setEditForm({ ...editForm, duration: event.target.value })} placeholder="Durasi (1b)" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <input value={editForm.location} onChange={(event) => setEditForm({ ...editForm, location: event.target.value })} placeholder="Lokasi" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <input value={editForm.device} onChange={(event) => setEditForm({ ...editForm, device: event.target.value })} placeholder="Device" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <input type="number" min={1} max={10} value={editForm.maxDevices} onChange={(event) => setEditForm({ ...editForm, maxDevices: event.target.value })} placeholder="Batas device" className="rounded-lg bg-white px-3 py-2 text-xs outline-none" />
              <div className="flex gap-2 sm:col-span-3"><button onClick={() => saveEdit(rental.id)} className="rounded-full bg-[#1F191A] px-4 py-2 text-[11px] font-semibold text-white">Simpan perubahan</button><button onClick={() => setEditing(null)} className="rounded-full border border-[#D6C9C2] px-4 py-2 text-[11px] font-semibold">Batal</button></div>
            </div>}
            {barUsed !== null && <div className="mt-3 h-1.5 rounded-full bg-[#F0E9E5]"><div className={`h-full rounded-full ${days !== null && days <= 3 ? 'bg-[#8A5A12]' : 'bg-[#47624A]'}`} style={{ width: `${barUsed}%` }} /></div>}
          </div>;
        })}
      </div>
    </div>
  </main>;
}
