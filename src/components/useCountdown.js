import { useEffect, useState } from 'react';
import { getServerNow, noteServerStateTime } from '../serverClock.js';

/**
 * Counts the whole seconds left until a server timestamp. Server timers and a
 * synced server clock drive the display, so client clock skew does not change
 * when the countdown ends.
 */
export default function useCountdown(endsAt, serverNow) {
  noteServerStateTime(serverNow);

  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (!endsAt) {
      setRemaining(0);
      return undefined;
    }
    const tick = () => {
      const msLeft = Math.max(0, endsAt - getServerNow());
      setRemaining(Math.ceil(msLeft / 1000));
    };
    tick();
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [endsAt]);

  return remaining;
}
