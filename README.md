# pvpWordle

Real-time head-to-head Wordle. Two anonymous players are matched from the home page, land in a duel room at `/duel/:room_id`, and race to solve the same hidden word. Each player sees the opponent's progress as colours only, never the opponent's letters.

**Status:** work in progress. Duels run end to end (matchmaking, joining, guessing, animations). Not yet done: win/loss end state, match timer, disconnect handling. See `todo.md` and `notes_to_self/plans.md`.

## Stack

- Node.js (ES modules), Express 5, Socket.IO 4
- Redis (via `ioredis`) for the anonymous matchmaking queue
- `winston` for logging, `dotenv` for config
- Plain HTML/JS on the client, no build step

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start Redis on the default address, `localhost:6379`. `ioredis` connects there with no config, and the server exits if it can't write to the queue.
3. Create a `.env` file in the project root with:
   ```
   PORT=3000
   NODE_ENV=development
   WORDLE_ALLOWED_WORDS_URL=...
   ```
   `WORDLE_ALLOWED_WORDS_URL` is loaded into `src/config/config.js` but **nothing reads it yet**. The word-list URL is hard-coded in `src/utils/gameUtils.js` and `public/wordleUtils.js`.
4. Run the server:
   ```bash
   npm start        # node src/index.js
   npm run dev      # nodemon, restarts on change
   ```
   Then open `http://localhost:<PORT>/`.

## How a match works

1. **Home (`public/index.html`).** Clicking Play emits `matchmaking:anon:join`. The server stores the player in a Redis sorted set, scored by timestamp.
2. **Matchmaking (`src/services/matchmakingService.js`).** Runs every 2.1 seconds, pairs the two oldest queued players, creates a room, and tells both clients to go to `/duel/<room_id>`.
3. **Duel room (`/duel/:room_id`).** The page emits `duel:anon:joinRoom`. The first player waits. When the second joins, the server emits `duel:anon:ROOM_READY` and starts a game with a random answer.
4. **Guessing.** The client checks the word against the allowed list, then emits `duel:anon:SUBMIT_GUESS`. The server evaluates it and sends:
   - the guessing player the letters and statuses (`duel:anon:guess_result`)
   - the opponent only the statuses and the row number (`duel:anon:opp_guess_result`)
5. **Animations (`public/duelDynamicUi.js`, `public/duel.html`).** Your own row flips to reveal. The opponent's row is animated in colour only, then their arrow moves down. Key input is ignored while any animation is playing.

Full event list and payloads: `notes_to_self/Sockets.md`.

## Project layout

```
src/
  index.js                      entrypoint: Express + Socket.IO + startup
  config/config.js              reads .env
  routes/duel.routes.js         GET /duel/:room_id
  controllers/game.controller.js serves public/duel.html
  sockets/socketConnections.js  all socket event handlers
  services/
    matchmakingService.js       Redis queue, pairs players every 2.1s
    userService.js              user_id -> socket and user object maps
  game/
    roomManager.js              rooms, membership, verification
    gameManager.js              guess processing, emits result events
  classes/
    AnonymousPlayer.js          player data
    Room.js                     room data
    Game.js                     game state (answer, status, players)
  utils/
    gameUtils.js                word list, guess evaluation
    wordList.js                 answer words
    redisUtils.js              JSON helpers for Redis
    randomUtils.js              room id generation
    logger.js                   winston logger

public/
  index.html                    home page, matchmaking
  duel.html                     game page: layout, styles, main script
  duelDynamicUi.js              board reveal, opponent animations, toasts
  duelSocketEvents.js           socket.io client wiring
  wordleUtils.js                client-side word list check
```

## Known issues

- `src/classes/Game.js` logs the answer, and `console.log(this)` prints the whole game (including the answer) to the server console.
- `Game.js` has a typo, `this.WORLE_ANSWER`, in its log line, so it logs `undefined`.
- A game never reaches `FINISHED`. There is no server-side win or loss detection yet.
- Disconnects are not handled. Queue cleanup and in-room abandonment are TODO.
- `gameManager.js` emits `duel:anon:invalidGuess` and `duel:anon:UNEXPECED_BEHAVIOIR`, but nothing forwards them to a client.
- The word list is fetched from a GitHub gist by both server and client. If it's unreachable, validation breaks.
