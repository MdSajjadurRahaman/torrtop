// Turns what is known about a download into plain words: why it is not faster,
// and what to do about it. engine.facts() collects the facts.
import { speed } from './format.js'

const people = n => `${n} ${n === 1 ? 'person' : 'people'}`
const SOON = 30 // seconds in which it is normal that nothing has happened yet

/**
 * Returns { short, title, tip }. `short` is for the card and is only there when
 * something holds the download back; it must fit in 46 columns.
 */
export function explain (f) {
  switch (f.status) {
    case 'queued': return {
      title: `It is waiting in line. The app does ${f.max === 1 ? '1 download' : `${f.max} downloads`} at the same time.`,
      tip: 'Pause another download to let this one start. One that gets no data for a few minutes gives up its place by itself.'
    }
    case 'checking': return { title: 'Reading the files on disk to see what is already there.', tip: 'Nothing to do. Big downloads take a while.' }
    case 'choosing': return { title: 'It is waiting for you to choose files.', tip: 'Press f to choose them.' }
    case 'paused': return { title: 'You paused it.', tip: 'Press p to go on.' }
    case 'error': return { title: `It stopped: ${f.error ?? 'unknown problem'}`, tip: 'Solve that first, then press p to try again.' }
    case 'done': case 'seeding': return { title: 'It is finished.', tip: 'Press o to see the files.' }
  }
  if (f.down > 0) return moving(f)
  if (!f.connected) return f.found ? noAnswer(f) : nobody(f)

  if (f.status === 'metadata') {
    return {
      short: 'Connected, waiting for the details',
      title: `${people(f.connected)} ${f.connected === 1 ? 'is' : 'are'} connected, but none has sent the details of this torrent yet.`,
      tip: 'Leave it open for a few minutes. A .torrent file for the same download has the details inside.'
    }
  }
  if (!f.useful) {
    return {
      short: 'Nobody connected has the missing parts',
      title: `The ${people(f.connected)} connected ${f.connected === 1 ? 'does' : 'do'} not have the parts you need.`,
      tip: 'Leave it open. It goes on when somebody who has the rest comes along.'
    }
  }
  if (!f.open) {
    return {
      short: 'Waiting for our turn',
      title: `${people(f.useful)} ${f.useful === 1 ? 'has' : 'have'} what you need, but ${f.useful === 1 ? 'is' : 'are'} making you wait for a turn.`,
      tip: 'This is normal when many people want the same thing. Leave it open.'
    }
  }
  return {
    short: 'Connected, but nothing arrives',
    title: 'People who have the parts are connected, but nothing arrives. The reason is not clear.',
    tip: 'Wait a minute. If nothing changes, pause and resume with p to connect again.'
  }
}

function moving (f) {
  // The limit counts for all downloads together.
  if (f.limit >= 0 && f.total >= f.limit * 0.8) {
    return {
      title: f.slow ? `Slow mode holds it back, at ${speed(f.limit)}.` : `Your own speed limit of ${speed(f.limit)} holds it back.`,
      tip: `Press l to ${f.slow ? 'switch it off' : 'change it'}. It counts for all downloads together.`
    }
  }
  return {
    title: `It is moving. The ${f.open === 1 ? 'person' : 'people'} sending to you set${f.open === 1 ? 's' : ''} the speed.`,
    tip: 'Leave it open. It often gets faster when more people are found.'
  }
}

function noAnswer (f) {
  if (f.age < SOON) return early
  return {
    short: 'People found, but none of them answers',
    title: f.found === 1 ? '1 person was found, but does not answer.' : `${people(f.found)} were found, but none of them answers.`,
    tip: 'They may be offline. If this happens with every torrent, a firewall, VPN or network may be blocking it.'
  }
}

const early = {
  short: 'Looking for people',
  title: 'Still looking for people who have this. It only just started.',
  tip: 'Give it a minute.'
}

function nobody (f) {
  if (!f.trackers && f.dht === null) {
    return {
      short: 'No way to find people',
      title: 'This torrent names no tracker that works here, so there is no way to find people.',
      tip: 'Look for another link to the same download, one that has trackers.'
    }
  }
  if (f.age < SOON) return early
  if (f.answered === null && !f.dht) {
    return {
      short: 'No answer from the network',
      title: f.dht === null ? 'No tracker has answered, so nobody can be found.' : 'No tracker or other helper has answered, so nobody can be found.',
      tip: 'Check your internet connection. A firewall, VPN or network can also block torrents.'
    }
  }
  return {
    short: 'Nobody found yet',
    title: 'Nobody who has this has been found yet.',
    tip: 'Old or rare torrents can have nobody left. Leave it open, or look for a newer link.'
  }
}
