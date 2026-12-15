import { NextResponse } from 'next/server';
import { createAdminClient, isSupabaseConfigured } from '@/lib/supabase/server';
import { decryptCookie, encryptCookie } from '@/lib/crypto';
import { createProvider } from '@/lib/providers';
import { DisneyCookieService } from '@/lib/providers/disney';
import { NetflixCookieService } from '@/lib/providers/netflix';
import { parseSessionInput } from '@/lib/session-input';
import { acquireAccountLock } from '@/lib/session-lock';
import { ServiceType, StreamDevice } from '@/types/stream';

export const maxDuration = 60;

type StoredDevice={id:string;is_trusted:boolean;is_current_dashboard:boolean};
type MonitoredAccount={id:string;owner_id:string;service:ServiceType;encrypted_cookies:string;devices:StoredDevice[]};
const row=(accountId:string,device:StreamDevice,isTrusted:boolean,isCurrent:boolean)=>({account_id:accountId,id:device.id,name:device.name,type:device.type,last_active:device.lastActive,profile_name:device.profileName||null,profile_id:device.profileId||null,last_watched:device.lastWatched||null,location:device.location||null,session_started_at:device.sessionStartedAt||null,is_trusted:isTrusted,is_current_dashboard:isCurrent});

export async function GET(request:Request){
 if(!process.env.CRON_SECRET||request.headers.get('authorization')!==`Bearer ${process.env.CRON_SECRET}`)return NextResponse.json({error:'Unauthorized'},{status:401});
 if(!isSupabaseConfigured())return NextResponse.json({error:'Supabase belum dikonfigurasi'},{status:503});
 const db=createAdminClient();
 const mfaResults:Array<{accountId:string;verified:boolean;message:string}>=[];
 const {data:sessionAccounts,error:sessionError}=await db.from('accounts').select('id,service,encrypted_cookies');
 if(sessionError)throw sessionError;
 for(const row of sessionAccounts||[]){
  if(row.service!=='Netflix')continue;
  try{
   const payload=decryptCookie(row.encrypted_cookies);
   if(!parseSessionInput(payload).pendingMfa)continue;
   const provider=createProvider('Netflix',payload) as NetflixCookieService;
   const result=await provider.completePendingMfa();
   const updated=provider.getUpdatedSessionPayload();
   if(updated){const saved=await db.from('accounts').update({encrypted_cookies:encryptCookie(updated)}).eq('id',row.id);if(saved.error)throw saved.error}
   mfaResults.push({accountId:row.id,verified:result.verified,message:result.message});
  }catch(error){
   mfaResults.push({accountId:row.id,verified:false,message:String(error instanceof Error?error.message:error).slice(0,150)});
  }
 }
 const {data,error}=await db.from('accounts').select('id,owner_id,service,encrypted_cookies,devices(id,is_trusted,is_current_dashboard)').eq('auto_kick',true);
 if(error)throw error;
 const accounts=(data||[]) as unknown as MonitoredAccount[];
 const {data:expiredData,error:expiredError}=await db.from('access_codes').select('id,account_id,profile_id').eq('active',true).lt('expires_at',new Date().toISOString());
 if(expiredError)throw expiredError;
 const expiredByAccount=new Map<string,Array<{id:string;profile_id:string}>>();
 for(const code of expiredData||[]){
  const list=expiredByAccount.get(code.account_id)||[];
  list.push({id:code.id,profile_id:code.profile_id});
  expiredByAccount.set(code.account_id,list);
 }
 const {data:activeData,error:activeError}=await db.from('access_codes').select('id,account_id,profile_id,max_devices').eq('active',true).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
 if(activeError)throw activeError;
 const activeByAccount=new Map<string,Array<{id:string;profile_id:string;max_devices:number}>>();
 for(const code of activeData||[]){
  const list=activeByAccount.get(code.account_id)||[];
  list.push({id:code.id,profile_id:code.profile_id,max_devices:code.max_devices??1});
  activeByAccount.set(code.account_id,list);
 }
 let discovered=0,kicked=0,failed=0,expiredAccess=0;
 const results:Array<{accountId:string;status:string;discovered:number;kicked:number}>=[];
 
 for(const account of accounts){
  const lock=await acquireAccountLock(account.id,{waitMs:15000});
  if(!lock){results.push({accountId:account.id,status:'locked',discovered:0,kicked:0});continue}
  try{
   // Baca ulang sesi terbaru setelah dapat kunci (token bisa sudah dirotasi proses lain).
   const {data:fresh}=await db.from('accounts').select('id,owner_id,service,encrypted_cookies,devices(id,is_trusted,is_current_dashboard)').eq('id',account.id).maybeSingle();
   if(fresh)Object.assign(account,fresh);
   const sessionPayload=decryptCookie(account.encrypted_cookies);
   const provider=createProvider(account.service,sessionPayload);
   const live=(await provider.validateAndSync()).devices;
   const stored=new Map(account.devices.map(device=>[device.id,device]));
   const trustedIds=new Set(account.devices.filter(device=>device.is_trusted).map(device=>device.id));
   const currentIds=new Set(account.devices.filter(device=>device.is_current_dashboard).map(device=>device.id));
   const activeCodes=activeByAccount.get(account.id)||[];
   const sharedProfileIds=new Set(activeCodes.map(code=>code.profile_id));
   const unknown=live.filter(device=>!trustedIds.has(device.id)&&!currentIds.has(device.id)&&!(device.profileId&&sharedProfileIds.has(device.profileId)));
   discovered+=unknown.length;
   const expiredCodes=expiredByAccount.get(account.id)||[];
   const expiredProfileIds=new Set(expiredCodes.map(code=>code.profile_id));
   const expiryDevices=live.filter(device=>device.profileId&&expiredProfileIds.has(device.profileId));
   const limitsByProfile=new Map<string,number>();
   for(const code of activeCodes)limitsByProfile.set(code.profile_id,(limitsByProfile.get(code.profile_id)||0)+(code.max_devices||1));
   const overLimit:StreamDevice[]=[];
   for(const [profileId,limit] of limitsByProfile){
    const profileDevices=live.filter(device=>device.profileId===profileId).sort((a,b)=>new Date(a.sessionStartedAt||0).getTime()-new Date(b.sessionStartedAt||0).getTime());
    if(profileDevices.length>limit)overLimit.push(...profileDevices.slice(limit));
   }
   const targets=[...new Map([...unknown,...expiryDevices,...overLimit].map(device=>[device.id,device])).values()];
   
   if(live.length){
    const snapshot=live.map(device=>row(account.id,device,trustedIds.has(device.id),currentIds.has(device.id)||Boolean(stored.get(device.id)?.is_current_dashboard)));
    const upsert=await db.from('devices').upsert(snapshot,{onConflict:'account_id,id'});if(upsert.error)throw upsert.error;
    const liveIds=new Set(live.map(device=>device.id));
    const removedIds=[...stored.keys()].filter(deviceId=>!liveIds.has(deviceId));
    if(removedIds.length){const removed=await db.from('devices').delete().eq('account_id',account.id).in('id',removedIds);if(removed.error)throw removed.error}
   }
   let accountKicks=0;
   if(targets.length){
    let grant:string|undefined;
    if(provider instanceof DisneyCookieService){
     const {gmailAppPassword}=parseSessionInput(sessionPayload);
     if(!gmailAppPassword)throw new Error('OTP diperlukan: tambahkan gmailAppPassword pada sesi akun');
     await provider.requestKickOtp();
     grant=await provider.autoVerifyOtp(gmailAppPassword) ?? undefined;
     if(!grant)throw new Error('Kode OTP Disney+ tidak ditemukan di Gmail');
    }
    for(const device of targets){
     const success=await provider.kickDevice(device.id,grant);
     if(success){await db.from('devices').delete().eq('account_id',account.id).eq('id',device.id);kicked++;accountKicks++}
    }
   }
   if(expiredCodes.length){
    const deactivate=await db.from('access_codes').update({active:false}).in('id',expiredCodes.map(code=>code.id));
    if(deactivate.error)throw deactivate.error;
    expiredAccess+=expiredCodes.length;
   }
   const updatedSession=provider.getUpdatedSessionPayload();
   if(updatedSession){const saved=await db.from('accounts').update({encrypted_cookies:encryptCookie(updatedSession),updated_at:new Date().toISOString()}).eq('id',account.id);if(saved.error)throw saved.error}
   await db.from('accounts').update({last_sync:new Date().toISOString(),status:'Aktif',updated_at:new Date().toISOString()}).eq('id',account.id);
   await db.from('audit_logs').insert({owner_id:account.owner_id,account_id:account.id,action:'Monitoring perangkat',detail:`${unknown.length?`${unknown.length} perangkat asing ditemukan; ${accountKicks} berhasil dikeluarkan`:`${live.length} perangkat diperiksa; tidak ada perangkat asing`}${expiredCodes.length?`; ${expiredCodes.length} akses kedaluwarsa dinonaktifkan`:''}`});
   results.push({accountId:account.id,status:'ok',discovered:unknown.length,kicked:accountKicks});
  }catch(error){
   failed++;
   const message=error instanceof Error?error.message:'Kesalahan provider';
   await db.from('accounts').update({status:'Perlu tindakan',updated_at:new Date().toISOString()}).eq('id',account.id);
   await db.from('audit_logs').insert({owner_id:account.owner_id,account_id:account.id,action:'Monitoring gagal',detail:message.slice(0,300)});
   results.push({accountId:account.id,status:'failed',discovered:0,kicked:0});
  }finally{await lock.release()}
 }
 return NextResponse.json({ok:failed===0,checkedAt:new Date().toISOString(),accounts:accounts.length,discovered,kicked,failed,expiredAccess,mfaResults,results});
}
