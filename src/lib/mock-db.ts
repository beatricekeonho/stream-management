import { StreamAccount } from '@/types/stream';

const store = globalThis as typeof globalThis & { __streamPanelAccounts?: StreamAccount[] };

export function getMockAccountsDB(seed: StreamAccount[] = []) {
  if (!store.__streamPanelAccounts) store.__streamPanelAccounts = seed;
  return store.__streamPanelAccounts;
}
