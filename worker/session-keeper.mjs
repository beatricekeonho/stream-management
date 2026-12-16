#!/usr/bin/env node
// Worker penjaga sesi Disney+/Netflix.
// Login ulang otomatis (bila sesi mati), menyelesaikan MFA dari Outlook Reader,
// lalu menyimpan cookies/token segar ke Supabase dalam bentuk terenkripsi.
//
// Jalankan: node worker/session-keeper.mjs
// Butuh env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, COOKIE_ENCRYPTION_KEY
// Opsional: OUTLOOK_READER_BASE_URL, POLL_INTERVAL_MS, SESSION_DIR, CHROME_CHANNEL, HEADLESS

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const env = process.env;
const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  COOKIE_ENCRYPTION_KEY,
  OUTLOOK_READER_BASE_URL = 'https://outlookreader.my.id',
  POLL_INTERVAL_MS = String(15 * 60 * 1000),
  SESSION_DIR = '.worker-sessions',
  SYNC_INTERVAL_MS = String(60 * 60 * 1000),
  CHROME_CHANNEL = '',
  HEADLESS = 'true',
} = env;

for (const [name, value] of Object.entries({ SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, COOKIE_ENCRYPTION_KEY })) {
  if (!value) throw new Error(`Env ${name} belum diisi`);
}

const key = Buffer.from(COOKIE_ENCRYPTION_KEY, 'base64');
const dbHeaders = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...args) => console.log(new Date().toISOString(), ...args);

// Logika provider panel dikompilasi ke worker-dist (npm run worker:build).
const require = createRequire(import.meta.url);
let createProvider = null;
let netflixParser = null;
try {
  ({ createProvider } = require('../worker-dist/lib/providers/index.js'));
  netflixParser = require('../worker-dist/lib/providers/netflix-parser.js');
} catch {
  createProvider = null;
}
let warnedMissingBuild = false;

const decrypt = (payload) => {
  const [version, iv, tag, data] = payload.split('.');
  if (version !== 'v2') throw new Error('Format sesi tidak didukung');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
};

const encrypt = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `v2.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
};

const parseSessionPayload = (plain) => {
  const text = String(plain ?? '').trim();
  try {
    return JSON.parse(text);
  } catch (error) {
    // Sesi lama kadang tersimpan terpotong (kurung penutup hilang di akhir).
    for (let extra = 1; extra <= 3; extra++) {
      try {
        return JSON.parse(text + '}'.repeat(extra));
      } catch {}
    }
    // Sesi lama juga bisa tersimpan sebagai header cookies mentah, bukan JSON.
    if (text && !text.startsWith('{') && !text.startsWith('[')) return { cookies: text };
    throw error;
  }
};

const parseCredentials = (value) => {
  if (value && typeof value === 'object') return value;
  const parts = String(value || '').split('|').map((part) => part.trim()).filter(Boolean);
  return { email: parts.find((part) => part.includes('@')) || '', password: parts.find((part) => !part.includes('@')) || '' };
};

// Sama seperti panel: string pipa email|password|refresh_token|client_id|api_key (urutan bebas untuk 4 bagian).
const parseOutlook = (value) => {
  if (value && typeof value === 'object') return value;
  const result = { email: '', appPassword: '', refreshToken: '', clientId: '', apiKey: '' };
  const parts = String(value || '').split('|').map((part) => part.trim()).filter(Boolean);
  const rest = [];
  for (const part of parts) {
    if (!result.email && part.includes('@')) { result.email = part; continue; }
    if (!result.clientId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)) { result.clientId = part; continue; }
    rest.push(part);
  }
  if (rest.length >= 3) {
    // Format 5 bagian: email|password|refresh_token|client_id|api_key (urutan bagian dipertahankan).
    result.appPassword = rest[0].replace(/\s+/g, '');
    result.refreshToken = rest[1];
    // Bagian ke-5 kadang berisi email lain, bukan API key.
    result.apiKey = rest[2].includes('@') ? '' : rest[2].trim();
  } else if (rest.length === 2) {
    const [longest, shortest] = [...rest].sort((a, b) => b.length - a.length);
    result.refreshToken = longest;
    result.appPassword = shortest.replace(/\s+/g, '');
  } else if (rest.length === 1) {
    if (result.clientId) result.refreshToken = rest[0];
    else result.appPassword = rest[0].replace(/\s+/g, '');
  }
  return result;
};

const cookieEntries = (header, domain) => String(header || '')
  .split(';')
  .map((part) => part.trim())
  .filter(Boolean)
  .map((part) => {
    const index = part.indexOf('=');
    if (index <= 0) return null;
    return { name: part.slice(0, index).trim(), value: part.slice(index + 1).trim(), domain, path: '/' };
  })
  .filter(Boolean);

const outlookApiKey = (session) => String(session.outlookApiKey || parseOutlook(session.outlook).apiKey || '').trim();

const readOtp = async (apiKey, outlook) => {
  if (!apiKey) return null;
  const credentials = [outlook.email || '', outlook.appPassword || '', outlook.refreshToken || '', outlook.clientId || ''].join('|');
  const response = await fetch(`${OUTLOOK_READER_BASE_URL}/api/v1/otp`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credentials, top: 10 }),
  });
  if (!response.ok) return null;
  const json = await response.json().catch(() => null);
  return json?.code ?? null;
};

const fetchInboxMessages = async (apiKey, outlook) => {
  if (!apiKey) return null;
  const credentials = [outlook.email || '', outlook.appPassword || '', outlook.refreshToken || '', outlook.clientId || ''].join('|');
  const response = await fetch(`${OUTLOOK_READER_BASE_URL}/api/v1/otp`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credentials, top: 20 }),
  });
  if (!response.ok) return null;
  const json = await response.json().catch(() => null);
  return { code: typeof json?.code === 'string' ? json.code : null, messages: Array.isArray(json?.messages) ? json.messages : [] };
};

const sanitizeEmail = (value) => String(value || '')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<head[\s\S]*?<\/head>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&#\d+;/g, ' ')
  .replace(/\s+/g, ' ');

const readGmailOtp = async ({ email, appPassword, after, digits = 6, timeoutMs = 90000, pollMs = 8000 }) => {
  if (!email || !appPassword) return null;
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: email, pass: appPassword }, logger: false });
  await client.connect();
  try {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const folder of ['INBOX', '[Gmail]/Spam']) {
        let lock;
        try {
          lock = await client.getMailboxLock(folder);
        } catch {
          continue;
        }
        try {
          const uids = (await client.search({ all: true }, { uid: true })) || [];
          for (const uid of uids.reverse().slice(0, 12)) {
            for await (const message of client.fetch([uid], { envelope: true, internalDate: true, source: true }, { uid: true })) {
              if (!message.source) continue;
              const received = message.internalDate instanceof Date ? message.internalDate.getTime() : 0;
              if (received && received < after - 15000) continue;
              const parsed = await simpleParser(message.source);
              const html = typeof parsed.html === 'string' ? parsed.html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ') : '';
              const content = [parsed.subject, parsed.text || html].filter(Boolean).join('\n');
              const code = extractCode(content, digits);
              if (code) return code;
            }
          }
        } finally {
          lock.release();
        }
      }
      await sleep(pollMs);
    } while (Date.now() < deadline);
    return null;
  } finally {
    await client.logout().catch(() => {});
  }
};

const extractCode = (content, digits) => {
  // Email HTML menyisakan warna hex (#232323) dan URL (…/116036) yang mirip kode OTP.
  content = String(content || '').replace(/https?:\/\/\S+/gi, ' ').replace(/#[0-9a-f]{3,8}\b/gi, ' ');
  const length = Math.max(4, Math.min(8, digits));
  const patterns = [
    new RegExp(`(?:one[- ]time passcode|passcode|one[- ]time code|sign[- ]in code|kode sandi|sandi sekali pakai|kode masuk|kode verifikasi|verification code|kode)[\\s\\S]{0,200}?(\\d{${length}})(?!\\d)`, 'i'),
  ];
  if (length === 4) patterns.push(/\b(?!19\d\d\b|20\d\d\b)(\d{4})\b(?![\s-]?\d)/);
  else patterns.push(new RegExp(`\\b(\\d{${length}})\\b`));
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (match) return match[1];
  }
  return null;
};

const detectOtpLength = async (page) => {
  const singleDigit = await page.locator('input[maxlength="1"]').count();
  if (singleDigit >= 4 && singleDigit <= 8) return singleDigit;
  const inputs = page.locator('input');
  const total = await inputs.count();
  for (let index = 0; index < total; index++) {
    const input = inputs.nth(index);
    if (!(await input.isVisible().catch(() => false))) continue;
    const maxLength = Number(await input.getAttribute('maxlength').catch(() => null));
    if (maxLength >= 4 && maxLength <= 8) return maxLength;
  }
  return 0;
};

const submitOtp = async (page) => {
  const candidates = [
    page.locator('form button[type="submit"]:not([disabled])').first(),
    page.getByRole('button', { name: /^(verifikasi|verify|lanjutkan|continue|kirim|submit|masuk|sign in)$/i }).first(),
    page.locator('button:not([disabled])').filter({ hasNotText: /kirim kode|send code|email/i }).last(),
  ];
  for (const candidate of candidates) {
    if (await candidate.isVisible().catch(() => false)) {
      const text = (await candidate.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 30);
      log('OTP: klik tombol', JSON.stringify(text));
      await candidate.click().catch(() => {});
      await page.waitForTimeout(6000);
      log('OTP: URL setelah submit', page.url().replace(/\?.*/, '').slice(0, 80));
      return;
    }
  }
  log('OTP: tidak ada tombol, tekan Enter');
  await page.keyboard.press('Enter').catch(() => {});
  await page.waitForTimeout(6000);
  log('OTP: URL setelah submit', page.url().replace(/\?.*/, '').slice(0, 80));
};

const fillOtp = async (page, code) => {
  const inputs = page.locator('input[inputmode="numeric"], input[maxlength="1"], input[type="tel"]');
  const count = await inputs.count();
  if (count >= 4 && count <= 8) {
    for (let index = 0; index < Math.min(count, code.length); index++) await inputs.nth(index).fill(code[index]);
    log('OTP: terisi di', Math.min(count, code.length), 'dari', count, 'kotak');
    return true;
  }
  const single = page.locator('input[name*="otp" i], input[autocomplete="one-time-code"]').first();
  if (await single.isVisible().catch(() => false)) {
    const attributes = await single.evaluate((element) => ({ name: element.name, id: element.id, maxLength: element.maxLength, type: element.type })).catch(() => null);
    log('OTP: input tunggal', JSON.stringify(attributes));
    await single.fill(code);
    log('OTP: terisi di 1 kotak');
    return true;
  }
  log('OTP: kotak input tidak ditemukan');
  return false;
};

const saveSession = async (account, session, id) => {
  const encrypted = encrypt(JSON.stringify(session));
  const response = await fetch(`${SUPABASE_URL}/rest/v1/accounts?id=eq.${id}`, {
    method: 'PATCH',
    headers: { ...dbHeaders, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ encrypted_cookies: encrypted, updated_at: new Date().toISOString() }),
  });
  if (!response.ok) log('gagal menyimpan sesi', id, response.status);
  else log('sesi tersimpan', account.service, id.slice(0, 8));
};

const syncCookies = async (context, session, service) => {
  const cookies = await context.cookies();
  session.cookies = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  if (service === 'Disney+') {
    const token = await context.pages()[0]?.evaluate(() => {
      try {
        return localStorage.getItem('DTCI-DISNEYPLUS.WEB-PROD.token');
      } catch {
        return null;
      }
    }).catch(() => null);
    if (token) {
      try {
        const parsed = JSON.parse(token);
        for (const [field, value] of Object.entries(parsed)) {
          if (field === 'gmailEmail' || field === 'gmailAppPassword') continue;
          session[field] = value;
        }
      } catch {}
    }
  }
  session.updatedAt = Date.now();
};

const handleNetflix = async (page, credentials, session) => {
  await page.goto('https://www.netflix.com/manageaccountaccess', { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (page.url().includes('/login')) {
    if (!credentials.email || !credentials.password) {
      log('Netflix: sesi habis dan tidak ada kredensial login');
      return 'login-required';
    }
    log('Netflix: login ulang');
    await page.locator('input[name="userLoginId"]').fill(credentials.email);
    await page.locator('input[name="password"]').fill(credentials.password);
    await page.locator('button[type="submit"], button:has-text("Masuk")').first().click();
    await page.waitForTimeout(4000);
  }
  if (page.url().includes('/mfa')) {
    log('Netflix: MFA diperlukan');
    const startedAt = Date.now();
    const emailOption = () => page.locator('button, a, [role="button"]').filter({ hasText: /email a code|kirim kode melalui email|send code via email|email me a code/i }).first();
    let sentEmail = false;
    if (await emailOption().isVisible().catch(() => false)) {
      await emailOption().click();
      sentEmail = true;
      log('Netflix: kode OTP diminta lewat email');
      await page.waitForTimeout(2000);
    } else {
      const visibleButtons = await page.locator('button:visible, a:visible').allInnerTexts().catch(() => []);
      log('Netflix: tombol kirim kode email tidak ditemukan | tombol terlihat:', visibleButtons.map((text) => text.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8).join(' / ') || '-');
      // Muat ulang sekali: kadang opsi email baru muncul di langkah berikutnya.
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(2000);
      if (await emailOption().isVisible().catch(() => false)) {
        await emailOption().click();
        sentEmail = true;
        log('Netflix: kode OTP diminta lewat email (setelah muat ulang)');
        await page.waitForTimeout(2000);
      }
    }
    const tried = new Set();
    // Tanpa email baru terkirim, tetap pakai kode beberapa menit terakhir (mis. dari percobaan MFA di panel).
    const pendingSentAt = Number(session.pendingMfa?.sentAt || 0);
    const codeAfter = Math.max(startedAt - (sentEmail ? 60000 : 10 * 60000), pendingSentAt ? pendingSentAt - 120000 : 0);
    const apiKey = outlookApiKey(session);
    if (!apiKey) log('Netflix: outlookApiKey kosong, email OTP tidak bisa dibaca');
    const expectedDigits = await detectOtpLength(page);
    if (expectedDigits) log('Netflix: form OTP meminta', expectedDigits, 'digit');
    const lengths = [...new Set([...(expectedDigits ? [expectedDigits] : []), 6, 4])];
    let verified = false;
    let waitingLogged = false;
    while (!verified && tried.size < 3 && Date.now() - startedAt < 360000 && page.url().includes('/mfa')) {
      const inbox = await fetchInboxMessages(apiKey, parseOutlook(session.outlook));
      const messages = inbox?.messages || [];
      const candidates = [];
      for (const message of messages) {
        const subject = message.subject || '';
        const content = sanitizeEmail([subject, message.body || message.preview || ''].filter(Boolean).join('\n'));
        const date = message.date ? Date.parse(message.date) : NaN;
        // Hanya email yang masuk setelah kode diminta (dengan toleransi untuk beda jam server).
        if (Number.isFinite(date) && date < codeAfter) continue;
        for (const digits of lengths) {
          const code = extractCode(content, digits);
          if (code && !tried.has(code) && !candidates.some((candidate) => candidate.code === code)) candidates.push({ code, digits });
        }
      }
      // Kode dari API reader biasanya paling akurat; pakai lebih dulu.
      const newestDate = messages[0]?.date ? Date.parse(messages[0].date) : NaN;
      if (inbox?.code && (!Number.isFinite(newestDate) || newestDate >= codeAfter) && !tried.has(inbox.code) && !candidates.some((candidate) => candidate.code === inbox.code)) {
        candidates.unshift({ code: inbox.code, digits: inbox.code.length });
      }
      if (!candidates.length) {
        if (!waitingLogged) {
          const newest = messages[0];
          log('Netflix: menunggu email OTP baru…', inbox
            ? `(${messages.length} email dibaca, terbaru: ${newest?.date || '-'} ${String(newest?.subject || '').slice(0, 60)})`
            : '(inbox tidak bisa dibaca; cek outlook/outlookApiKey)');
          waitingLogged = true;
        }
        await sleep(8000);
        continue;
      }
      for (const candidate of candidates.slice(0, 2)) {
        tried.add(candidate.code);
        log('Netflix: mencoba kode OTP', candidate.digits + ' digit');
        if (await fillOtp(page, candidate.code)) {
          await submitOtp(page);
          if (!page.url().includes('/mfa')) { verified = true; break; }
          const errorText = await page.locator('[role="alert"], [class*="error"]').first().innerText({ timeout: 2000 }).catch(() => '');
          log('Netflix: kode ditolak' + (errorText ? ' | pesan: ' + errorText.replace(/\s+/g, ' ').slice(0, 140) : ' | tanpa pesan error'));
        }
      }
    }
    if (!verified) {
      const errorText = await page.locator('[role="alert"], [class*="error"]').first().innerText().catch(() => '');
      log('Netflix: masih MFA' + (errorText ? ' | pesan: ' + errorText.replace(/\s+/g, ' ').slice(0, 120) : ''));
      return 'mfa-pending';
    }
  }
  if (page.url().includes('/manageaccountaccess')) {
    log('Netflix: sesi valid');
    return 'valid';
  }
  return 'unknown';
};

const handleDisney = async (page, credentials, session) => {
  await page.goto('https://www.disneyplus.com', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const loginVisible = await page.locator('input[type="email"], input[name="email"]').first().isVisible().catch(() => false);
  if (loginVisible) {
    if (!credentials.email || !credentials.password) {
      log('Disney: sesi habis dan tidak ada kredensial login');
      return 'login-required';
    }
    log('Disney: login ulang');
    await page.locator('input[type="email"], input[name="email"]').first().fill(credentials.email);
    await page.getByRole('button', { name: /continue|lanjutkan/i }).first().click().catch(() => {});
    await page.waitForTimeout(2000);
    await page.locator('input[type="password"]').first().fill(credentials.password);
    await page.getByRole('button', { name: /log in|masuk|sign in/i }).first().click().catch(() => {});
    await page.waitForTimeout(4000);
  }
  const otpInput = page.locator('input[inputmode="numeric"], input[autocomplete="one-time-code"]').first();
  if (await otpInput.isVisible().catch(() => false)) {
    log('Disney: OTP diperlukan');
    const code = session.gmailEmail && session.gmailAppPassword
      ? await readGmailOtp({ email: session.gmailEmail, appPassword: String(session.gmailAppPassword).replace(/\s+/g, ''), after: Date.now() - 120000 })
      : await readOtp(outlookApiKey(session), parseOutlook(session.outlook));
    if (code && (await fillOtp(page, code))) {
      await page.getByRole('button', { name: /continue|lanjutkan|verify|kirim/i }).first().click().catch(() => {});
      await page.waitForTimeout(3000);
    } else {
      log('Disney: kode OTP tidak tersedia/tidak terisi');
    }
    if (await otpInput.isVisible().catch(() => false)) return 'mfa-pending';
  }
  await page.goto('https://www.disneyplus.com/account', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  if (page.url().includes('/login') || page.url().includes('/identity')) return 'login-required';
  return 'valid';
};

const rest = async (resource, options = {}) => {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${resource}`, { ...options, headers: { ...dbHeaders, ...(options.headers || {}) } });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Supabase ${response.status}: ${text.slice(0, 120)}`);
  }
  return response;
};

// Lease lock per akun: hanya satu proses (worker/cron/halaman akses) yang boleh
// me-refresh token akun pada satu waktu. Disney mencabut token bila dipakai bersamaan.
const makeLock = (key, owner, ttlMs) => {
  const renew = setInterval(() => {
    fetch(`${SUPABASE_URL}/rest/v1/session_locks?key=eq.${encodeURIComponent(key)}&owner=eq.${encodeURIComponent(owner)}`, {
      method: 'PATCH', headers: { ...dbHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked_until: new Date(Date.now() + ttlMs).toISOString() }),
    }).catch(() => {});
  }, Math.max(30_000, Math.floor(ttlMs / 3)));
  renew.unref?.();
  return {
    release: async () => {
      clearInterval(renew);
      await fetch(`${SUPABASE_URL}/rest/v1/session_locks?key=eq.${encodeURIComponent(key)}&owner=eq.${encodeURIComponent(owner)}`, { method: 'DELETE' }).catch(() => {});
    },
  };
};

const acquireAccountLock = async (id, { ttlMs = 10 * 60 * 1000, waitMs = 30 * 1000 } = {}) => {
  const key = `account:${id}`;
  const owner = crypto.randomUUID();
  const deadline = Date.now() + waitMs;
  for (;;) {
    const lockedUntil = new Date(Date.now() + ttlMs).toISOString();
    const insert = await fetch(`${SUPABASE_URL}/rest/v1/session_locks`, {
      method: 'POST', headers: { ...dbHeaders, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ key, owner, locked_until: lockedUntil }),
    });
    if (insert.status === 404) return makeLock(key, owner, ttlMs); // migrasi belum dijalankan
    if (insert.ok) {
      const rows = await insert.json().catch(() => []);
      if (Array.isArray(rows) && rows.length) return makeLock(key, owner, ttlMs);
    }
    const steal = await fetch(`${SUPABASE_URL}/rest/v1/session_locks?key=eq.${encodeURIComponent(key)}&locked_until=lt.${encodeURIComponent(new Date().toISOString())}`, {
      method: 'PATCH', headers: { ...dbHeaders, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ owner, locked_until: lockedUntil }),
    });
    if (steal.ok) {
      const rows = await steal.json().catch(() => []);
      if (Array.isArray(rows) && rows.length) return makeLock(key, owner, ttlMs);
    }
    if (Date.now() >= deadline) return null;
    await sleep(1000);
  }
};

const persistSync = async (account, synced) => {
  const [oldDevicesResponse, oldProfilesResponse] = await Promise.all([
    rest(`devices?account_id=eq.${account.id}&select=id,is_trusted,is_current_dashboard`),
    rest(`profiles?account_id=eq.${account.id}&select=id,encrypted_pin`),
  ]);
  const oldDevices = await oldDevicesResponse.json();
  const oldProfiles = await oldProfilesResponse.json();
  const trustMap = new Map((Array.isArray(oldDevices) ? oldDevices : []).map((device) => [device.id, device]));
  const pinMap = new Map((Array.isArray(oldProfiles) ? oldProfiles : []).map((profile) => [profile.id, profile]));

  const patch = { last_sync: new Date().toISOString(), status: 'Aktif', updated_at: new Date().toISOString() };
  if (synced.email) patch.email = synced.email;
  if (synced.plan) patch.plan = synced.plan;
  if (typeof synced.daysLeft === 'number') patch.days_left = synced.daysLeft;
  if (synced.billingDate) patch.billing_date = synced.billingDate;
  if (synced.paymentMethod) patch.payment_method = synced.paymentMethod;

  const jobs = [rest(`accounts?id=eq.${account.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(patch) })];

  const deviceRows = (synced.devices || []).map((device) => ({
    account_id: account.id, id: device.id, name: device.name, type: device.type, last_active: device.lastActive,
    profile_name: device.profileName || null, profile_id: device.profileId || null, last_watched: device.lastWatched || null,
    location: device.location || null, session_started_at: device.sessionStartedAt || null,
    is_trusted: Boolean(trustMap.get(device.id)?.is_trusted), is_current_dashboard: Boolean(trustMap.get(device.id)?.is_current_dashboard),
  }));
  if (deviceRows.length) jobs.push(rest('devices?on_conflict=account_id,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(deviceRows) }));

  const profileRows = (synced.profiles || []).map((profile) => ({
    account_id: account.id, id: profile.id, name: profile.name, avatar: profile.avatar || '',
    encrypted_pin: pinMap.get(profile.id)?.encrypted_pin ?? profile.pin ?? null,
    is_locked: Boolean(profile.isLocked), is_owner: Boolean(profile.isOwner),
    last_watched: profile.lastWatched || null, last_active: profile.lastActive || null,
  }));
  if (profileRows.length) jobs.push(rest('profiles?on_conflict=account_id,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(profileRows) }));

  const newDeviceIds = new Set(deviceRows.map((device) => device.id));
  const removed = (Array.isArray(oldDevices) ? oldDevices : []).map((device) => device.id).filter((id) => !newDeviceIds.has(id));
  if (deviceRows.length && removed.length) {
    const filter = removed.map((id) => `"${String(id).replace(/"/g, '')}"`).join(',');
    jobs.push(rest(`devices?account_id=eq.${account.id}&id=in.(${encodeURIComponent(filter)})`, { method: 'DELETE' }));
  }

  // Profil yang sudah tidak ada di Netflix harus ikut hilang, kecuali yang masih disewa aktif.
  const newProfileIds = new Set(profileRows.map((profile) => profile.id));
  const removedProfiles = (Array.isArray(oldProfiles) ? oldProfiles : []).map((profile) => profile.id).filter((id) => !newProfileIds.has(id));
  if (profileRows.length && removedProfiles.length) {
    const now = encodeURIComponent(new Date().toISOString());
    const rentedResponse = await rest(`access_codes?account_id=eq.${account.id}&active=eq.true&or=(expires_at.is.null,expires_at.gt.${now})&select=profile_id`);
    const rented = await rentedResponse.json().catch(() => []);
    const rentedIds = new Set((Array.isArray(rented) ? rented : []).map((row) => row.profile_id));
    const deletable = removedProfiles.filter((id) => !rentedIds.has(id));
    if (deletable.length) {
      const filter = deletable.map((id) => `"${String(id).replace(/"/g, '')}"`).join(',');
      jobs.push(rest(`profiles?account_id=eq.${account.id}&id=in.(${encodeURIComponent(filter)})`, { method: 'DELETE' }));
    }
  }

  await Promise.all(jobs);
};

// Netflix: baca halaman akun langsung dari browser yang sudah login (bebas MFA).
const syncNetflixFromBrowser = async (page) => {
  if (!netflixParser) throw new Error('Parser Netflix (worker-dist) belum dibangun');
  await page.goto('https://www.netflix.com/manageaccountaccess', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const accountHtml = await page.content();
  await page.goto('https://www.netflix.com/account/membership', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const membershipHtml = await page.content();
  const synced = netflixParser.parseNetflixAccount(accountHtml);
  const membership = netflixParser.parseNetflixMembership(membershipHtml);
  return { valid: true, email: synced.email, plan: membership.plan, daysLeft: membership.daysLeft, billingDate: membership.billingDate, paymentMethod: membership.paymentMethod, profiles: synced.profiles, devices: synced.devices };
};

const syncAccount = async (account, session, page) => {
  if (!createProvider) {
    if (!warnedMissingBuild) { warnedMissingBuild = true; log('sync data dilewati: worker-dist belum dibangun (npm run worker:build)'); }
    return null;
  }
  const lastSync = account.last_sync ? Date.parse(account.last_sync) : 0;
  if (Number.isFinite(lastSync) && Date.now() - lastSync < Number(SYNC_INTERVAL_MS)) return null;
  try {
    const synced = account.service === 'Netflix' && page
      ? await syncNetflixFromBrowser(page)
      : await (async () => {
          const provider = createProvider(account.service, JSON.stringify(session));
          const result = await provider.validateAndSync();
          // Token hasil refresh (Disney merotasi refresh token) harus ikut tersimpan.
          const updated = provider.getUpdatedSessionPayload?.();
          if (updated) {
            try { Object.assign(session, parseSessionPayload(updated)); } catch {}
          }
          return result;
        })();
    await persistSync(account, synced);
    log('data akun tersinkron', account.service, account.id.slice(0, 8), `(${synced.devices?.length || 0} perangkat, ${synced.profiles?.length || 0} profil)`);
    return synced;
  } catch (error) {
    log('sync data gagal', account.service, account.id.slice(0, 8), String(error).slice(0, 160));
    return null;
  }
};

const autoKick = async (account, session, synced, page) => {
  if (!account.auto_kick || !createProvider) return;
  try {
    const now = encodeURIComponent(new Date().toISOString());
    const [devicesRes, activeRes, expiredRes] = await Promise.all([
      rest(`devices?account_id=eq.${account.id}&select=id,profile_id,is_trusted,is_current_dashboard`),
      rest(`access_codes?account_id=eq.${account.id}&active=eq.true&or=(expires_at.is.null,expires_at.gt.${now})&select=id,profile_id,max_devices`),
      rest(`access_codes?account_id=eq.${account.id}&active=eq.true&expires_at=lt.${now}&select=id,profile_id`),
    ]);
    const storedDevices = await devicesRes.json();
    const activeCodes = await activeRes.json();
    const expiredCodes = await expiredRes.json();
    const stored = Array.isArray(storedDevices) ? storedDevices : [];
    const live = Array.isArray(synced?.devices) && synced.devices.length
      ? synced.devices
      : stored.map((device) => ({ id: device.id, profileId: device.profile_id || undefined }));
    const trustedIds = new Set(stored.filter((device) => device.is_trusted).map((device) => device.id));
    const currentIds = new Set(stored.filter((device) => device.is_current_dashboard).map((device) => device.id));
    const sharedProfileIds = new Set((Array.isArray(activeCodes) ? activeCodes : []).map((code) => code.profile_id));
    const unknown = live.filter((device) => !trustedIds.has(device.id) && !currentIds.has(device.id) && !(device.profileId && sharedProfileIds.has(device.profileId)));
    const expiredProfileIds = new Set((Array.isArray(expiredCodes) ? expiredCodes : []).map((code) => code.profile_id));
    const expiryDevices = live.filter((device) => device.profileId && expiredProfileIds.has(device.profileId));
    const limitsByProfile = new Map();
    for (const code of (Array.isArray(activeCodes) ? activeCodes : [])) limitsByProfile.set(code.profile_id, (limitsByProfile.get(code.profile_id) || 0) + (code.max_devices || 1));
    const overLimit = [];
    for (const [profileId, limit] of limitsByProfile) {
      const profileDevices = live.filter((device) => device.profileId === profileId).sort((a, b) => new Date(a.sessionStartedAt || 0).getTime() - new Date(b.sessionStartedAt || 0).getTime());
      if (profileDevices.length > limit) overLimit.push(...profileDevices.slice(limit));
    }
    const targets = [...new Map([...unknown, ...expiryDevices, ...overLimit].map((device) => [device.id, device])).values()];
    let kicked = 0;
    if (targets.length && account.service === 'Netflix') {
      for (const device of targets) {
        try {
          await netflixGraphqlInBrowser(page, 'SignOutDevice', { esn: device.id }, { id: '9deb6006-22b3-4362-9fb2-9ed88ba30869', version: 102 });
          await rest(`devices?account_id=eq.${account.id}&id=eq.${encodeURIComponent(device.id)}`, { method: 'DELETE' });
          kicked++;
        } catch (error) {
          log('kick gagal', account.service, account.id.slice(0, 8), String(error).slice(0, 100));
        }
      }
    } else if (targets.length && account.service === 'Disney+') {
      const gmailAppPassword = String(session.gmailAppPassword || '').replace(/\s+/g, '');
      if (!gmailAppPassword) {
        log('auto-kick Disney dilewati: gmailAppPassword belum diisi', account.id.slice(0, 8));
      } else {
        const provider = createProvider('Disney+', JSON.stringify(session));
        await provider.requestKickOtp();
        const grant = await provider.autoVerifyOtp(gmailAppPassword);
        for (const device of targets) {
          try {
            const ok = await provider.kickDevice(device.id, grant || undefined);
            if (ok) { await rest(`devices?account_id=eq.${account.id}&id=eq.${encodeURIComponent(device.id)}`, { method: 'DELETE' }); kicked++; }
          } catch (error) {
            log('kick gagal', account.service, account.id.slice(0, 8), String(error).slice(0, 100));
          }
        }
      }
    }
    if (Array.isArray(expiredCodes) && expiredCodes.length) {
      const filter = expiredCodes.map((code) => `"${code.id}"`).join(',');
      await rest(`access_codes?id=in.(${encodeURIComponent(filter)})`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active: false }) });
    }
    const detail = `${unknown.length ? `${unknown.length} perangkat asing ditemukan; ${kicked} berhasil dikeluarkan` : `${live.length} perangkat diperiksa; tidak ada perangkat asing`}${expiredCodes?.length ? `; ${expiredCodes.length} akses kedaluwarsa dinonaktifkan` : ''}`;
    await rest('audit_logs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner_id: account.owner_id, account_id: account.id, action: 'Monitoring perangkat', detail }) });
    log('auto-kick', account.service, account.id.slice(0, 8), detail);
  } catch (error) {
    log('auto-kick gagal', account.service, account.id.slice(0, 8), String(error).slice(0, 160));
  }
};

const netflixGraphqlInBrowser = async (page, operationName, variables, persistedQuery) => {
  const result = await page.evaluate(async ({ operationName, variables, persistedQuery }) => {
    try {
      const response = await fetch('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-netflix.context.operation-name': operationName },
        body: JSON.stringify({ operationName, variables, extensions: { persistedQuery } }),
      });
      const json = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, errors: json && Array.isArray(json.errors) ? json.errors.map((entry) => (entry && entry.message ? String(entry.message) : 'error')) : [] };
    } catch (error) {
      return { ok: false, status: 0, errors: [String(error)] };
    }
  }, { operationName, variables, persistedQuery });
  if (result.errors.length) throw new Error(`Netflix GraphQL: ${result.errors[0].slice(0, 120)}`);
  if (!result.ok) throw new Error(`Netflix GraphQL HTTP ${result.status}`);
};

// Tandai job yang tertahan (sesi worker tidak valid) agar panel tidak menampilkan "pending" tanpa alasan.
const annotatePendingJobs = async (account, status) => {
  const reason = status === 'mfa-pending'
    ? 'Tertahan: MFA Netflix belum selesai'
    : status === 'login-required'
      ? 'Tertahan: sesi perlu login ulang'
      : `Tertahan: sesi worker ${status}`;
  try {
    const response = await rest(`worker_jobs?account_id=eq.${account.id}&status=eq.pending&select=id,result`);
    const jobs = await response.json();
    await Promise.all((Array.isArray(jobs) ? jobs : [])
      .filter((job) => job.result !== reason)
      .map((job) => rest(`worker_jobs?id=eq.${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ result: reason, updated_at: new Date().toISOString() }) })));
  } catch (error) {
    log('gagal menandai job tertahan', String(error).slice(0, 120));
  }
};

const runPendingJobs = async (account, page) => {
  const response = await rest(`worker_jobs?account_id=eq.${account.id}&status=eq.pending&order=created_at.asc`);
  const jobs = await response.json();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    // Klaim job supaya tidak dikerjakan dua proses.
    const claim = await fetch(`${SUPABASE_URL}/rest/v1/worker_jobs?id=eq.${job.id}&status=eq.pending`, {
      method: 'PATCH',
      headers: { ...dbHeaders, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'running', updated_at: new Date().toISOString() }),
    });
    const claimed = claim.ok ? await claim.json().catch(() => null) : null;
    if (!Array.isArray(claimed) || !claimed.length) continue;
    try {
      const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : (job.payload || {});
      let result;
      if (job.action === 'SET_PIN' && account.service === 'Netflix') {
        if (!/^\d{4}$/.test(payload.pin || '')) throw new Error('PIN harus 4 digit');
        await page.goto('https://www.netflix.com/account/profiles', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await netflixGraphqlInBrowser(page, 'UpdateProfileAccessPin', { profileGuid: payload.profileId, profilePin: payload.pin, requirePinToCreateProfiles: false }, { id: 'd1528f2f-ed01-4dc1-b870-ee91bb2c3850', version: 102 });
        await rest(`profiles?account_id=eq.${account.id}&id=eq.${payload.profileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ encrypted_pin: payload.pin }) });
        result = 'PIN diperbarui';
      } else {
        throw new Error(`Aksi ${job.action} tidak didukung untuk ${account.service}`);
      }
      await rest(`worker_jobs?id=eq.${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'done', result, updated_at: new Date().toISOString() }) });
      log('job selesai', job.action, account.id.slice(0, 8), result);
    } catch (error) {
      await rest(`worker_jobs?id=eq.${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'error', result: String(error).slice(0, 300), updated_at: new Date().toISOString() }) }).catch(() => {});
      log('job gagal', job.action, account.id.slice(0, 8), String(error).slice(0, 160));
    }
  }
};

const runOnce = async (browser) => {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/accounts?select=id,service,email,encrypted_cookies,updated_at,last_sync,auto_kick,owner_id&order=updated_at.asc`, { headers: dbHeaders });
  const accounts = await response.json();
  for (const account of accounts) {
    const lock = await acquireAccountLock(account.id);
    if (!lock) { log('lewati (sesi sedang dipakai proses lain)', account.service, account.id.slice(0, 8)); continue; }
    try {
      // Baca ulang sesi terbaru setelah dapat kunci (token bisa sudah dirotasi proses lain).
      const freshResponse = await fetch(`${SUPABASE_URL}/rest/v1/accounts?id=eq.${account.id}&select=id,service,email,encrypted_cookies,updated_at,last_sync,auto_kick,owner_id`, { headers: dbHeaders });
      const [fresh] = await freshResponse.json().catch(() => []);
      if (fresh) Object.assign(account, fresh);
      const session = parseSessionPayload(decrypt(account.encrypted_cookies));
      const credentials = parseCredentials(session.credentials);
      const disneyToken = account.service === 'Disney+'
        ? (() => {
            const { gmailEmail, gmailAppPassword, credentials: _credentials, outlook, outlookApiKey, cookies, updatedAt, ...rest } = session;
            return rest.access_token ? rest : null;
          })()
        : null;
      if ((!credentials.email || !credentials.password) && !session.cookies && !disneyToken) {
        log('lewati (tanpa kredensial login & cookies)', account.service, account.id.slice(0, 8));
        continue;
      }
      const statePath = path.join(SESSION_DIR, `${account.id}.json`);
      fs.mkdirSync(SESSION_DIR, { recursive: true });
      const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : undefined;
      const context = await browser.newContext({ storageState: state, locale: 'id-ID', timezoneId: 'Asia/Jakarta', viewport: { width: 1280, height: 800 } });
      if (session.cookies) {
        const domain = account.service === 'Netflix' ? '.netflix.com' : '.disneyplus.com';
        await context.addCookies(cookieEntries(session.cookies, domain)).catch(() => {});
      }
      if (disneyToken) {
        await context.addInitScript(([key, value]) => {
          try { window.localStorage.setItem(key, value); } catch {}
        }, ['DTCI-DISNEYPLUS.WEB-PROD.token', JSON.stringify(disneyToken)]);
      }
      const page = await context.newPage();
      try {
        const status = account.service === 'Netflix'
          ? await handleNetflix(page, credentials, session)
          : account.service === 'Disney+'
            ? await handleDisney(page, credentials, session)
            : 'skipped';
        if (status === 'valid') {
          await syncCookies(context, session, account.service);
          const synced = await syncAccount(account, session, page);
          await runPendingJobs(account, page);
          await autoKick(account, session, synced, page);
          await saveSession(account, session, account.id);
          fs.writeFileSync(statePath, JSON.stringify(await context.storageState()));
        } else {
          log('sesi tidak disimpan (' + status + ')', account.service, account.id.slice(0, 8));
          await annotatePendingJobs(account, status);
          if (status === 'login-required') {
            const nowIso = new Date().toISOString();
            await rest(`accounts?id=eq.${account.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Perlu tindakan', updated_at: nowIso }) }).catch(() => {});
            await rest('audit_logs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner_id: account.owner_id, account_id: account.id, action: 'Sesi butuh login ulang', detail: 'Worker tidak bisa login otomatis: kredensial email|password belum diisi di sesi akun.' }) }).catch(() => {});
          }
        }
      } finally {
        await context.close();
      }
    } catch (error) {
      log('error akun', account.id.slice(0, 8), String(error).slice(0, 160));
    } finally {
      await lock.release();
    }
  }
};

const main = async () => {
  const browser = await chromium.launch({ headless: HEADLESS !== 'false', ...(CHROME_CHANNEL ? { channel: CHROME_CHANNEL } : {}) });
  try {
    do {
      await runOnce(browser);
      await sleep(Number(POLL_INTERVAL_MS));
    } while (true);
  } finally {
    await browser.close();
  }
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
