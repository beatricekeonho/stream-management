export interface RentalCode {
  id: string;
  accountId: string;
  profileId: string;
  expiresAt: string | null;
  buyerUsername?: string;
  maxDevices?: number;
  plan?: string;
  duration?: string;
  location?: string;
  device?: string;
  createdAt?: string | null;
  startedAt?: string | null;
}

/** Sisa hari sewa; null berarti tanpa batas. Negatif/0 berarti sudah lewat. */
export const rentalDaysLeft = (expiresAt?: string | null): number | null => {
  if (!expiresAt) return null;
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
};

export const formatRentalDate = (value?: string | null): string =>
  value ? new Date(value).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export type RentalStatus = 'unlimited' | 'expired' | 'soon' | 'active';

export const rentalStatus = (expiresAt?: string | null): RentalStatus => {
  const days = rentalDaysLeft(expiresAt);
  if (days === null) return 'unlimited';
  if (days <= 0) return 'expired';
  if (days <= 3) return 'soon';
  return 'active';
};

export const rentalStatusLabel = (expiresAt?: string | null): string => {
  const days = rentalDaysLeft(expiresAt);
  if (days === null) return 'tanpa batas';
  if (days <= 0) return 'habis';
  return `${days} hari lagi`;
};
