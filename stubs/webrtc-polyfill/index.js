// WebRTC only matters for exchanging data with browser peers and needs a
// native binary. Leaving these undefined makes WebTorrent skip it cleanly.
export const RTCPeerConnection = undefined
export const RTCSessionDescription = undefined
export const RTCIceCandidate = undefined
export default {}
