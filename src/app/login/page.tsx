'use client';
import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';

export default function LoginPage(){
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setLoading(true);setError('');const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});const data=await response.json();setLoading(false);if(!response.ok)return setError(data.error||'Tidak dapat masuk.');window.location.assign('/')};
 return <main className="grid min-h-screen place-items-center bg-[#F7F2EE] p-5 text-[#1F191A]">
  <div className="grid w-full max-w-4xl overflow-hidden rounded-[28px] border border-[#DED3CD] bg-white shadow-[0_20px_60px_rgba(31,25,26,.08)] md:grid-cols-[1.05fr_.95fr]">
   <section className="hidden min-h-[570px] flex-col justify-between bg-[#241B1D] p-10 text-white md:flex"><span className="editorial text-2xl font-bold italic">Sonerlust Management</span><div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-[#C7B9BB]">Owner workspace</p><h1 className="editorial mt-4 text-5xl leading-[1.02]">Kelola sesi.<br/><em className="font-normal text-[#D9BDB5]">Bagikan akses.</em></h1><p className="mt-5 max-w-sm text-sm leading-7 text-[#BBAEB0]">Dashboard ini hanya untuk owner. Buyer mengambil OTP melalui halaman akses terpisah.</p></div><p className="text-[10px] uppercase tracking-[.16em] text-[#8F8183]">Netflix · Disney+</p></section>
   <form onSubmit={submit} className="flex min-h-[520px] flex-col justify-center p-7 md:p-10"><span className="grid h-11 w-11 place-items-center rounded-full bg-[#6B1D1D] text-white"><LockKeyhole className="h-5 w-5"/></span><p className="mt-7 text-[10px] font-bold uppercase tracking-[.2em] text-[#7D6E70]">Login owner</p><h2 className="editorial mt-2 text-4xl">Selamat datang.</h2><p className="mt-2 text-sm leading-6 text-[#7D6E70]">Masuk untuk membuka pusat pengelolaan akun.</p>
    <label className="mb-2 mt-7 text-[10px] font-bold uppercase tracking-wider text-[#7D6E70]">Email</label><input required type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="owner@example.com" className="rounded-xl border border-[#D6C9C2] bg-[#FAF7F5] px-4 py-3.5 text-sm outline-none focus:border-[#6B1D1D]"/>
    <label className="mb-2 mt-4 text-[10px] font-bold uppercase tracking-wider text-[#7D6E70]">Kata sandi</label><input required minLength={6} type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="••••••••" className="rounded-xl border border-[#D6C9C2] bg-[#FAF7F5] px-4 py-3.5 text-sm outline-none focus:border-[#6B1D1D]"/>
    {error&&<p className="mt-3 text-xs font-semibold text-[#991B1B]">{error}</p>}<button disabled={loading} className="mt-6 rounded-full bg-[#6B1D1D] py-3.5 text-sm font-semibold text-white disabled:opacity-60">{loading?'Memeriksa…':'Masuk sebagai owner'}</button>
    {process.env.NODE_ENV==='development'&&<p className="mt-4 rounded-xl bg-[#F3ECE8] p-3 text-[11px] leading-5 text-[#7D6E70]">Login lokal default: owner@streampanel.local / stream123</p>}
   </form>
  </div>
 </main>
}
