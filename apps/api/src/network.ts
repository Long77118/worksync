import ipaddr from 'ipaddr.js';
import type { Network } from '../../../packages/types';
import { AppError } from './http';
import type { Env } from './models';
import type { Reader } from './store';
import type { NetworkPolicy } from './models';

export const NETWORK_PATH = 'networkPolicies/workplace';
function parseAddress(input: string) {
  if (!/^[0-9A-Fa-f:.]+$/.test(input)) return null;
  if (!input.includes(':') && !ipaddr.IPv4.isValidFourPartDecimal(input)) return null;
  if (!ipaddr.isValid(input)) return null;
  return ipaddr.process(input);
}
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
  return address.toString();
}
export function normalizeCidr(input: string, defaultIpv6Prefix: 64 | 128 = 128) {
  const [host, prefix, extra] = input.split('/');
  const address = parseAddress(host);
  const bits = address?.kind() === 'ipv6' ? 128 : 32;
  const count = prefix === undefined ? (bits === 128 ? defaultIpv6Prefix : bits) : Number(prefix);
  if (extra !== undefined || !address || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))
    || count < 1 || count > bits) throw new AppError(400, 'CIDR', 'Nhập địa chỉ IPv4, IPv6 hoặc CIDR hợp lệ.');
  const bytes = address.toByteArray().map((byte, i) => {
    const n = Math.min(8, Math.max(0, count - i * 8));
    return byte & (0xff << (8 - n));
  });
  return ipaddr.fromByteArray(bytes).toString() + '/' + count;
}
export function matchNetwork(ip: string | null, networks: Network[]) {
  if (!ip) return null;
  const address = parseAddress(ip);
  if (!address) return null;
  return networks.find(network => {
    if (!network.enabled) return false;
    const [base, prefix] = network.cidr.split('/');
    const candidate = parseAddress(base);
    const mask = Number(prefix);
    if (address instanceof ipaddr.IPv4 && candidate instanceof ipaddr.IPv4) return address.match(candidate, mask);
    if (address instanceof ipaddr.IPv6 && candidate instanceof ipaddr.IPv6) return address.match(candidate, mask);
    return false;
  }) ?? null;
}
export const networkPolicy = async (db: Reader) => (await db.get<NetworkPolicy>(NETWORK_PATH))?.networks ?? [];

