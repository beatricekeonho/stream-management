export interface OutlookReaderMessage {
  subject: string;
  from?: string;
  fromEmail?: string;
  date?: string;
  preview?: string;
  body?: string;
}

export interface OutlookReaderResult {
  code: string | null;
  modeUsed?: string;
  messages: OutlookReaderMessage[];
}

const BASE_URL = process.env.OUTLOOK_READER_BASE_URL || 'https://outlookreader.my.id';

/** Membaca inbox Outlook lewat Outlook Reader API (outlookreader.my.id). */
export async function fetchOutlookInbox(options: { apiKey: string; credentials: string; top?: number }): Promise<OutlookReaderResult> {
  const response = await fetch(`${BASE_URL}/api/v1/otp`, {
    method: 'POST',
    headers: { 'X-API-Key': options.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credentials: options.credentials, top: options.top ?? 20 }),
    cache: 'no-store',
  });
  const json = (await response.json().catch(() => null)) as { success?: boolean; error?: string; code?: string | null; modeUsed?: string; messages?: OutlookReaderMessage[] } | null;
  if (!response.ok || !json?.success) throw new Error(json?.error || `Outlook Reader error (HTTP ${response.status})`);
  return { code: json.code ?? null, modeUsed: json.modeUsed, messages: json.messages ?? [] };
}
