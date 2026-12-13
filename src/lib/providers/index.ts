import { ServiceType } from '@/types/stream';
import { NetflixCookieService } from './netflix';
import { DisneyCookieService } from './disney';

export function createProvider(service: ServiceType, cookies: string) {
  const providers = { Netflix: NetflixCookieService, 'Disney+': DisneyCookieService };
  return new providers[service](cookies);
}
