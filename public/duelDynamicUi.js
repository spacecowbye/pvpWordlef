let stylesInjected = false;

function updateKeyboard(guess, evaluation) {
  let priority = { absent: 1, present: 2, correct: 3 };
  for (let i = 0; i < 5; i++) {
    let letter = guess[i].toUpperCase();
    let tone   = evaluation[i];
    let prev   = keyState.get(letter);
    if (!prev || priority[tone] > priority[prev]) keyState.set(letter, tone);
  }
  keyState.forEach((tone, letter) => {
    let btn = document.querySelector(`[data-key="${letter}"]`);
    if (!btn) return;
    btn.classList.remove('correct', 'present', 'absent');
    btn.classList.add(tone);
  });
}

async function revealRow(row, guess, evaluation) {
  return new Promise(resolve => {
    let done = 0;
    for (let c = 0; c < 5; c++) {
      let tile = getTile(row, c);
      let back = tile.querySelector('.tile-back');
      let tone = evaluation[c];
      setTimeout(() => {
        tile.classList.add('flipping');
        back.textContent = guess[c].toUpperCase();
        setTimeout(() => {
          tile.classList.remove('flipping');
          tile.classList.add('revealed', tone);
          done++;
          if (done === 5) resolve();
        }, 220);
      }, c * 100);
    }
  });
}

// ---------- Opponent reveal ----------
// Animations are serialized so the opponent's reveal never overlaps our own
// reveal (or another opponent reveal) on the same row.
let animationQueue = Promise.resolve();
let pendingAnimations = 0;

function queueAnimation(fn) {
  pendingAnimations++;
  let run = animationQueue.then(fn);
  animationQueue = run.catch(() => {}).then(() => { pendingAnimations--; });
  return run;
}

// True while any reveal (ours or the opponent's) is still playing.
// Key input is ignored during this time so the board can't get out of sync.
function isAnimating() {
  return pendingAnimations > 0;
}

// Lays a colour-only overlay on each tile of `row` (never touches the tile's
// own letter, classes or colours) and plays a flip.
//   'flash'    : row is blank for us -> flip the colours in, hold ~0.5s, vanish.
//   'flipBack' : row already has our letters -> flip the opponent colours over
//                our tiles, then flip back so our own letters and colours return.
function playOpponentRow(row, statuses, mode) {
  const isFlash  = mode === 'flash';
  const duration = isFlash ? 900 : 620;
  const stagger  = isFlash ? 100 : 70;
  const anim     = isFlash ? 'oppFlash' : 'oppFlipBack';

  return new Promise(resolve => {
    let overlays = [];
    for (let c = 0; c < 5; c++) {
      let tile = getTile(row, c);
      if (!tile) continue;
      let ov = document.createElement('div');
      ov.className = `opp-overlay ${statuses[c] || 'absent'}`;
      ov.style.animation = `${anim} ${duration}ms ease-in-out ${c * stagger}ms both`;
      tile.appendChild(ov);
      overlays.push(ov);
    }
    // Timer instead of animationend so the queue can never stall
    // (e.g. if the tab is backgrounded and animations are paused).
    setTimeout(() => {
      overlays.forEach(o => o.remove());
      resolve();
    }, duration + 4 * stagger + 50);
  });
}

function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;

    let style = document.createElement("style");

    style.textContent = `
    /* ---------- Toast ---------- */
    .pvp-toast-container {
        position: fixed;
        top: 10%;
        left: 50%;
        transform: translateX(-50%);
        z-index: 99999;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
    }

    .pvp-toast {
        background: var(--text);
        color: var(--bg);
        font-family: 'Clear Sans', sans-serif;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: .04em;
        text-transform: uppercase;
        padding: 12px 16px;
        border-radius: 4px;
        box-shadow: 0 4px 23px rgba(0, 0, 0, 0.5);
        animation: pvpToastIn .15s ease forwards;
        text-align: center;
    }

    /* ---------- Modern Wordle Minimal Notification ---------- */
    .pvp-overlay {
        position: fixed;
        inset: 0;
        display: flex;
        justify-content: center;
        align-items: center;
        background: rgba(0, 0, 0, 0.82);
        z-index: 99998;
        animation: pvpFade .15s ease;
    }

    .pvp-dialog-minimal {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 32px 24px;
        width: min(340px, 88vw);
        box-shadow: 0 4px 32px rgba(0, 0, 0, 0.6);
        text-align: center;
        font-family: 'Clear Sans', sans-serif;
    }

    .pvp-dialog-text {
        color: var(--text);
        font-size: 14px;
        font-weight: 700;
        line-height: 1.6;
        letter-spacing: 0.02em;
        margin: 0 0 24px 0;
    }

    .pvp-btn-minimal {
        width: 100%;
        height: 44px;
        border-radius: 6px;
        border: none;
        background: var(--text);
        color: var(--bg);
        font-family: 'Clear Sans', sans-serif;
        font-weight: 700;
        font-size: 13px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        cursor: pointer;
        transition: filter 0.15s;
    }

    .pvp-btn-minimal:hover {
        filter: brightness(0.9);
    }

    @keyframes pvpToastIn {
        from { opacity: 0; transform: translateY(10px); }
        to { opacity: 1; transform: none; }
    }

    @keyframes pvpFade {
        from { opacity: 0; }
        to { opacity: 1; }
    }
    `;

    document.head.appendChild(style);
}

function toastContainer() {
    let c = document.getElementById("pvp-toast-container");
    if (c) return c;
    c = document.createElement("div");
    c.id = "pvp-toast-container";
    c.className = "pvp-toast-container";
    document.body.appendChild(c);
    return c;
}

function showToast(message, duration = 2000) {
    injectStyles();

    let toast = document.createElement("div");
    toast.className = `pvp-toast`;
    toast.textContent = message;

    toastContainer().appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translateY(-10px)";
        toast.style.transition = "all .18s ease";
        setTimeout(() => toast.remove(), 180);
    }, duration);
}

function showNotification(message) {
    injectStyles();

    return new Promise(resolve => {
        let overlay = document.createElement("div");
        overlay.className = "pvp-overlay";

        overlay.innerHTML = `
        <div class="pvp-dialog-minimal">
            <p class="pvp-dialog-text">${message}</p>
            <button class="pvp-btn-minimal">OK</button>
        </div>
        `;

        document.body.appendChild(overlay);

        let closeNotification = () => {
            overlay.remove();
            window.removeEventListener("keydown", keyHandler);
            resolve();
        };

        overlay.querySelector(".pvp-btn-minimal").onclick = closeNotification;
        
        overlay.onclick = e => {
            if (e.target === overlay) closeNotification();
        };

        let keyHandler = e => {
            if (e.key === "Escape" || e.key === "Enter") {
                closeNotification();
            }
        };
        window.addEventListener("keydown", keyHandler);
    });
}

function showError(message) {    
    let finalMessage = message 
    return showNotification(finalMessage).then(() => {
        window.location.href = "/"; // Redirects to the homepage
    });
}
