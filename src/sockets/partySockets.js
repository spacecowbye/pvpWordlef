// Socket events for multiplayer rooms (/room/:code). The game logic is in
// src/party/partyManager.js; this file only checks who is asking and relays.
//
// Client -> server (every one takes an ack callback and answers { ok, ... }):
//   party:anon:JOIN          { code, token?, name? } -> { ok, you : { id, token }, state, board }
//   party:anon:SET_NAME      { name }                -> { ok, name } | { ok : false, error }
//   party:anon:START                                 (host only)
//   party:anon:SUBMIT_GUESS  { guess }               -> { ok, row, letters } | { ok : false, error }
//   party:anon:PLAY_AGAIN                            (host only, after a round)
//   party:anon:LEAVE
//   party:anon:EMOTE         { emote }               (no ack)
//   party:anon:PING                                  (connection check)
//
// Server -> client:
//   party:anon:STATE         partyManager.publicState(room), after every change
//   party:anon:EMOTE         { from, emote }         someone else's taunt
//   party:anon:TAKEN_OVER                            this seat was opened on another socket
//
// Who is asking comes from socket.data.party (set by JOIN), never from the payload.

import { Logger } from "../utils/logger.js";
import partyManager, { partyEvents, ROOM_CODE_PATTERN, STATUS } from "../party/partyManager.js";
import { ALLOWED_EMOTES, EMOTE_COOLDOWN_MS } from "../utils/emotes.js";

const logger = new Logger(import.meta.url);

const channel = (code) => `party:${code}`;

// Once per server: send each room's state to its sockets whenever it changes
export const registerPartyBroadcasts = (io) => {
    partyEvents.on("state", (room) => {
        io.to(channel(room.code)).emit("party:anon:STATE", partyManager.publicState(room));
    });
};

// The room and seat this socket holds, or null if it holds none (never joined,
// or another socket took the seat over)
const seatOf = (socket) => {
    const { code, player_id } = socket.data.party ?? {};
    const room = partyManager.getRoom(code);
    const player = room?.players.get(player_id);
    if(!room || !player || player.socket !== socket) return null;
    return { room, player };
};

const leaveChannel = (socket) => {
    const code = socket.data.party?.code;
    if(code) socket.leave(channel(code));
    socket.data.party = null;
};

export const registerPartySocketHandlers = (socket) => {

    // Handler that needs the caller's seat. NOT_IN_ROOM tells the page to rejoin.
    const seated = (handler) => (payload, ack) => {
        const reply = typeof ack === "function" ? ack : (typeof payload === "function" ? payload : () => {});
        const seat = seatOf(socket);
        if(!seat){
            reply({ ok : false, error : "NOT_IN_ROOM" });
            return;
        }
        handler(seat, typeof payload === "object" && payload !== null ? payload : {}, reply);
    };

    socket.on("party:anon:JOIN", (payload, ack) => {
        const reply = typeof ack === "function" ? ack : () => {};
        const code = typeof payload?.code === "string" ? payload.code.trim().toUpperCase() : "";
        if(!ROOM_CODE_PATTERN.test(code)){
            reply({ ok : false, error : "NO_SUCH_ROOM" });
            return;
        }
        let token = typeof payload?.token === "string" ? payload.token.slice(0, 64) : undefined;
        const name = typeof payload?.name === "string" ? payload.name.slice(0, 200) : undefined;

        // This socket already holds a seat: the same room is a repeat join (keep the
        // seat), another room means it gives the old seat up first
        const current = seatOf(socket);
        if(current && current.room.code === code){
            token = current.player.token;
        }else if(current){
            partyManager.removePlayer(current.room, current.player);
        }
        leaveChannel(socket);

        const result = partyManager.join(code, { token, name }, socket);
        if(!result.ok){
            reply(result);
            return;
        }
        const { player, previousSocket } = result;
        const room = partyManager.getRoom(code);

        if(previousSocket){
            leaveChannel(previousSocket);
            previousSocket.emit("party:anon:TAKEN_OVER");
        }
        socket.data.party = { code, player_id : player.id };
        socket.join(channel(code));

        reply({
            ok : true,
            you : { id : player.id, token : player.token },
            state : partyManager.publicState(room),
            board : partyManager.boardFor(room, player),
        });
    });

    socket.on("party:anon:SET_NAME", seated(({ room, player }, payload, reply) => {
        reply(partyManager.setName(room, player, payload.name));
    }));

    socket.on("party:anon:START", seated(({ room, player }, payload, reply) => {
        reply(partyManager.start(room, player));
    }));

    socket.on("party:anon:SUBMIT_GUESS", seated(({ room, player }, payload, reply) => {
        reply(partyManager.guess(room, player, payload.guess));
    }));

    socket.on("party:anon:PLAY_AGAIN", seated(({ room, player }, payload, reply) => {
        reply(partyManager.playAgain(room, player));
    }));

    socket.on("party:anon:LEAVE", seated(({ room, player }, payload, reply) => {
        leaveChannel(socket);
        partyManager.removePlayer(room, player);
        reply({ ok : true });
    }));

    socket.on("party:anon:EMOTE", (payload) => {
        const seat = seatOf(socket);
        if(!seat || seat.room.status !== STATUS.PLAYING) return;
        const emote = payload?.emote;
        if(!ALLOWED_EMOTES.has(emote)) return;
        const now = Date.now();
        if(now - seat.player.lastEmoteAt < EMOTE_COOLDOWN_MS) return;
        seat.player.lastEmoteAt = now;
        socket.to(channel(seat.room.code)).emit("party:anon:EMOTE", { from : seat.player.id, emote });
    });

    socket.on("party:anon:PING", (ack) => {
        if(typeof ack === "function") ack();
    });

    socket.on("disconnect", () => {
        const seat = seatOf(socket);
        if(!seat) return; // not in a room, or the seat already moved to a newer socket
        logger.info(`[PARTY] ${seat.player.name} dropped from ${seat.room.code}`);
        partyManager.handleDisconnect(seat.room, seat.player);
    });
};
