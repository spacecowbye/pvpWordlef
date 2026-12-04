// Lets tabs of the same browser know whether another tab is already queued
// or in a duel. One player, one tab: a second tab can't start a new match.
//
// Uses BroadcastChannel instead of localStorage because localStorage is
// cleared on every home page load and goes stale when a tab is closed.
(() => {
  const CHANNEL_NAME = 'pvpwordle-presence';
  let busy = false;

  // Answer "ping" from other tabs while this tab is busy.
  // A BroadcastChannel doesn't deliver to the object that sent the message,
  // so a tab never answers its own ping.
  let responder = null;
  try {
    responder = new BroadcastChannel(CHANNEL_NAME);
    responder.onmessage = (e) => {
      if (e.data === 'ping' && busy) responder.postMessage('busy');
    };
  } catch (err) {
    responder = null; // no BroadcastChannel support: never block
  }

  window.tabPresence = {
    setBusy(value) {
      busy = !!value;
    },

    // Resolves true if another tab says it is busy, false otherwise
    // (including when nobody answers within timeoutMs).
    isOtherTabBusy(timeoutMs = 300) {
      return new Promise((resolve) => {
        if (!('BroadcastChannel' in window)) return resolve(false);

        const asker = new BroadcastChannel(CHANNEL_NAME);
        let finished = false;
        const finish = (result) => {
          if (finished) return;
          finished = true;
          asker.close();
          resolve(result);
        };

        asker.onmessage = (e) => {
          if (e.data === 'busy') finish(true);
        };
        asker.postMessage('ping');
        setTimeout(() => finish(false), timeoutMs);
      });
    },
  };
})();
