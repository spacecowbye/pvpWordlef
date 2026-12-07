// Multiplayer room page (/room/:code). Linked from room.html.
//
// Lobby: share the link, pick a name, the host starts the round.
// Round: your own board with the usual flips; everyone else is only an arrow beside
// it, in their colour (no names, letters or colours). Your name is top right.
// Results: placements and everyone's colour grid; the host can start another round.
//
// The server (src/sockets/partySockets.js) sends the whole room state after every
// change as party:anon:STATE. Your own guesses are answered on the emit's ack.
// Board helpers (revealRow, queueAnimation, showBoardToast, showToast, showGameModal,
// showError, updateKeyboard, injectStyles) come from duelDynamicUi.js.

const ROOM_CODE = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '').toUpperCase();
// Your seat's secret, per tab (sessionStorage): a reload keeps the seat, and a
// second tab of the same browser joins as another player.
const SEAT_KEY = `pvpwordle-seat:${ROOM_CODE}`;
const NAME_KEY = 'pvpwordle-name'; // remembered between rooms
const ACK_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 6;

// used by duelDynamicUi.js
let keyState = new Map();
function getTile(row, col) {
  return document.getElementById(`tile-${row + 1}-${col + 1}`);
}

let me = null;           // { id, token } once joined
let room = null;         // last state from the server
let shownRound = 0;      // round whose board is on screen
let resultsRound = 0;    // round whose results have been shown
let fatal = false;       // the page is done (bad room, taken over): stop reconnecting

let currentRow = 0;
let currentGuess = '';
let lastSubmittedGuess = '';
let waitingForServer = false;
let solved = false;
let outOfAttempts = false;
let connectionLost = true; // until the first join answer
let resumePending = false; // board redraw queued behind animations

const $ = (id) => document.getElementById(id);
const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};
function setStatus(msg) { $('status').textContent = msg; }

// ---------- Board ----------

(function buildBoard() {
  const board = $('game-board');
  for (let r = 1; r <= MAX_ATTEMPTS; r++) {
    const row = document.createElement('div');
    row.className = 'board-row';
    row.id = `row-${r}`;
    row.setAttribute('role', 'row');
    for (let c = 1; c <= 5; c++) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.id = `tile-${r}-${c}`;
      tile.setAttribute('role', 'gridcell');
      tile.innerHTML = '<div class="tile-inner"><div class="tile-face"></div><div class="tile-back"></div></div>';
      row.appendChild(tile);
    }
    board.appendChild(row);
  }
})();

function resetBoard() {
  for (let r = 0; r < MAX_ATTEMPTS; r++) {
    for (let c = 0; c < 5; c++) {
      const tile = getTile(r, c);
      tile.classList.remove('has-letter', 'flipping', 'revealed', 'correct', 'present', 'absent', 'shake');
      tile.querySelector('.tile-face').textContent = '';
      tile.querySelector('.tile-back').textContent = '';
    }
  }
  keyState.clear();
  document.querySelectorAll('[data-key]').forEach(k => k.classList.remove('correct', 'present', 'absent'));
}

function paintCurrentRow() {
  if (currentRow >= MAX_ATTEMPTS) return;
  for (let c = 0; c < 5; c++) {
    const tile = getTile(currentRow, c);
    const letter = currentGuess[c] || '';
    tile.querySelector('.tile-face').textContent = letter.toUpperCase();
    tile.classList.toggle('has-letter', !!letter);
  }
}

function paintRevealedRow(row, letters) {
  for (let c = 0; c < 5; c++) {
    const tile = getTile(row, c);
    tile.querySelector('.tile-back').textContent = letters[c].letter.toUpperCase();
    tile.classList.add('revealed', letters[c].status);
  }
}

function shakeCurrentRow() {
  for (let c = 0; c < 5; c++) {
    const tile = getTile(currentRow, c);
    if (!tile) return;
    tile.classList.remove('shake');
    void tile.offsetWidth;
    tile.classList.add('shake');
    tile.addEventListener('animationend', () => tile.classList.remove('shake'), { once: true });
  }
}

// Fresh board for a new round
function enterRound(round) {
  resetBoard();
  shownRound = round;
  currentRow = 0;
  currentGuess = '';
  lastSubmittedGuess = '';
  waitingForServer = false;
  solved = false;
  outOfAttempts = false;
  setStatus(`Attempt 1 of ${MAX_ATTEMPTS}`);
}

// Our board from the server in one go, after a reload or reconnect.
// sameRound: the board on screen was already this round's (a reconnect, not a new round)
function restoreBoard({ rows }, sameRound) {
  // a guess sent on a dead socket never arrived: put it back to press Enter again
  const guessLost = sameRound && waitingForServer && lastSubmittedGuess && rows.length === currentRow;
  const keepGuess = guessLost ? lastSubmittedGuess : (sameRound ? currentGuess : '');

  resetBoard();
  rows.forEach((letters, row) => {
    paintRevealedRow(row, letters);
    updateKeyboard(letters.map(l => l.letter).join(''), letters.map(l => l.status));
  });
  const last = rows[rows.length - 1];
  solved = !!last && last.every(l => l.status === 'correct');
  currentRow = rows.length;
  outOfAttempts = !solved && currentRow >= MAX_ATTEMPTS;
  waitingForServer = false;
  lastSubmittedGuess = '';
  currentGuess = solved || outOfAttempts ? '' : keepGuess;
  paintCurrentRow();
}

// ---------- Clock (the server ends the round; this only shows it) ----------

const LOW_TIME_MS = 60_000;
let clockDeadline = null;
let clockInterval = null;

function formatClock(ms) {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
function renderClock() {
  const el = $('match-clock');
  const left = clockDeadline === null ? 0 : clockDeadline - Date.now();
  el.textContent = formatClock(left);
  el.classList.toggle('low', clockDeadline !== null && left <= LOW_TIME_MS);
}
function startClock(remainingMs) {
  clockDeadline = Date.now() + remainingMs;
  $('match-clock').classList.add('running');
  if (!clockInterval) clockInterval = setInterval(renderClock, 250);
  renderClock();
}
function stopClock(showZero) {
  clearInterval(clockInterval);
  clockInterval = null;
  $('match-clock').classList.remove('running');
  if (showZero) { clockDeadline = Date.now(); renderClock(); }
}

// ---------- Arrows ----------

function arrowTop(rowIndex, compact) {
  const row = $(`row-${rowIndex + 1}`);
  return row.offsetTop + row.offsetHeight / 2 - (compact ? 6 : 8);
}

// Which side of the board each other player's arrow is on. Yours is always on the
// left. The others alternate right, left, right, left, right in join order, so one
// opponent sits opposite you like in a duel, and five split 3 right / 2 left
// (3 a side, counting yours).
function sideOf(p) {
  const others = room.players.filter(q => q.id !== me?.id);
  return others.findIndex(q => q.id === p.id) % 2 === 0 ? 'right' : 'left';
}

// Every player's arrow, in their own colour. Arrows on the same row and side sit
// side by side, further out from the board: yours closest on the left.
function syncArrows() {
  if (!room) return;
  const container = document.querySelector('.board-container');
  const compact = matchMedia('(max-width: 480px)').matches;
  const base = compact ? 18 : 24;
  const step = compact ? 9 : 13;
  const playing = room.status === 'playing';
  const slots = new Map(); // "left:2" -> arrows already on that side of row 2

  const place = (arrow, side, row) => {
    const key = `${side}:${row}`;
    const slot = slots.get(key) || 0;
    slots.set(key, slot + 1);
    arrow.style[side] = `-${base + slot * step}px`;
    arrow.style.transform = `translateY(${arrowTop(row, compact)}px)`;
    arrow.classList.remove('hidden');
  };

  // yours
  const own = $('player-arrow');
  const mine = room.players.find(p => p.id === me?.id);
  if (mine) own.style.setProperty('--c', mine.color);
  if (playing && !solved && currentRow < MAX_ATTEMPTS) place(own, 'left', currentRow);
  else own.classList.add('hidden');

  // everyone else
  const keep = new Set();
  for (const p of room.players) {
    if (p.id === me?.id) continue;
    keep.add(p.id);
    const side = sideOf(p);
    let arrow = container.querySelector(`.opp-arrow[data-id="${CSS.escape(p.id)}"]`);
    if (!arrow) {
      arrow = document.createElement('div');
      arrow.className = 'row-arrow opp-arrow hidden';
      arrow.dataset.id = p.id;
      arrow.setAttribute('aria-hidden', 'true');
      container.appendChild(arrow);
    }
    // a side change (someone earlier in the order left) starts from a clean position
    if (arrow.dataset.side !== side) {
      arrow.dataset.side = side;
      arrow.classList.toggle('points-right', side === 'left');
      arrow.classList.toggle('points-left', side === 'right');
      arrow.style.left = arrow.style.right = '';
    }
    arrow.style.setProperty('--c', p.color);
    arrow.title = p.name;
    arrow.classList.toggle('away', !p.connected);
    if (playing && !p.left && !p.done) place(arrow, side, p.row);
    else arrow.classList.add('hidden');
  }
  container.querySelectorAll('.opp-arrow').forEach(a => { if (!keep.has(a.dataset.id)) a.remove(); });
}
window.addEventListener('resize', syncArrows);

// ---------- Lobby ----------

function renderLobby() {
  $('lobby-code').textContent = room.code;
  $('room-meta').textContent = `Room ${room.code}`;
  $('share-link').value = `${location.origin}/room/${room.code}`;

  const mine = room.players.find(p => p.id === me?.id);
  const nameInput = $('name-input');
  if (mine && document.activeElement !== nameInput) nameInput.value = mine.name;

  const list = $('lobby-list');
  list.replaceChildren(...room.players.map(p => {
    const li = document.createElement('li');
    li.classList.toggle('away', !p.connected);
    li.style.setProperty('--c', p.color); // name and arrow in the player's colour
    const tip = document.createElement('span');
    tip.className = 'tip points-right';
    const name = document.createElement('span');
    name.className = 'lp-name';
    name.textContent = p.name;
    li.append(tip, name);
    const tag = (text, cls) => {
      const t = document.createElement('span');
      t.className = `tag ${cls}`;
      t.textContent = text;
      li.appendChild(t);
    };
    if (p.id === room.host_id) tag('Host', 'host');
    if (p.id === me?.id) tag('You', 'you');
    if (!p.connected) tag('Away', 'away');
    return li;
  }));
  $('player-count').textContent = `${room.players.length}/${room.max_players}`;

  const isHost = room.host_id === me?.id;
  const ready = room.players.filter(p => p.connected).length;
  const startBtn = $('start-btn');
  startBtn.hidden = !isHost;
  startBtn.disabled = ready < room.min_players;
  const host = room.players.find(p => p.id === room.host_id);
  $('lobby-wait').textContent = isHost
    ? (ready < room.min_players ? 'Waiting for at least one more player…' : '')
    : `Waiting for ${host?.name ?? 'the host'} to start…`;
}

function saveName() {
  const input = $('name-input');
  const name = input.value.trim();
  const mine = room?.players.find(p => p.id === me?.id);
  if (!mine || room.status !== 'lobby') return;
  if (!name) { input.value = mine.name; $('name-error').textContent = ''; return; }
  if (name === mine.name) { $('name-error').textContent = ''; return; }
  socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:SET_NAME', { name }, (err, res) => {
    if (err) return;
    if (res?.ok) {
      $('name-error').textContent = '';
      localStorage.setItem(NAME_KEY, res.name);
      if (document.activeElement !== input) input.value = res.name;
      return;
    }
    const text = { TAKEN: 'Someone here already has that name.', EMPTY: 'Pick a name.', TOO_FAST: '' };
    $('name-error').textContent = text[res?.error] ?? "Couldn't change your name.";
  });
}
$('name-input').addEventListener('change', saveName);
$('name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } // blur fires change
});

$('copy-link').addEventListener('click', async () => {
  const link = $('share-link').value;
  // phones: the share sheet; elsewhere the clipboard
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: 'pvpWordle', text: 'Race me to the word', url: link }); return; }
    catch (err) { if (err?.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(link);
    showToast('Link copied', 1500);
  } catch {
    $('share-link').select(); // let them copy it by hand
  }
});

$('start-btn').addEventListener('click', () => {
  $('start-btn').disabled = true;
  socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:START', {}, (err, res) => {
    if (!err && res?.ok) return; // STATE brings the round
    if (room?.status === 'lobby') renderLobby();
    const text = { NOT_ENOUGH_PLAYERS: 'Need at least two players', NOT_HOST: 'Only the host can start' };
    showToast(err ? 'No answer from the server' : (text[res?.error] ?? "Couldn't start"), 2000);
  });
});

function leaveRoom() {
  fatal = true;
  sessionStorage.removeItem(SEAT_KEY);
  const goHome = () => { window.location.href = '/'; };
  if (!socket.connected) return goHome();
  socket.timeout(1500).emit('party:anon:LEAVE', {}, goHome);
}
$('leave-btn').addEventListener('click', leaveRoom);

// ---------- Views ----------

function showView(view) {
  $('lobby').hidden = view !== 'lobby';
  $('game-content').hidden = view !== 'game';
}

// Top right: your name in your colour, the same colour as your arrow everywhere
function renderYouBadge() {
  const mine = room.players.find(p => p.id === me?.id);
  const badge = $('you-badge');
  badge.hidden = !mine;
  if (!mine) return;
  badge.style.setProperty('--c', mine.color);
  $('you-badge-name').textContent = mine.name;
  badge.title = `You: ${mine.name}`;
}

// Everything the page shows comes from here: the join answer and every STATE
function applyState(next, board) {
  const prev = room;
  room = next;
  renderYouBadge();

  if (next.status === 'lobby') {
    closeResults();
    stopClock(false);
    showView('lobby');
    renderLobby();
    return;
  }

  // playing or finished
  showView('game');
  $('room-meta').textContent = `Room ${next.code}`;
  if (board) {
    // our board from the server, drawn after any animation still playing.
    // shownRound moves now, so a STATE arriving meanwhile doesn't start a fresh round.
    const sameRound = board.round === shownRound;
    shownRound = board.round;
    resumePending = true;
    queueAnimation(async () => { restoreBoard(board, sameRound); syncArrows(); })
      .finally(() => { resumePending = false; });
  } else if (next.round !== shownRound) {
    enterRound(next.round);
    showToast('Go!', 1200);
  }

  if (next.status === 'playing') {
    startClock(next.remaining_ms);
    setEmotesEnabled(true);
  } else {
    stopClock(next.result?.reason === 'timeout');
    setEmotesEnabled(false);
  }

  syncArrows();
  announceSolves(prev, next);

  if (next.status === 'finished') {
    if (resultsRound !== next.round) {
      resultsRound = next.round;
      // after our own last reveal, if it's still playing
      queueAnimation(async () => { if (room.status === 'finished' && room.round === next.round) showResults(); });
    } else {
      renderResultsActions(); // e.g. the host changed while the results are open
    }
  }
}

// "Bob solved it · 2nd" when someone else solves during the round
function announceSolves(prev, next) {
  if (!prev || prev.round !== next.round || prev.status !== 'playing') return;
  for (const p of next.players) {
    if (p.id === me?.id || !p.solved_place) continue;
    const before = prev.players.find(q => q.id === p.id);
    if (before && !before.solved_place) showToast(`${p.name} solved it · ${ordinal(p.solved_place)}`, 2200);
  }
}

// ---------- Guessing ----------

function addLetter(letter) {
  if (currentGuess.length >= 5 || waitingForServer) return;
  currentGuess += letter.toLowerCase();
  paintCurrentRow();
}
function deleteLetter() {
  if (!currentGuess.length || waitingForServer) return;
  currentGuess = currentGuess.slice(0, -1);
  paintCurrentRow();
}

const INVALID_GUESS_TEXT = {
  NOT_A_WORD: 'Not a valid word',
  NO_ATTEMPTS_LEFT: 'No attempts left',
  TIME_UP: "Time's up",
  NOT_PLAYING: 'The round is over',
};

function submitGuess() {
  if (waitingForServer) return;
  if (currentGuess.length !== 5) {
    setStatus('Not enough letters.');
    shakeCurrentRow();
    showBoardToast('Not enough letters', currentRow);
    return;
  }
  const guess = currentGuess;
  const round = shownRound;
  lastSubmittedGuess = guess;
  currentGuess = ''; // the letters stay on screen until the reveal
  waitingForServer = true;

  socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:SUBMIT_GUESS', { guess }, (err, res) => {
    if (round !== shownRound || !waitingForServer) return; // a redraw already settled it
    // No answer, or this socket lost its seat: reconnect. The join answer redraws
    // the board, with this guess on it if the server got it, or put back if not.
    if (err || res?.error === 'NOT_IN_ROOM') { forceReconnect(); return; }
    if (!res?.ok) {
      currentGuess = lastSubmittedGuess;
      paintCurrentRow();
      waitingForServer = false;
      shakeCurrentRow();
      showBoardToast(INVALID_GUESS_TEXT[res?.error] || INVALID_GUESS_TEXT.NOT_A_WORD, currentRow);
      return;
    }
    onGuessResult(res.row, res.letters);
  });
}

async function onGuessResult(row, letters) {
  const guess = letters.map(l => l.letter).join('');
  const evaluation = letters.map(l => l.status);
  await queueAnimation(() => revealRow(row, guess, evaluation));
  updateKeyboard(guess, evaluation);
  currentRow = row + 1;
  lastSubmittedGuess = '';
  waitingForServer = false;

  if (evaluation.every(e => e === 'correct')) {
    solved = true;
    setStatus('Solved! Waiting for the others...');
  } else if (currentRow >= MAX_ATTEMPTS) {
    outOfAttempts = true;
    setStatus('Out of attempts. Waiting for the others...');
    if (room?.status === 'playing') showToast('Out of guesses. Waiting for the others', 2500);
  } else {
    setStatus(`Attempt ${currentRow + 1} of ${MAX_ATTEMPTS}`);
  }
  syncArrows();
}

function handleKey(key) {
  if (room?.status !== 'playing' || solved || outOfAttempts || connectionLost || resumePending || modalOpen) return;
  const k = key.toUpperCase();
  if (k === 'ENTER') { submitGuess(); return; }
  if (k === 'BACKSPACE') { deleteLetter(); return; }
  if (/^[A-Z]$/.test(k)) addLetter(k);
}

document.getElementById('keyboard').addEventListener('click', e => {
  const key = e.target.closest('[data-key]')?.dataset.key;
  if (key) handleKey(key);
});

document.addEventListener('keydown', e => {
  // lobby, results dialog: leave Enter and friends to the focused input or button
  if ($('game-content').hidden || room?.status !== 'playing') return;
  if (e.target.closest?.('input, textarea')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key === 'Backspace' ? 'BACKSPACE'
            : e.key === 'Enter'     ? 'ENTER'
            : e.key.length === 1    ? e.key.toUpperCase()
            : null;
  if (key && (/^[A-Z]$/.test(key) || key === 'ENTER' || key === 'BACKSPACE')) {
    e.preventDefault();
    handleKey(key);
  }
});

// iOS Safari ignores user-scalable=no, so stop pinch and double-tap zoom here
['gesturestart', 'gesturechange', 'gestureend'].forEach(type =>
  document.addEventListener(type, e => e.preventDefault(), { passive: false }));
let lastTouchEnd = 0;
document.addEventListener('touchend', e => {
  if (e.target.closest('button, a, input')) return;
  const now = Date.now();
  if (now - lastTouchEnd < 350) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener('touchmove', e => {
  if (e.touches.length > 1) e.preventDefault();
}, { passive: false });

// ---------- Emotes ----------
// ids must match ALLOWED_EMOTES in src/utils/emotes.js
const TAUNTS = [
  { id: 'slow',   kind: 'phrase', text: 'Too slow' },
  { id: 'lucky',  kind: 'phrase', text: 'So lucky' },
  { id: 'nice',   kind: 'phrase', text: 'Nice try' },
  { id: 'easy',   kind: 'phrase', text: 'Easy' },
  { id: 'laugh',  kind: 'emoji',  text: '😂', label: 'Laugh' },
  { id: 'yawn',   kind: 'emoji',  text: '🥱', label: 'Yawn' },
  { id: 'turtle', kind: 'emoji',  text: '🐢', label: 'Turtle' },
  { id: 'clown',  kind: 'emoji',  text: '🤡', label: 'Clown' },
];
const EMOTE_COOLDOWN_MS = 1000;
const tauntPanel = $('taunts');

TAUNTS.forEach(({ id, kind, text, label }) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `taunt-btn ${kind}`;
  btn.dataset.emote = id;
  btn.textContent = text;
  if (label) { btn.title = label; btn.setAttribute('aria-label', label); }
  btn.disabled = true;
  tauntPanel.querySelector(kind === 'phrase' ? '.phrases' : '.emojis').appendChild(btn);
});

function setEmotesEnabled(on) {
  tauntPanel.querySelectorAll('.taunt-btn').forEach(b => { b.disabled = !on; });
}

// A taunt pops up just above the sender's arrow (where it is, or was last), growing
// away from the board so it doesn't cover the tiles
function popEmote(arrow, id) {
  const taunt = TAUNTS.find(t => t.id === id);
  const container = document.querySelector('.board-container');
  if (!taunt || !arrow || !container) return;
  const box = container.getBoundingClientRect();
  const at = arrow.getBoundingClientRect();
  const pop = document.createElement('span');
  pop.className = `emote-pop ${taunt.kind}`;
  pop.setAttribute('aria-hidden', 'true');
  pop.textContent = taunt.text;
  // text taunts are a bubble in the sender's colour, the same as their arrow and name
  pop.style.setProperty('--c', getComputedStyle(arrow).getPropertyValue('--c').trim() || '#538d4e');
  pop.style.bottom = `${box.bottom - at.top + 2}px`;
  if (arrow.classList.contains('points-right')) pop.style.right = `${box.right - at.right}px`; // left side
  else pop.style.left = `${at.left - box.left}px`;                                           // right side
  container.appendChild(pop);
  setTimeout(() => pop.remove(), 1900);
}

let emoteCooling = false;
tauntPanel.addEventListener('click', e => {
  const btn = e.target.closest('[data-emote]');
  if (!btn) return;
  btn.blur();
  if (btn.disabled || emoteCooling || room?.status !== 'playing') return;
  socket.emit('party:anon:EMOTE', { emote: btn.dataset.emote });
  popEmote($('player-arrow'), btn.dataset.emote);
  emoteCooling = true;
  tauntPanel.classList.add('cooling');
  setTimeout(() => { emoteCooling = false; tauntPanel.classList.remove('cooling'); }, EMOTE_COOLDOWN_MS);
});

// ---------- Results ----------

let resultsOverlay = null;

function closeResults() {
  resultsOverlay?.remove();
  resultsOverlay = null;
}

function showResults() {
  injectStyles();
  closeResults();
  const { result, players } = room;
  const byId = new Map(players.map(p => [p.id, p]));
  const mine = byId.get(me?.id);
  const place = mine?.solved_place;
  const tone = place === 1 ? 'win' : place ? 'neutral' : 'lose';

  const overlay = document.createElement('div');
  overlay.className = 'pvp-overlay';
  const dialog = document.createElement('div');
  dialog.className = `pvp-dialog-minimal results-dialog pvp-dialog-${tone}`;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Round results');

  const add = (parent, tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.appendChild(el);
    return el;
  };

  add(dialog, 'p', 'pvp-dialog-eyebrow',
    result.reason === 'timeout' ? "Time's up" : `Round ${room.round} over`);
  add(dialog, 'h2', 'pvp-dialog-title',
    place === 1 ? 'You won' : place ? `You came ${ordinal(place)}` : "You didn't solve it");

  if (result.answer) {
    const row = add(dialog, 'div', 'pvp-answer');
    row.setAttribute('role', 'img');
    row.setAttribute('aria-label', `The word was ${result.answer.toUpperCase()}`);
    [...result.answer].forEach((letter, i) => {
      const tile = add(row, 'span', 'pvp-answer-tile', letter);
      tile.style.animationDelay = `${120 + i * 60}ms`;
    });
  }

  const list = add(dialog, 'ol', 'standings');
  list.setAttribute('aria-label', 'Standings');
  for (const s of result.standings) {
    const p = byId.get(s.id);
    if (!p) continue;
    const li = add(list, 'li', [s.place === 1 ? 'first' : '', s.id === me?.id ? 'me' : ''].join(' ').trim());
    add(li, 'span', 'place', s.place ? ordinal(s.place) : '—');
    const who = add(li, 'div', 'who');
    const nameLine = add(who, 'div', 'who-name');
    nameLine.style.setProperty('--c', p.color);
    add(nameLine, 'span', 'tip points-right');
    add(nameLine, 'span', '', s.id === me?.id ? `${p.name} (you)` : p.name);
    add(who, 'span', 'who-sub',
      s.place ? `${s.guesses} ${s.guesses === 1 ? 'guess' : 'guesses'}`
      : p.left ? 'Left' : s.guesses >= MAX_ATTEMPTS ? 'Out of guesses' : `${s.guesses}/${MAX_ATTEMPTS}, unsolved`);
    const grid = add(li, 'div', 'mini-grid');
    grid.setAttribute('aria-hidden', 'true');
    s.grid.forEach(row => row.forEach(status => add(grid, 'i', status)));
  }

  add(dialog, 'div', 'results-actions').id = 'results-actions';
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  resultsOverlay = overlay;
  renderResultsActions();
  setStatus(place ? `You came ${ordinal(place)}` : "Round over. You didn't solve it.");
}

// Play again (host) or a waiting note, plus Home. Redrawn when the host changes.
function renderResultsActions() {
  const box = resultsOverlay?.querySelector('#results-actions');
  if (!box) return;
  box.replaceChildren();
  if (room.host_id === me?.id) {
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'pvp-btn-minimal';
    again.textContent = 'Play again';
    again.addEventListener('click', () => {
      again.disabled = true;
      socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:PLAY_AGAIN', {}, (err, res) => {
        if (err || !res?.ok) { again.disabled = false; showToast("Couldn't restart", 1500); }
      });
    });
    box.appendChild(again);
    again.focus();
  } else {
    const host = room.players.find(p => p.id === room.host_id);
    const wait = document.createElement('p');
    wait.className = 'results-wait';
    wait.textContent = `Waiting for ${host?.name ?? 'the host'} to start another round…`;
    box.appendChild(wait);
  }
  const home = document.createElement('button');
  home.type = 'button';
  home.className = 'pvp-btn-minimal secondary';
  home.textContent = 'Leave room';
  home.addEventListener('click', leaveRoom);
  box.appendChild(home);
}

// ---------- Connection ----------

const socket = io();

const JOIN_ERRORS = {
  NO_SUCH_ROOM: "This room doesn't exist or has expired.",
  ALREADY_STARTED: 'This room is already mid-round. Open the link again once they are back in the lobby.',
  ROOM_FULL: 'This room is full (6 players).',
};

function giveUp(message) {
  if (fatal) return;
  fatal = true;
  socket.disconnect();
  showError(message);
}

function joinRoom() {
  let seat = null;
  try { seat = JSON.parse(sessionStorage.getItem(SEAT_KEY) || 'null'); } catch { /* ignore */ }
  const payload = { code: ROOM_CODE, token: seat?.token, name: localStorage.getItem(NAME_KEY) || '' };
  socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:JOIN', payload, (err, res) => {
    if (fatal) return;
    if (err) { forceReconnect(); return; }
    if (!res?.ok) { giveUp(JOIN_ERRORS[res?.error] || "Couldn't join this room."); return; }
    me = res.you;
    sessionStorage.setItem(SEAT_KEY, JSON.stringify(me));
    connectionLost = false;
    applyState(res.state, res.board);
  });
}

function forceReconnect() {
  if (fatal || !socket.connected) return; // not connected: Socket.IO is already retrying
  console.warn('No answer from server, reconnecting');
  socket.disconnect();
  socket.connect();
}

socket.on('connect', joinRoom);

socket.on('disconnect', () => {
  if (fatal) return;
  connectionLost = true;
  if (room?.status === 'playing') {
    setStatus('Connection lost. Reconnecting...');
    showToast('Connection lost. Reconnecting...', 2500);
  }
});

socket.on('party:anon:STATE', (state) => {
  if (!me || fatal) return; // the join answer comes first
  applyState(state);
});

socket.on('party:anon:EMOTE', ({ from, emote } = {}) => {
  popEmote(document.querySelector(`.opp-arrow[data-id="${CSS.escape(String(from))}"]`), emote);
});

socket.on('party:anon:TAKEN_OVER', () => {
  giveUp('This room is open in another tab. Carry on there.');
});

// Coming back to the tab: make sure the connection is really alive (iOS freezes
// background tabs, and their socket can look connected while it is dead)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !socket.connected || fatal) return;
  socket.timeout(ACK_TIMEOUT_MS).emit('party:anon:PING', (err) => {
    if (err) forceReconnect();
  });
});
