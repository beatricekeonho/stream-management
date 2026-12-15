import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { currentUser } from '@/lib/auth';
import { createAdminClient, isSupabaseConfigured } from '@/lib/supabase/server';
import { decryptCookie, encryptCookie } from '@/lib/crypto';
import { createProvider } from '@/lib/providers';
import { acquireAccountLock } from '@/lib/session-lock';
import { getMockAccountsDB } from '@/lib/mock-db';

const hash=(value:string)=>crypto.createHash('sha256').update(value.trim().toUpperCase()).digest('hex');
const ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const generateCode=()=>Array.from({length:6},()=>ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');

type MockAccessCode={id:string;code:string;accountId:string;profileId:string;expiresAt:string|null;active:boolean;buyerUsername?:string;maxDevices?:number;plan?:string;duration?:string;location?:string;device?:string;createdAt?:string;startedAt?:string};
const store=globalThis as typeof globalThis & {__streamPanelAccessCodes?:MockAccessCode[]};
const mockAccessCodes=()=>{if(!store.__streamPanelAccessCodes)store.__streamPanelAccessCodes=[];return store.__streamPanelAccessCodes};

const createSchema=z.object({accountId:z.string().min(1),profileId:z.string().min(1),label:z.string().max(60).optional(),buyerUsername:z.string().max(60).optional(),plan:z.string().max(20).optional(),duration:z.string().max(20).optional(),location:z.string().max(60).optional(),device:z.string().max(60).optional(),pin:z.string().max(10).optional(),maxDevices:z.number().int().min(1).max(10).optional(),expiresAt:z.string().max(40).optional(),startedAt:z.string().max(40).optional()});

export async function GET(){
 if(!isSupabaseConfigured()){
   if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Layanan akses belum dikonfigurasi'},{status:503});
   return NextResponse.json({codes:mockAccessCodes().filter((entry)=>entry.active).map((entry)=>({id:entry.id,accountId:entry.accountId,profileId:entry.profileId,expiresAt:entry.expiresAt,buyerUsername:entry.buyerUsername,maxDevices:entry.maxDevices,plan:entry.plan,duration:entry.duration,location:entry.location,device:entry.device,createdAt:entry.createdAt,startedAt:entry.startedAt}))});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient();
 const {data:accounts,error:accountsError}=await db.from('accounts').select('id').eq('owner_id',user.id);
 if(accountsError)throw accountsError;
 const ids=(accounts||[]).map((row)=>row.id);
 if(!ids.length)return NextResponse.json({codes:[]});
 const {data,error}=await db.from('access_codes').select('id,account_id,profile_id,expires_at,buyer_username,max_devices,plan,duration,location,device,created_at,started_at').eq('active',true).in('account_id',ids);
 if(error)throw error;
 return NextResponse.json({codes:(data||[]).map((row)=>({id:row.id,accountId:row.account_id,profileId:row.profile_id,expiresAt:row.expires_at,buyerUsername:row.buyer_username,maxDevices:row.max_devices,plan:row.plan,duration:row.duration,location:row.location,device:row.device,createdAt:row.created_at,startedAt:row.started_at}))});
}

export const maxDuration = 60;

export async function POST(request:Request){
 const body=createSchema.parse(await request.json());
 const code=generateCode();
 if(!isSupabaseConfigured()){
   if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Supabase belum dikonfigurasi'},{status:503});
   const account=getMockAccountsDB().find((entry)=>entry.id===body.accountId);
   if(!account)return NextResponse.json({error:'Akun tidak ditemukan'},{status:404});
   if(account.status!=='Aktif')return NextResponse.json({error:'Akun sedang bermasalah (Perlu tindakan). Perbaiki sesinya dulu sebelum membuat kode.'},{status:400});
   const activeMockCodes=mockAccessCodes().filter((entry)=>entry.accountId===body.accountId&&entry.active&&(!entry.expiresAt||new Date(entry.expiresAt)>new Date()));
   if(activeMockCodes.length>=(account.maxUsers??1))return NextResponse.json({error:'Kuota user akun penuh'},{status:400});
   const profile=account.profiles.find((entry)=>entry.id===body.profileId);
   const occupiedMock=activeMockCodes.find((entry)=>entry.profileId===body.profileId);
   if(occupiedMock)return NextResponse.json({error:`Profil sedang disewa${occupiedMock.expiresAt?` sampai ${new Date(occupiedMock.expiresAt).toLocaleDateString('id-ID')}`:''}`},{status:409});
   if(profile&&body.pin)profile.pin=body.pin;
   for(const entry of mockAccessCodes())if(entry.accountId===body.accountId&&entry.profileId===body.profileId&&entry.active)entry.active=false;
   mockAccessCodes().push({id:crypto.randomUUID(),code,accountId:body.accountId,profileId:body.profileId,expiresAt:body.expiresAt||null,active:true,buyerUsername:body.buyerUsername,maxDevices:body.maxDevices??1,plan:body.plan,duration:body.duration,location:body.location,device:body.device,createdAt:new Date().toISOString(),startedAt:body.startedAt});
   return NextResponse.json({code});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient(),{data:account}=await db.from('accounts').select('id,max_users,status').eq('id',body.accountId).eq('owner_id',user.id).maybeSingle();
 if(!account)return NextResponse.json({error:'Akun tidak ditemukan'},{status:404});
 if(account.status!=='Aktif')return NextResponse.json({error:'Akun sedang bermasalah (Perlu tindakan). Perbaiki sesinya dulu sebelum membuat kode.'},{status:400});
 const {count,error:countError}=await db.from('access_codes').select('id',{count:'exact',head:true}).eq('account_id',body.accountId).eq('active',true).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
 if(countError)throw countError;
 if((count??0)>=(account.max_users??1))return NextResponse.json({error:'Kuota user akun penuh'},{status:400});
 // Profil yang masih disewa tidak boleh ditimpa.
 const {data:occupied}=await db.from('access_codes').select('id,expires_at').eq('account_id',body.accountId).eq('profile_id',body.profileId).eq('active',true).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`).maybeSingle();
 if(occupied)return NextResponse.json({error:`Profil sedang disewa${occupied.expires_at?` sampai ${new Date(occupied.expires_at).toLocaleDateString('id-ID')}`:''}`},{status:409});
 // Kode lama yang sudah kedaluwarsa untuk profil ini dinonaktifkan.
 const deactivated=await db.from('access_codes').update({active:false}).eq('account_id',body.accountId).eq('profile_id',body.profileId).eq('active',true);
 if(deactivated.error)throw deactivated.error;
 const {error}=await db.from('access_codes').insert({account_id:body.accountId,profile_id:body.profileId,label:body.label||body.buyerUsername||null,code_hash:hash(code),expires_at:body.expiresAt||null,started_at:body.startedAt||null,max_devices:body.maxDevices??1,buyer_username:body.buyerUsername||null,plan:body.plan||null,duration:body.duration||null,location:body.location||null,device:body.device||null});
 if(error)throw error;
 if(body.pin){const pinUpdate=await db.from('profiles').update({encrypted_pin:body.pin}).eq('account_id',body.accountId).eq('id',body.profileId);if(pinUpdate.error)throw pinUpdate.error}
 return NextResponse.json({code});
}

export async function PUT(request:Request){
 const {code}=z.object({code:z.string().min(4).max(30)}).parse(await request.json());
 if(!isSupabaseConfigured()){
   if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Layanan akses belum dikonfigurasi'},{status:503});
   const normalized=code.trim().toUpperCase();
   const access=mockAccessCodes().find((entry)=>entry.code===normalized&&entry.active);
   if(!access||(access.expiresAt&&new Date(access.expiresAt)<new Date()))return NextResponse.json({error:'Kode akses tidak valid atau kedaluwarsa'},{status:404});
   const account=getMockAccountsDB().find((entry)=>entry.id===access.accountId);
   if(!account)return NextResponse.json({error:'Akun tidak tersedia'},{status:404});
   let otp;
   try{otp=await createProvider(account.service,decryptCookie(account.encryptedCookies)).getHouseholdCode()}
   catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Gagal mengambil kode household'},{status:400})}
   const profile=account.profiles.find((entry)=>entry.id===access.profileId);
   return NextResponse.json({...otp,service:account.service,profile:profile?.name||'Profil',pin:profile?.pin&&profile.pin!=='••••'?profile.pin:'',plan:access.plan,duration:access.duration,maxDevices:access.maxDevices,startedAt:access.startedAt,expiresAt:access.expiresAt});
 }
 const db=createAdminClient();
 const {data:access}=await db.from('access_codes').select('account_id,profile_id,expires_at,active,plan,duration,max_devices,created_at,started_at').eq('code_hash',hash(code)).maybeSingle();
 if(!access?.active||(access.expires_at&&new Date(access.expires_at)<new Date()))return NextResponse.json({error:'Kode akses tidak valid atau kedaluwarsa'},{status:404});
 // Token Disney bisa dirotasi proses lain (worker/cron); kunci akun dan baca sesi terbaru di dalam kunci.
 const lock=await acquireAccountLock(access.account_id,{waitMs:8000});
 if(!lock)return NextResponse.json({error:'Sesi akun sedang diproses. Coba lagi sebentar lagi.'},{status:409});
 try{
  const {data:account}=await db.from('accounts').select('service,encrypted_cookies,profiles(id,name,encrypted_pin)').eq('id',access.account_id).maybeSingle();
  if(!account)return NextResponse.json({error:'Akun tidak tersedia'},{status:404});
  let otp;
  const provider=createProvider(account.service,decryptCookie(account.encrypted_cookies));
  try{otp=await provider.getHouseholdCode()}
  catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Gagal mengambil kode household'},{status:400})}
  // Token bisa saja baru di-refresh (Disney merotasi refresh token): simpan kembali.
  const updated=provider.getUpdatedSessionPayload();
  if(updated){const saved=await db.from('accounts').update({encrypted_cookies:encryptCookie(updated),updated_at:new Date().toISOString()}).eq('id',access.account_id);if(saved.error)throw saved.error}
  const profile=(account.profiles as unknown as Array<{id:string;name:string;encrypted_pin?:string|null}>).find(p=>p.id===access.profile_id);
  return NextResponse.json({...otp,service:account.service,profile:profile?.name||'Profil',pin:profile?.encrypted_pin&&profile.encrypted_pin!=='••••'?profile.encrypted_pin:'',plan:access.plan,duration:access.duration,maxDevices:access.max_devices,startedAt:access.started_at||access.created_at,expiresAt:access.expires_at});
 }finally{await lock.release()}
}

export async function PATCH(request:Request){
 const body=z.object({id:z.string().min(1),days:z.number().int().min(1).max(365).optional(),plan:z.string().max(20).optional(),duration:z.string().max(20).optional(),location:z.string().max(60).optional(),device:z.string().max(60).optional(),maxDevices:z.number().int().min(1).max(10).optional(),buyerUsername:z.string().max(60).optional()}).parse(await request.json());
 const {id}=body;
 if(!isSupabaseConfigured()){
  if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Layanan akses belum dikonfigurasi'},{status:503});
  const entry=mockAccessCodes().find((code)=>code.id===id&&code.active);
  if(!entry)return NextResponse.json({error:'Sewa tidak ditemukan atau sudah tidak aktif'},{status:404});
  if(body.plan!==undefined)entry.plan=body.plan||undefined;
  if(body.duration!==undefined)entry.duration=body.duration||undefined;
  if(body.location!==undefined)entry.location=body.location||undefined;
  if(body.device!==undefined)entry.device=body.device||undefined;
  if(body.maxDevices!==undefined)entry.maxDevices=body.maxDevices;
  if(body.buyerUsername!==undefined)entry.buyerUsername=body.buyerUsername||undefined;
  if(body.days){const base=entry.expiresAt&&new Date(entry.expiresAt)>new Date()?new Date(entry.expiresAt):new Date();entry.expiresAt=new Date(base.getTime()+body.days*86400000).toISOString()}
  return NextResponse.json({expiresAt:entry.expiresAt,updated:true});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient();
 const {data:code}=await db.from('access_codes').select('id,account_id,expires_at,active').eq('id',id).maybeSingle();
 if(!code||!code.active)return NextResponse.json({error:'Sewa tidak ditemukan atau sudah tidak aktif'},{status:404});
 const {data:account}=await db.from('accounts').select('id').eq('id',code.account_id).eq('owner_id',user.id).maybeSingle();
 if(!account)return NextResponse.json({error:'Sewa tidak ditemukan'},{status:404});
 const patch:Record<string,unknown>={};
 if(body.plan!==undefined)patch.plan=body.plan||null;
 if(body.duration!==undefined)patch.duration=body.duration||null;
 if(body.location!==undefined)patch.location=body.location||null;
 if(body.device!==undefined)patch.device=body.device||null;
 if(body.maxDevices!==undefined)patch.max_devices=body.maxDevices;
 if(body.buyerUsername!==undefined)patch.buyer_username=body.buyerUsername||null;
 if(body.days){const base=code.expires_at&&new Date(code.expires_at)>new Date()?new Date(code.expires_at):new Date();patch.expires_at=new Date(base.getTime()+body.days*86400000).toISOString()}
 if(!Object.keys(patch).length)return NextResponse.json({error:'Tidak ada perubahan'},{status:400});
 const {error}=await db.from('access_codes').update(patch).eq('id',id);
 if(error)throw error;
 return NextResponse.json({updated:true,expiresAt:patch.expires_at||code.expires_at});
}

export async function DELETE(request:Request){ const {id}=z.object({id:z.string().min(1)}).parse(await request.json());
 if(!isSupabaseConfigured()){
  if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Layanan akses belum dikonfigurasi'},{status:503});
  const entry=mockAccessCodes().find((code)=>code.id===id);
  if(!entry)return NextResponse.json({error:'Kode tidak ditemukan'},{status:404});
  entry.active=false;
  return NextResponse.json({revoked:true});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient();
 const {data:code}=await db.from('access_codes').select('id,account_id').eq('id',id).maybeSingle();
 if(!code)return NextResponse.json({error:'Kode tidak ditemukan'},{status:404});
 const {data:account}=await db.from('accounts').select('id').eq('id',code.account_id).eq('owner_id',user.id).maybeSingle();
 if(!account)return NextResponse.json({error:'Kode tidak ditemukan'},{status:404});
 const {error}=await db.from('access_codes').update({active:false}).eq('id',id);
 if(error)throw error;
 return NextResponse.json({revoked:true});
}
