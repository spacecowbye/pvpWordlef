# pvpWordle

Real-time head-to-head Wordle. Two anonymous players are matched from the home page, land in a duel room at `/duel/:room_id`, and race to solve the same hidden word. Each player sees the opponent's progress as colours only, never the opponent's letters.

**Status:** work in progress. Duels run end to end (matchmaking, joining, guessing, animations). A game ends when someone solves the word (the first solver wins), both players run out of attempts (a draw), or a player's duel tab disconnects and doesn't come back within 20 seconds (the other player wins by forfeit). Reloading or reopening the duel link within those 20 seconds resumes the game. Not yet done: match timer. See `todo.md` and `notes_to_self/plans.md`.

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
   NODE_ENV=development
   ```
   The server always listens on port 7001 (hard-coded in `src/index.js`).
   The allowed-word list is `src/utils/allowedWords.txt`, loaded into memory at startup. Only the server checks guesses.
4. Run the server:
   ```bash
   npm start        # node src/index.js
   npm run dev      # nodemon, restarts on change
   ```
   Then open `http://localhost:7001/`.

## Deploy (Docker Compose + nginx)

The stack is three containers: **nginx** published on host port 7001, the Node **app**, and **redis**. nginx proxies everything to the app, including Socket.IO WebSockets. All images are multi-arch, so it builds natively on a Raspberry Pi (64-bit OS).

On the Pi:

```bash
curl -fsSL https://get.docker.com | sh      # once: install Docker + Compose
sudo usermod -aG docker $USER               # once: then log out and back in
git clone <your repo> pvpWordle && cd pvpWordle
./deploy.sh                                 # build and start
```

| Command | What it does |
| --- | --- |
| `./deploy.sh` | build the app image, start or restart everything, wait for health, test `nginx.conf` and recreate nginx, check the site through nginx |
| `./deploy.sh --pull` | `git pull` first, then the same as above |
| `./deploy.sh status` | container status and health |
| `./deploy.sh logs` | follow the app logs |
| `./deploy.sh down` | stop and remove the containers |
| `./stop.sh` | stop and remove the containers (`--image` also deletes the app image) |

The port is fixed: the app listens on 7001 inside Docker, and nginx is published as `7001:80` on the host. The public domain reaches it through Cloudflare Tunnel (`cloudflared` on the Pi), whose public hostname points at `http://localhost:7001` in the Cloudflare dashboard.

Containers restart on their own after a reboot (`restart: unless-stopped`).

Files: `Dockerfile`, `docker-compose.yml`, `nginx.conf`, `deploy.sh`.

Notes:
- Run **one** app container only. Rooms and games live in that process's memory.
- Redeploying restarts the app, which ends any games in progress.
- HTTPS is handled by Cloudflare; nginx and the app speak plain HTTP.
- Locally, the app reads `REDIS_URL` (default `localhost:6379`). Compose sets it to `redis://redis:6379`.

## How a match works

1. **Home (`public/index.html`).** Clicking Play emits `matchmaking:anon:join`. The server stores the player in a Redis sorted set, scored by timestamp.
2. **Matchmaking (`src/services/matchmakingService.js`).** Runs every 2.1 seconds, pairs the two oldest queued players, creates a room, and tells both clients to go to `/duel/<room_id>`.
3. **Duel room (`/duel/:room_id`).** The page emits `duel:anon:joinRoom`. Each player has a random sarcastic name such as "Discount Shakespeare" (`src/utils/usernameUtils.js`). The server sends both names (`duel:anon:PLAYER_NAMES`), shown on cards either side of the board; the arrows beside the board show which row each player is on. The first player waits. When the second joins, the server emits `duel:anon:ROOM_READY` and starts a game with a random answer.
4. **Guessing.** The client emits `duel:anon:SUBMIT_GUESS`. The server checks the word against the allowed list (rejecting it with `duel:anon:invalidGuess`), evaluates it and sends:
   - the guessing player the letters and statuses (`duel:anon:guess_result`)
   - the opponent only the statuses and the row number (`duel:anon:opp_guess_result`)
5. **Animations (`public/duelDynamicUi.js`, `public/duel.html`).** Your own row flips to reveal. The opponent's row is animated in colour only, then their arrow moves down. Key input is ignored while any animation is playing.

Full event list and payloads: `notes_to_self/Sockets.md`.

## Rooms with friends (2–6 players)

**Play with friends** on the home page calls `POST /api/rooms` and opens `/room/:code`. The first person in is the host, and everyone else joins from the shared link. In the lobby, players pick their names, and the host presses Start once at least two are connected. Everyone races the same word. You see your own board with the usual flips. Each other player is just an arrow beside your board in their colour, with no names, letters or colours shown. That colour is theirs on every screen: their name in the lobby and results, and their text taunts, which pop up above their arrow. The round ends when everyone has solved it or used up their guesses, or the 8-minute clock runs out. Players are placed in the order they solved. The results show everyone's colour grid, and the host can start another round.

Code: `src/party/partyManager.js` (game logic), `src/sockets/partySockets.js` (events, listed at the top), `public/room.html` + `public/room.js`. Rooms are separate from the duel code.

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
    allowedWords.txt            allowed guesses, loaded into memory
    redisUtils.js              JSON helpers for Redis
    randomUtils.js              room id generation
    usernameUtils.js            random "<word> <animal>" display names
    logger.js                   winston logger

public/
  index.html                    home page, matchmaking
  duel.html                     game page: layout, styles, main script
  duelDynamicUi.js              board reveal, opponent animations, toasts
  duelSocketEvents.js           socket.io client wiring
```

## Known issues

