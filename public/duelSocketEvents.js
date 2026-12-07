// linked to duel.html
// if url is not equal to room_id in payload then raise error?

// This tab is in a duel, so other tabs of this browser must not start a match
tabPresence.setBusy(true);

let url = window.location.href;
let chunks = url.split('/');
let room_id = chunks.at(-1);


let user_id = localStorage.getItem("user_id");

let socket = io({
  auth : {
    "user_id" : user_id
  }
})

socket.on("connect", () => {
  console.log(`Connected to server on /duel page`);
  let payload = {
    room_id,
    user_id,
  };
  console.log(`Connected to server with socket_id : ${socket.id}`);
  socket.emit("duel:anon:joinRoom", payload);
  // joinRoom goes out first, so the server answers it (RESUME) before any later guess
  window.dispatchEvent(new CustomEvent(`duel:self:connected`));
});

// 2. Handle missing room error
socket.on("duel:anon:NO_SUCH_ROOM", () => {
  showError("Room not found or has expired.");
});

// 3. Handle Player 1 waiting state
socket.on("duel:anon:READY_PLAYER_ONE", () => {
  showToast("Waiting for an opponent to join...", 2000);
  window.dispatchEvent(new CustomEvent(`duel:anon:waiting`));
  // Optional: Update local state / render "Waiting" spinner in your game UI
});

// 4. Handle Player 2 join / Game Start state
socket.on("duel:anon:ROOM_READY", () => {
  showToast("Opponent connected! Game starting...", 2500);
  window.dispatchEvent(new CustomEvent(`duel:anon:started`));
  // Trigger game initialization or transition to match board
  onStartGame();
});

// 5. Handle unexpected user payload
socket.on("duel:anon:USER_NOT_EXPECTED", () => {
  showError("User session validation failed. Please try reconnecting.");
});

// 6. Handle room overflow
socket.on("duel:anon:IMPROPER_CONDUCT_LAD", () => {
  showError("This duel room is already full.");
});

// 6b. Same player already seated in this room (e.g. a second tab)
socket.on("duel:anon:ALREADY_JOINED", () => {
  showError("This duel is already open in another tab. Check there.");
});

// 7. Invalid arguements passed in by client
socket.on("duel:anon:INVALID_ARGUEMENTS", () => {
  showError("Invalid room or player data");
});

//8. Happy path, server responds properly after you sending an attempt
// paint your row and opp row
socket.on("duel:anon:guess_result",(payload) => {
  let guessResultEvent = new CustomEvent('duel:anon:guess_result',{ detail: payload });
  window.dispatchEvent(guessResultEvent);  
})
socket.on(`duel:anon:PLAYER_NAMES`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:PLAYER_NAMES`, { detail : payload }));
});
socket.on(`duel:anon:game_over`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:game_over`, { detail : payload }));
});
socket.on(`duel:anon:invalidGuess`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:invalidGuess`, { detail : payload }));
});
socket.on(`duel:anon:UNEXPECED_BEHAVIOIR`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:UNEXPECED_BEHAVIOIR`, { detail : payload }));
});
// Came back to a running game (reload, reopened tab, reconnect): full board state
socket.on(`duel:anon:RESUME`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:RESUME`, { detail : payload }));
});
// Our own connection dropped. Socket.IO reconnects by itself and the "connect"
// handler above sends joinRoom again with the same user_id, which resumes the game.
socket.on("disconnect", () => {
  window.dispatchEvent(new CustomEvent(`duel:self:disconnected`));
});
socket.on(`duel:anon:opp_guess_result`,( payload )=> {
  let opponentGuessEvent = new CustomEvent(`duel:anon:opp_guess_result`, { detail : payload })
  window.dispatchEvent(opponentGuessEvent);
});

function onStartGame(){
    console.log(`Starting the game baby`);
}

// A socket can look connected while it is actually dead: iOS freezes background
// tabs and their WebSocket dies, but the client only notices after the ping
// timeout (up to ~55s). Anything sent meanwhile is lost. So important emits
// wait for a server ack, and a missing ack forces a fresh connection; the
// "connect" handler then rejoins and the server answers with RESUME.
const ACK_TIMEOUT_MS = 4000;

function forceReconnect(){
  console.warn(`No ack from server, reconnecting`);
  socket.disconnect(); // fires "disconnect" -> input blocked until RESUME
  socket.connect();
}

// The ack only says the guess arrived. The answer (guess_result, invalidGuess, ...)
// goes to whichever socket the server has stored for this player, and if that is
// not this one it never comes, leaving input locked for good. So if no answer
// comes in time, reconnect: RESUME redraws the board and unlocks input, and puts
// the guess back to resend if the server never recorded it.
const REPLY_TIMEOUT_MS = 8000;
let replyWatchdog = null;

function replyArrived(){
  clearTimeout(replyWatchdog);
  replyWatchdog = null;
}

function submitGuessToServer(attemptedGuess){
  console.log(`Submitting ${attemptedGuess} to server`);
  replyArrived();
  replyWatchdog = setTimeout(() => {
    replyWatchdog = null;
    if (socket.connected) forceReconnect();
  }, REPLY_TIMEOUT_MS);

  socket.timeout(ACK_TIMEOUT_MS).emit(`duel:anon:SUBMIT_GUESS`,{
      "room_id" : room_id,
      "user_id" : user_id,
      "attemptedGuess" : attemptedGuess
  }, (err, res) => {
    // rejoin: this socket doesn't hold our seat on the server, so it would never get the answer
    if ((err || res?.rejoin) && socket.connected) forceReconnect();
  });
}

// Any of these answers the guess (game_over can replace guess_result if the game already ended)
["duel:anon:guess_result", "duel:anon:invalidGuess", "duel:anon:UNEXPECED_BEHAVIOIR",
 "duel:anon:game_over", "duel:anon:RESUME", "disconnect"].forEach(event => socket.on(event, replyArrived));

// Coming back to the tab: check the connection before the player starts typing
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !socket.connected) return;
  socket.timeout(ACK_TIMEOUT_MS).emit(`duel:anon:PING`, (err) => {
    if (err && socket.connected) forceReconnect();
  });
});
// sent to both players when the second one joins: unlocks player one's board
socket.on("duel:anon:BEGIN_GAME",(payload) => {
  console.log(`Part of the room now baby`);
  window.dispatchEvent(new CustomEvent(`duel:anon:started`));
  // payload.remaining_ms: time left on the shared match clock
  window.dispatchEvent(new CustomEvent(`duel:anon:clock`, { detail : payload }));
})
// ---------- Emotes ----------
// The server knows who we are from the joined socket, so only the emote id goes out
function sendEmoteToServer(emote){
  socket.emit(`duel:anon:EMOTE`, { emote });
}
socket.on(`duel:anon:opp_emote`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:opp_emote`, { detail : payload }));
});
