export type ServiceType = 'Netflix' | 'Disney+';

export interface StreamDevice {
  id: string;
  name: string;
  type: 'TV' | 'HP' | 'Tablet' | 'Web / PC';
  lastActive: string;
  profileName?: string;
  profileId?: string;
  lastWatched?: string;
  location?: string;
  sessionStartedAt?: string;
  isTrusted: boolean;
  isCurrentDashboard?: boolean;
}

export interface StreamProfile {
  id: string;
  name: string;
  avatar: string;
  pin: string;
  isLocked: boolean;
  isOwner?: boolean;
  lastWatched?: string;
  lastActive?: string;
}

export interface StreamAccount {
  id: string;
  name: string;
  email: string;
  service: ServiceType;
  status: 'Aktif' | 'Perlu tindakan' | 'Expired';
  plan: string;
  daysLeft: number;
  billingDate: string;
  maxUsers?: number;
  accountType?: string;
  encryptedCookies: string;
  autoKick: boolean;
  devices: StreamDevice[];
  profiles: StreamProfile[];
  paymentMethod?: string;
  lastSync?: string;
  notes?: string;
  logs?: AuditLog[];
}

export interface AuditLog {
  id: string;
  action: string;
  detail: string;
  time: string;
}
