import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { isSupabaseConfigured } from '@/lib/supabase/server';
import { deleteAccount } from '@/lib/repository';
import { getMockAccountsDB } from '@/lib/mock-db';

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (isSupabaseConfigured()) {
      const user = await currentUser();
      if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      await deleteAccount(user.id, id);
      return NextResponse.json({ deleted: true });
    }
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_MOCK_DATA !== 'true') return NextResponse.json({ error: 'Database belum dikonfigurasi' }, { status: 503 });
    const mock = getMockAccountsDB();
    const index = mock.findIndex((account) => account.id === id);
    if (index < 0) return NextResponse.json({ error: 'Akun tidak ditemukan' }, { status: 404 });
    mock.splice(index, 1);
    return NextResponse.json({ deleted: true });
  } catch (err: unknown) {
    console.error('[DELETE /api/accounts/:id]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Gagal menghapus akun' }, { status: 400 });
  }
}
