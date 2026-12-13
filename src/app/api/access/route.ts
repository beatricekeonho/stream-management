import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { currentUser } from '@/lib/auth';
import { createAdminClient, isSupabaseConfigured } from '@/lib/supabase/server';
import { decryptCookie } from '@/lib/crypto';
import { createProvider } from '@/lib/providers';
import { getMockAccountsDB } from '@/lib/mock-db';

const hash=(value:string)=>crypto.createHash('sha256').update(value.trim().toUpperCase()).digest('hex');
const ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const generateCode=()=>Array.from({length:6},()=>ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');

type MockAccessCode={code:string;accountId:string;profileId:string;expiresAt:string|null;active:boolean;buyerUsername?:string;maxDevices?:number};
const store=globalThis as typeof globalThis & {__streamPanelAccessCodes?:MockAccessCode[]};
const mockAccessCodes=()=>{if(!store.__streamPanelAccessCodes)store.__streamPanelAccessCodes=[];return store.__streamPanelAccessCodes};

const createSchema=z.object({accountId:z.string().min(1),profileId:z.string().min(1),label:z.string().max(60).optional(),buyerUsername:z.string().max(60).optional(),plan:z.string().max(20).optional(),duration:z.string().max(20).optional(),location:z.string().max(60).optional(),device:z.string().max(60).optional(),pin:z.string().max(10).optional(),maxDevices:z.number().int().min(1).max(10).optional(),expiresAt:z.string().max(40).optional()});

export async function GET(){
 if(!isSupabaseConfigured()){
   if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Layanan akses belum dikonfigurasi'},{status:503});
   return NextResponse.json({codes:mockAccessCodes().filter((entry)=>entry.active).map((entry)=>({accountId:entry.accountId,profileId:entry.profileId,expiresAt:entry.expiresAt}))});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient();
 const {data:accounts,error:accountsError}=await db.from('accounts').select('id').eq('owner_id',user.id);
 if(accountsError)throw accountsError;
 const ids=(accounts||[]).map((row)=>row.id);
 if(!ids.length)return NextResponse.json({codes:[]});
 const {data,error}=await db.from('access_codes').select('account_id,profile_id,expires_at').eq('active',true).in('account_id',ids);
 if(error)throw error;
 return NextResponse.json({codes:(data||[]).map((row)=>({accountId:row.account_id,profileId:row.profile_id,expiresAt:row.expires_at}))});
}

export const maxDuration = 60;

export async function POST(request:Request){
 const body=createSchema.parse(await request.json());
 const code=generateCode();
 if(!isSupabaseConfigured()){
   if(process.env.ALLOW_MOCK_DATA!=='true')return NextResponse.json({error:'Supabase belum dikonfigurasi'},{status:503});
   const account=getMockAccountsDB().find((entry)=>entry.id===body.accountId);
   if(!account)return NextResponse.json({error:'Akun tidak ditemukan'},{status:404});
   const activeMockCodes=mockAccessCodes().filter((entry)=>entry.accountId===body.accountId&&entry.active&&(!entry.expiresAt||new Date(entry.expiresAt)>new Date()));
   if(activeMockCodes.length>=(account.maxUsers??1))return NextResponse.json({error:'Kuota user akun penuh'},{status:400});
   const profile=account.profiles.find((entry)=>entry.id===body.profileId);
   if(profile&&body.pin)profile.pin=body.pin;
   mockAccessCodes().push({code,accountId:body.accountId,profileId:body.profileId,expiresAt:body.expiresAt||null,active:true,buyerUsername:body.buyerUsername,maxDevices:body.maxDevices??1});
   return NextResponse.json({code});
 }
 const user=await currentUser();if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const db=createAdminClient(),{data:account}=await db.from('accounts').select('id,max_users').eq('id',body.accountId).eq('owner_id',user.id).maybeSingle();
 if(!account)return NextResponse.json({error:'Akun tidak ditemukan'},{status:404});
 const {count,error:countError}=await db.from('access_codes').select('id',{count:'exact',head:true}).eq('account_id',body.accountId).eq('active',true).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
 if(countError)throw countError;
 if((count??0)>=(account.max_users??1))return NextResponse.json({error:'Kuota user akun penuh'},{status:400});
 if(body.pin){const pinUpdate=await db.from('profiles').update({encrypted_pin:body.pin}).eq('account_id',body.accountId).eq('id',body.profileId);if(pinUpdate.error)throw pinUpdate.error}
 const {error}=await db.from('access_codes').insert({account_id:body.accountId,profile_id:body.profileId,label:body.label||body.buyerUsername||null,code_hash:hash(code),expires_at:body.expiresAt||null,max_devices:body.maxDevices??1,buyer_username:body.buyerUsername||null,plan:body.plan||null,duration:body.duration||null,location:body.location||null,device:body.device||null});
 if(error)throw error;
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
   return NextResponse.json({...otp,service:account.service,profile:profile?.name||'Profil',pin:profile?.pin&&profile.pin!=='••••'?profile.pin:''});
 }
 const db=createAdminClient();
 const {data:access}=await db.from('access_codes').select('account_id,profile_id,expires_at,active').eq('code_hash',hash(code)).maybeSingle();
 if(!access?.active||(access.expires_at&&new Date(access.expires_at)<new Date()))return NextResponse.json({error:'Kode akses tidak valid atau kedaluwarsa'},{status:404});
 const {data:account}=await db.from('accounts').select('service,encrypted_cookies,profiles(id,name,encrypted_pin)').eq('id',access.account_id).maybeSingle();
 if(!account)return NextResponse.json({error:'Akun tidak tersedia'},{status:404});
 let otp;
 try{otp=await createProvider(account.service,decryptCookie(account.encrypted_cookies)).getHouseholdCode()}
 catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Gagal mengambil kode household'},{status:400})}
 const profile=(account.profiles as unknown as Array<{id:string;name:string;encrypted_pin?:string|null}>).find(p=>p.id===access.profile_id);
 return NextResponse.json({...otp,service:account.service,profile:profile?.name||'Profil',pin:profile?.encrypted_pin&&profile.encrypted_pin!=='••••'?profile.encrypted_pin:''});
}
