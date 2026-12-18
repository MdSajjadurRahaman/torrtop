// WebTorrent makes every web request (web seeds, trackers, metadata links)
// through this package. The addresses come from strangers' torrents, so this
// version refuses to connect to this computer or the local network.
import http from 'node:http'
import https from 'node:https'
import fetch from 'node-fetch'
import { checkHost, safeLookup } from '../../src/network.js'

const agents = {
  'http:': new http.Agent({ lookup: safeLookup }),
  'https:': new https.Agent({ lookup: safeLookup })
}

// node-fetch asks for an agent again on every redirect, so each hop is checked.
export default (url, options) => fetch(url, {
  ...options,
  agent: target => {
    checkHost(target.hostname)
    return agents[target.protocol]
  }
})
