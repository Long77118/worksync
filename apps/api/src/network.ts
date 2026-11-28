import type { Network } from '../../../packages/types';
import { canonicalCidr, matchNetwork, parseAddress } from '../../../packages/shared/network';
import { AppError } from './http';
import type { Env } from './models';
import type { Reader } from './store';
import type { NetworkPolicy } from './models';

export const NETWORK_PATH = 'networkPolicies/workplace';
export { matchNetwork };

export function sourceIp(request: Request, env: Env): string | null {
  let value: string | null;
  if (env.APP_ENV === 'development') value = env.DEV_SOURCE_IP ?? null;
  else {
    const edge = request as Request & { cf?: unknown };
    if (!edge.cf || request.headers.has('CF-Worker') || new URL(request.url).origin !== env.API_ORIGIN
      || !env.API_ORIGIN.startsWith('https://')) return null;
    value = request.headers.get('CF-Connecting-IP');
  }
  if (!value) return null;
  const address = parseAddress(value);
  if (!address || address.toString() === '2a06:98c0:3600::103') return null;
  // Pseudo IPv4 in overwrite mode cannot identify the actual IPv6 workplace network.
  if (env.APP_ENV !== 'development' && address.kind() === 'ipv4' && address.toByteArray()[0] >= 240) return null;
  return address.toString();
}
export function normalizeCidr(input: string, defaultIpv6Prefix: 64 | 128 = 128) {
  const cidr = canonicalCidr(input, defaultIpv6Prefix);
  if (!cidr) throw new AppError(400, 'CIDR', 'Nhập địa chỉ IPv4, IPv6 hoặc CIDR hợp lệ.');
  return cidr;
}
export function requireWorkNetwork(source: string | null, networks: Network[]) {
  const network = matchNetwork(source, networks);
  if (!network) throw new AppError(403, 'NETWORK_REQUIRED', 'Hãy kết nối mạng làm việc đã được duyệt.');
  return network;
}
export const networkPolicy = async (db: Reader) => (await db.get<NetworkPolicy>(NETWORK_PATH))?.networks ?? [];

