export interface ParsedBuyerInput {
  seller?: string;
  purchaseDate?: string;
  plan?: string;
  duration?: string;
  location?: string;
  device?: string;
}

const normalizeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const keyMap: Record<string, keyof ParsedBuyerInput> = {
  'username seller': 'seller',
  'username': 'seller',
  'seller': 'seller',
  'tanggal pembelian': 'purchaseDate',
  'tanggal': 'purchaseDate',
  'purchase date': 'purchaseDate',
  'spesifik plan': 'plan',
  'plan': 'plan',
  'durasi': 'duration',
  'duration': 'duration',
  'lokasi': 'location',
  'location': 'location',
  'device': 'device',
  'perangkat': 'device',
};

const toDateTimeLocal = (value: string): string | undefined => {
  const match = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (!match) return undefined;
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const now = new Date();
  const date = new Date(year, month - 1, day, now.getHours(), now.getMinutes());
  if (Number.isNaN(date.getTime())) return undefined;
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Mengurai teks data buyer seperti "— username seller : @x" menjadi field form. */
export function parseBuyerText(input: string): ParsedBuyerInput {
  const parsed: ParsedBuyerInput = {};
  for (const line of input.split(/\r?\n/)) {
    const match = line.replace(/^[\s—–\-•*]+/, '').match(/^([^:]+):\s*(.+)$/);
    if (!match) continue;
    const field = keyMap[normalizeKey(match[1])];
    if (!field) continue;
    const value = match[2].trim();
    if (!value) continue;
    if (field === 'purchaseDate') {
      const date = toDateTimeLocal(value);
      if (date) parsed.purchaseDate = date;
      continue;
    }
    parsed[field] = value;
  }
  return parsed;
}
