import dgram from 'node:dgram'
import dns from 'node:dns'
import net from 'node:net'
import os from 'node:os'

const local = new net.BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 3]
  // 198.18.0.0/15 is left out: some VPN apps answer every name with it.
]) local.addSubnet(ip, bits, 'ipv4')
for (const [ip, bits] of [
  ['::', 96], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
]) local.addSubnet(ip, bits, 'ipv6')

// Some IPv6 addresses carry an IPv4 one that the traffic really goes to:
// ::ffff:a.b.c.d (mapped), 64:ff9b::a.b.c.d (NAT64) and 2002:ab:cd:: (6to4).
function innerIPv4 (ip) {
  const [left, right] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::')
    .map(part => part ? part.split(':').map(word => parseInt(word, 16)) : [])
  const words = right ? [...left, ...Array(8 - left.length - right.length).fill(0), ...right] : left
  const start = words.slice(0, 6).map(word => word.toString(16)).join(':')
  let pair
  if (start === '0:0:0:0:0:ffff' || start === '64:ff9b:0:0:0:0') pair = words.slice(6)
  else if (words[0] === 0x2002) pair = words.slice(1, 3)
  return pair?.flatMap(word => [word >> 8, word & 255]).join('.')
}

/** True for addresses of this computer or of devices on its own network. */
export function isLocal (address) {
  const ip = address.replace(/^\[|\]$/g, '').split('%')[0]
  const family = net.isIP(ip)
  if (!family) return false
  if (family === 6) {
    const inner = innerIPv4(ip)
    if (inner && isLocal(inner)) return true
  }
  if (local.check(ip, `ipv${family}`)) return true
  if (family === 4) return false
  // With IPv6, devices at home have public addresses that share our prefix.
  const home = new net.BlockList()
  for (const a of Object.values(os.networkInterfaces()).flat()) {
    if (a.family === 'IPv6' && !a.internal) home.addSubnet(a.address.split('%')[0], 64, 'ipv6')
  }
  return home.check(ip, 'ipv6')
}

const refusal = host => Object.assign(new Error(`Refused to contact a local address: ${host}`), { code: 'ELOCAL' })

/** Throws when a host is written directly as a local address. */
export function checkHost (host) {
  if (isLocal(host)) throw refusal(host)
}

/** Like dns.lookup, but fails when a name leads to a local address. */
export function safeLookup (host, options, callback) {
  if (typeof options === 'function') [options, callback] = [{}, options]
  dns.lookup(host, options, (err, address, family) => {
    if (err) return callback(err)
    const found = Array.isArray(address) ? address.map(a => a.address) : [address]
    if (found.some(isLocal)) return callback(refusal(host))
    callback(null, address, family)
  })
}

/**
 * Drops tracker addresses that point straight at a local address. The address
 * must be read exactly as bittorrent-tracker's parseUrl reads it, including its
 * case-sensitive "udp:". Otherwise a crafted one could name a public host here
 * and a local one there.
 */
export function publicTrackers (urls) {
  return urls.filter(url => {
    try { return !isLocal(new URL(url.replace(/^udp:/, 'http:')).hostname) } catch { return false }
  })
}

// UDP trackers given by name are resolved inside dgram. Plain addresses pass
// through, because finding peers and the router at home relies on them.
const createSocket = dgram.createSocket
export function guardUdp () {
  dgram.createSocket = (options, listener) => createSocket({
    lookup: (host, opts, cb) => (net.isIP(host) ? dns.lookup : safeLookup)(host, opts, cb),
    ...(typeof options === 'string' ? { type: options } : options)
  }, listener)
}
