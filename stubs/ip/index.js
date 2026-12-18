// Only bittorrent-tracker's server, which this app never runs, uses the "ip"
// package, and every published version of it is reported as unsafe. This
// stand-in has the one function that server calls and nothing else.
export function toString (bytes) {
  return Array.from(bytes).join('.')
}
export default { toString }
