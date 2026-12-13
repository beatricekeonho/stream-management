import { createUserClient, isSupabaseConfigured } from './supabase/server';
export async function currentUser(){if(!isSupabaseConfigured())return null;const {data:{user}}=await (await createUserClient()).auth.getUser();return user}
