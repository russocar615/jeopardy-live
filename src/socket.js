import { io } from 'socket.io-client';

// One connection per page. Host and player screens share the same realtime server.
// Long-polling is used on purpose: it passes through the preview proxy and phone
// tunnels that reject WebSocket upgrades, and Socket.IO still pushes every state
// change immediately.
export const socket = io({
  autoConnect: true,
  reconnection: true,
  reconnectionDelay: 500,
  reconnectionDelayMax: 3000,
  transports: ['polling'],
});
