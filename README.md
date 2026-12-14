# Sonerlust Management (Cookie-Based Session Manager)

Next.js (App Router) + TypeScript + Tailwind CSS untuk mengelola akun Netflix dan Disney+ berbasis session cookies.

## Development

1. Jalankan `npm install`.
2. Salin `.env.example` menjadi `.env.local`.
3. Untuk UI mock lokal, set `ALLOW_MOCK_DATA=true`.
4. Jalankan `npm run dev` dan buka `http://localhost:3000`.

## Production (Supabase + Vercel)

1. Buat proyek Supabase lalu jalankan SQL di `supabase/migrations/202612120001_initial.sql` melalui SQL Editor.
2. Buat pengguna admin di Authentication > Users.
3. Isi seluruh environment variable dari `.env.example` di Vercel. Jangan aktifkan `ALLOW_MOCK_DATA`.
4. Buat `COOKIE_ENCRYPTION_KEY` dengan `openssl rand -base64 32` dan `CRON_SECRET` dengan `openssl rand -hex 32`.
5. Deploy melalui Vercel. `vercel.json` menjalankan auto-kick setiap 15 menit.

Cookies hanya didekripsi di server dan disimpan menggunakan AES-256-GCM. Service-role key tidak pernah diekspos ke browser. Adapter platform berada di `src/lib/providers` sehingga endpoint internal dapat diperbarui secara terpisah.

## Verifikasi

```bash
npm run build
```
