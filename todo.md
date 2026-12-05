# Current stuff (Happy path)

1. Implement duel events
    - [x] socket.emit(`duel:anon:joinRoom`) when user navigates to `/duel/:room_id` (originally planned as `duel:joinRoom`)
    - [x] after the 2nd duel join, the server emits `duel:anon:ROOM_READY` (originally planned as `duel:roomReady`) and `duel:anon:BEGIN_GAME` to the room

2. Implement `/duel` page
    - [x] Port full wordle logic here (board, keyboard, reveal)
    - [x] Client side validation of the word
    - [x] Submit guess client side (`duel:anon:SUBMIT_GUESS`, originally planned as `duel:wordle:guess`)
    - [x] Handle that on server side
    - [x] Player and opponent arrows
    - [x] Opponent guess animation (colour only, no letters)
    - [x] Lock key input while animations are playing

3. gameManager
    - [x] Game object, `startGame`, guess processing and evaluation
    - [x] Win/loss detection and the `FINISHED` room state (first to solve wins, draw when both run out)
    - [x] Game over result modal, then back home
    - [ ] Reject duplicate and late guesses
    - [ ] Move room membership and start/end transitions into gameManager (roomManager still owns them)
    - [ ] 10 minute match timer

# Later Stuff ( Bad Actors / Bad path / porting ui / logic from vibe coded game )

1. Handle socket disconnect gracefully from matchmaking queue, remove socket and user from matchmaking queue (still a TODO in `socketConnections.js`)
2. Implement home screen similar to vibe-coded pvp wordle
3. Changing url on client should give no such room instead gives room is full?
4. Game start animation and game over animation
5. [x] If one person abandons the game, the other wins by forfeit after a 20s grace period; coming back within it (same `user_id`) resumes the game
6. Registering users
7. [x] Reconnect: a dropped duel socket that rejoins within 20s gets the board back (`duel:anon:RESUME`). A second tab while the first is still connected is still rejected
