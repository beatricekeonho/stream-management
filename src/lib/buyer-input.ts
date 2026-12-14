export interface ParsedBuyerInput {
  buyer?: string;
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
  'username buyer': 'buyer',
  'username': 'buyer',
  'buyer': 'buyer',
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

const monthMap: Record<string, number> = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11,
  des: 12, desember: 12, dec: 12, december: 12,
};

const toDateTimeLocal = (value: string): string | undefined => {
  const text = value.normalize('NFKC').trim().toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s*([/.-])\s*/g, '$1');
  const now = new Date();
  let day = 0;
  let month = 0;
  let year = 0;
  let match: RegExpMatchArray | null;
  if ((match = text.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/))) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
  } else if ((match = text.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/))) {
    day = Number(match[1]); month = Number(match[2]); year = match[3] ? Number(match[3]) : now.getFullYear();
    if (year < 100) year += 2000;
  } else if ((match = text.match(/^(\d{1,2})\s+([a-z]+)\.?\s*(\d{2,4})?$/))) {
    day = Number(match[1]); month = monthMap[match[2]] || 0; year = match[3] ? Number(match[3]) : now.getFullYear();
    if (year < 100) year += 2000;
  } else {
    return undefined;
  }
  if (!day || !month || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(year, month - 1, day, now.getHours(), now.getMinutes());
  if (Number.isNaN(date.getTime()) || date.getMonth() !== month - 1) return undefined;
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
