import ipaddr from 'ipaddr.js';
import type { Network } from '../types';

export function parseAddress(input: string) {
  if (!/^[0-9A-Fa-f:.]+$/.test(input)) return null;
  const ipv4Part = input.slice(input.lastIndexOf(':') + 1);
  if ((!input.includes(':') || input.includes('.')) && !ipaddr.IPv4.isValidFourPartDecimal(ipv4Part)) return null;
  if (!ipaddr.isValid(input)) return null;
  return ipaddr.process(input);
}

function parseCidr(input: string, defaultIpv6Prefix: 64 | 128) {
  const [host, prefix, extra] = input.split('/');
  const address = parseAddress(host);
  if (extra !== undefined || !address || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return null;
  const bits = address.kind() === 'ipv6' ? 128 : 32;
  const mapped = bits === 32 && host.includes(':');
  const count = prefix === undefined ? (bits === 128 ? defaultIpv6Prefix : bits) : Number(prefix) - (mapped ? 96 : 0);
  return count >= 1 && count <= bits ? { address, count } : null;
}

export function canonicalCidr(input: string, defaultIpv6Prefix: 64 | 128 = 128) {
  const parsed = parseCidr(input, defaultIpv6Prefix);
  if (!parsed) return null;
  const bytes = parsed.address.toByteArray().map((byte, i) => {
    const count = Math.min(8, Math.max(0, parsed.count - i * 8));
    return byte & (0xff << (8 - count));
  });
  return ipaddr.fromByteArray(bytes).toString() + '/' + parsed.count;
}

// A quick update must never remove the other address family or shrink an IPv4 subnet.
export function needsAdditionalRange(previous: string, next: string) {
  return previous.includes(':') !== next.includes(':') ||
    (!previous.includes(':') && !previous.endsWith('/32') && previous !== next);
}

export function replacementNetworkCidr(source: string, existingCidr: string) {
  const address = parseAddress(source);
  if (!address) return null;
  const existing = parseCidr(existingCidr, 128);
  if (existing?.address instanceof ipaddr.IPv4 && address instanceof ipaddr.IPv4 &&
      address.match(existing.address, existing.count)) return existingCidr;
  const prefix = address.kind() === 'ipv4' ? 32 : existing?.address.kind() === 'ipv6' ? existing.count : 64;
  return canonicalCidr(address.toString() + '/' + prefix);
}

export function matchNetwork(ip: string | null, networks: Network[]) {
  const address = ip && parseAddress(ip);
  if (!address) return null;
  return networks.find(network => {
    if (!network.enabled) return false;
    const candidate = parseCidr(network.cidr, 128);
    if (address instanceof ipaddr.IPv4 && candidate?.address instanceof ipaddr.IPv4) return address.match(candidate.address, candidate.count);
    if (address instanceof ipaddr.IPv6 && candidate?.address instanceof ipaddr.IPv6) return address.match(candidate.address, candidate.count);
    return false;
  }) ?? null;
}
