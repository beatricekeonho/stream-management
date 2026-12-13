import { NextResponse } from 'next/server';
import { createUserClient, isSupabaseConfigured } from '@/lib/supabase/server';
export async function POST(){if(isSupabaseConfigured())await (await createUserClient()).auth.signOut();const response=NextResponse.json({ok:true});response.cookies.set('stream_owner','',{path:'/',maxAge:0});return response}
