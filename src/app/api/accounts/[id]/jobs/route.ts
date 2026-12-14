import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { findAccount } from '@/lib/repository';
import { createAdminClient, isSupabaseConfigured } from '@/lib/supabase/server';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isSupabaseConfigured()) return NextResponse.json({ jobs: [] });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const account = await findAccount(user.id, id);
  if (!account) return NextResponse.json({ error: 'Akun tidak ditemukan' }, { status: 404 });
  const db = createAdminClient();
  const { data, error } = await db.from('worker_jobs').select('id,action,status,result,created_at,updated_at').eq('account_id', id).order('created_at', { ascending: false }).limit(5);
  if (error) throw error;
  return NextResponse.json({ jobs: data || [] });
}
