import crypto from 'crypto';
import { createAdminClient, isSupabaseConfigured } from './supabase/server';

const sleep=(ms:number)=>new Promise((resolve)=>setTimeout(resolve,ms));

export interface AccountLock {
  release: () => Promise<void>;
}

const isMissingTable=(error:{code?:string;message?:string}|null)=>Boolean(error)&&(error!.code==='42P01'||/session_locks/.test(error!.message||''));

/**
 * Lease lock sederhana di tabel `session_locks`, supaya hanya satu proses yang
 * me-refresh token akun pada satu waktu (Disney merotasi refresh token).
 * Mengembalikan null kalau kunci sedang dipegang proses lain sampai batas tunggu.
 * Kalau tabel belum ada (migrasi belum dijalankan), mengembalikan lock no-op.
 */
export async function acquireAccountLock(accountId:string,options:{ttlMs?:number;waitMs?:number}={}):Promise<AccountLock|null>{
  if(!isSupabaseConfigured())return { release: async()=>{} };
  const {ttlMs=60_000,waitMs=8_000}=options;
  const db=createAdminClient();
  const key=`account:${accountId}`;
  const owner=crypto.randomUUID();
  const deadline=Date.now()+waitMs;
  for(;;){
    const lockedUntil=new Date(Date.now()+ttlMs).toISOString();
    const inserted=await db.from('session_locks').insert({key,owner,locked_until:lockedUntil}).select('key');
    if(inserted.error&&isMissingTable(inserted.error))return { release: async()=>{} };
    if(!inserted.error&&inserted.data?.length)break;
    const stolen=await db.from('session_locks').update({owner,locked_until:lockedUntil}).eq('key',key).lt('locked_until',new Date().toISOString()).select('key');
    if(!stolen.error&&stolen.data?.length)break;
    if(Date.now()>=deadline)return null;
    await sleep(700);
  }
  return { release: async()=>{ await db.from('session_locks').delete().eq('key',key).eq('owner',owner) } };
}
