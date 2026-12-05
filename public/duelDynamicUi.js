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

const TILE_FLIP_MS = 500;     // one full flip, matches the tileFlip keyframes
const TILE_STAGGER_MS = 100;  // delay between neighbouring tiles

async function revealRow(row, guess, evaluation) {
  return new Promise(resolve => {
    for (let c = 0; c < 5; c++) {
      let tile = getTile(row, c);
      let inner = tile.querySelector('.tile-inner');
      let back = tile.querySelector('.tile-back');
      let tone = evaluation[c];

      back.textContent = guess[c].toUpperCase();
      inner.style.animationDelay = `${c * TILE_STAGGER_MS}ms`;
      tile.classList.add('flipping'); // starts the single CSS flip

      // colour lands at the midpoint, when the tile is edge-on and hidden
      setTimeout(() => {
        tile.classList.add('revealed', tone);
      }, c * TILE_STAGGER_MS + TILE_FLIP_MS / 2);
    }
    setTimeout(resolve, 4 * TILE_STAGGER_MS + TILE_FLIP_MS + 20);
  });
}

// ---------- Board toast ----------
// Small non-blocking pill that pops up beside the current row, drifts up and
// fades after 1.5s. Keys stay usable.
const BOARD_TOAST_MS = 1500;

function showBoardToast(message, row) {
  injectStyles();
  let container = document.querySelector('.board-container');
  let targetRow = document.getElementById(`row-${row + 1}`);
  if (!container || !targetRow) return;

  // only one toast at a time
  container.querySelectorAll('.board-toast').forEach(t => t.remove());

  let toast = document.createElement('div');
  toast.className = 'board-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  container.appendChild(toast);

  let w = toast.offsetWidth;
  let h = toast.offsetHeight;

  if (window.matchMedia('(max-width: 480px)').matches) {
    // phones: no room on the side, so surface just above the row
    toast.style.left = `${(container.offsetWidth - w) / 2}px`;
    toast.style.top  = `${targetRow.offsetTop - h - 8}px`;
  } else {
    // desktop: left of the board, clear of the player arrow
    toast.style.left = `${-(w + 34)}px`;
    toast.style.top  = `${targetRow.offsetTop + targetRow.offsetHeight / 2 - h / 2}px`;
  }

  // the toast floats over the "you" name card, so fade the card out meanwhile
  let card = document.querySelector('.player-card.you');
  card?.classList.add('under-toast');
  setTimeout(() => {
    toast.remove();
    if (!container.querySelector('.board-toast')) card?.classList.remove('under-toast');
  }, BOARD_TOAST_MS);
}

// ---------- Game modal ----------
// True while a modal is open. Key input is ignored while it is, so typing
// can't leak into the board behind the dialog.
let modalOpen = false;

// Built from the same classes as showNotification (.pvp-overlay,
// .pvp-dialog-minimal, .pvp-dialog-text, .pvp-btn-minimal), so every dialog
// in the game looks the same. Optional extras, used by the result dialog:
//   eyebrow  small monospace label above the title, like the page's status line
//   title    letter-spaced caps headline, like the brand mark
//   answer   the word as five small tiles (green when tone is 'win')
// Without a title it renders exactly like showNotification.
// Resolves when dismissed: button, Enter, Escape, or a click on the backdrop.
function showGameModal({ tone = 'neutral', eyebrow, title, message, answer, buttonText = 'OK' }) {
  injectStyles();
  modalOpen = true;

  return new Promise(resolve => {
    let overlay = document.createElement('div');
    overlay.className = 'pvp-overlay';

    let dialog = document.createElement('div');
    dialog.className = `pvp-dialog-minimal pvp-dialog-${tone}`;
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');

    let add = (tag, className, text) => {
      let el = document.createElement(tag);
      el.className = className;
      if (text) el.textContent = text;
      dialog.appendChild(el);
      return el;
    };

    if (eyebrow) add('p', 'pvp-dialog-eyebrow', eyebrow);
    if (title)   add('h2', 'pvp-dialog-title', title);

    if (answer) {
      let row = add('div', 'pvp-answer');
      row.setAttribute('role', 'img');
      row.setAttribute('aria-label', `The word was ${answer.toUpperCase()}`);
      [...answer].forEach((letter, i) => {
        let tile = document.createElement('span');
        tile.className = 'pvp-answer-tile';
        tile.textContent = letter;
        tile.style.animationDelay = `${120 + i * 60}ms`;
        row.appendChild(tile);
      });
    }

    add('p', title ? 'pvp-dialog-sub' : 'pvp-dialog-text', message);

    let button = add('button', 'pvp-btn-minimal', buttonText);
    button.type = 'button';

    let close = () => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      modalOpen = false;
      resolve();
    };

    // Capture phase on document runs before the page's own key handler,
    // so the Enter that dismisses the modal can't also submit a guess.
    let onKey = (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };

    button.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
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

    /* ---------- Board toast ---------- */
    .board-toast {
        position: absolute;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        background: var(--text);
        color: var(--bg);
        border-radius: 8px;
        font-family: 'Clear Sans', sans-serif;
        font-size: 14px;
        font-weight: 700;
        white-space: nowrap;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
        pointer-events: none;
        z-index: 20;
        transform-origin: bottom center;
        animation: boardToastShow 1.5s cubic-bezier(.2, .8, .3, 1) forwards;
    }

    /* pops up, settles, holds, then drifts up and fades over 1.5s total */
    @keyframes boardToastShow {
        0%   { opacity: 0; transform: translateY(12px) scale(.7); }
        12%  { opacity: 1; transform: translateY(-3px) scale(1.04); }
        18%  { opacity: 1; transform: translateY(0) scale(1); }
        70%  { opacity: 1; transform: translateY(-6px) scale(1); }
        100% { opacity: 0; transform: translateY(-18px) scale(1); }
    }

    @media (prefers-reduced-motion: reduce) {
        .board-toast { animation: none; opacity: 1; }
    }

    /* ---------- Result dialog ---------- */
    /* Extends .pvp-dialog-minimal; borrows the page's own type styles. */
    .pvp-dialog-eyebrow {               /* like #status and .meta */
        margin: 0 0 12px;
        color: var(--muted);
        font-family: monospace;
        font-size: 11px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
    }

    .pvp-dialog-title {                 /* like .brand */
        margin: 0 0 18px;
        color: var(--text);
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 2px;
        text-transform: uppercase;
    }
    .pvp-dialog-win .pvp-dialog-title { color: #8cc084; }

    .pvp-dialog-sub {
        margin: 0 0 24px;
        color: var(--muted);
        font-size: 13px;
        line-height: 1.6;
        letter-spacing: 0.02em;
    }

    .pvp-answer {
        display: flex;
        justify-content: center;
        gap: 5px;
        margin: 0 0 18px;
    }

    .pvp-answer-tile {                  /* a tiny revealed board tile */
        width: 34px;
        height: 34px;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 4px;
        background: var(--gray);
        color: #fff;
        font-size: 17px;
        font-weight: 700;
        text-transform: uppercase;
        animation: pvpTilePop .32s cubic-bezier(.34, 1.56, .64, 1) both;
    }
    .pvp-dialog-win .pvp-answer-tile { background: var(--green); }

    @keyframes pvpTilePop {
        from { opacity: 0; transform: scale(.6); }
        to   { opacity: 1; transform: none; }
    }

    .pvp-btn-minimal:focus-visible {
        outline: 2px solid rgba(244, 240, 234, 0.35);
        outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
        .pvp-answer-tile { animation: none; }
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
