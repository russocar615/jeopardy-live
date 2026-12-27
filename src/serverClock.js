import { useEffect } from 'react';
import { socket } from './socket.js';

// The browser clock can differ from the server clock. We ask the server for its
// time and use the middle of the round trip to estimate the offset, so short
// countdowns (like the 7-second clue pick) end at the right moment.
let offset = 0;
let synced = false;
let inFlight = false;
let started = false;

export function getServerNow() {
  return Date.now() + offset;
}

/** Fallback before the first sync: use the timestamp that came with a state update. */
export function noteServerStateTime(serverNow) {
  if (!synced && Number.isFinite(serverNow)) offset = serverNow - Date.now();
}

function requestSync() {
  if (!socket.connected || inFlight) return;
  inFlight = true;
  const sentAt = Date.now();
  socket.timeout(3000).emit('time:sync', {}, (err, res) => {
    inFlight = false;
    if (err || !Number.isFinite(res?.serverNow)) return;
    const receivedAt = Date.now();
    const rtt = receivedAt - sentAt;
    if (rtt > 5000) return;
    offset = res.serverNow - (sentAt + receivedAt) / 2;
    synced = true;
  });
}

function startSyncLoop() {
  if (started || typeof window === 'undefined') return;
  started = true;
  socket.on('connect', requestSync);
  requestSync();
  window.setInterval(requestSync, 4000);
}

/** Keeps the browser's view of server time accurate. Call once at the screen root. */
export function useServerClockSync() {
  useEffect(() => {
    startSyncLoop();
  }, []);
}
