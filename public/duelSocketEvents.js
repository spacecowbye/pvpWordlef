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
  // Optional: Update local state / render "Waiting" spinner in your game UI
});

// 4. Handle Player 2 join / Game Start state
socket.on("duel:anon:ROOM_READY", () => {
  showToast("Opponent connected! Game starting...", 2500);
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
// Opponent's socket dropped: they have remaining_ms to come back before they forfeit
socket.on(`duel:anon:OPP_AWAY`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:OPP_AWAY`, { detail : payload }));
});
socket.on(`duel:anon:OPP_BACK`,( payload )=> {
  window.dispatchEvent(new CustomEvent(`duel:anon:OPP_BACK`, { detail : payload }));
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

function submitGuessToServer(attemptedGuess){
  console.log(`Submitting ${attemptedGuess} to server`);
  socket.emit(`duel:anon:SUBMIT_GUESS`,{
      "room_id" : room_id,
      "user_id" : user_id,
      "attemptedGuess" : attemptedGuess
  })
}
socket.on("duel:anon:BEGIN_GAME",() => {
  console.log(`Part of the room now baby`);
})