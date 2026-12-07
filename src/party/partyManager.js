// Multiplayer rooms: someone creates a room, shares /room/:code, and 2–6 players
// race to solve the same word. Separate from the duel engine (roomManager /
// gameManager) on purpose, so duels keep their tested code path.
//
// A room goes lobby -> playing -> finished, and "Play again" takes it back to lobby
// with the same group. Everything lives in this process's memory, like duels.
//
// Identity: joining gives a player an id (public, sent to everyone) and a token
// (secret, kept in that tab's sessionStorage). Rejoining with the token takes the
// same seat back, e.g. after a reload or a dropped connection.
//
// Players never see each other's letters. During a round everyone gets each
// player's row count (their arrow) and whether they solved it; the colour grids
// are only revealed on the results screen.

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { Logger } from "../utils/logger.js";
import { getRandomWordforWordle, isGuessValid, evaluateGuessAgainstAnswer } from "../utils/gameUtils.js";
import { generateUsername } from "../utils/usernameUtils.js";
import { GAME_DURATION_MS } from "../game/gameManager.js";

const logger = new Logger(import.meta.url);

// "state" (room): the room's public state changed; send it to everyone in it
export const partyEvents = new EventEmitter();

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const MAX_ATTEMPTS = 6;
// Rooms are in memory, so cap them: POST /api/rooms is open to anyone
export const MAX_ROOMS = 500;
// A room with nobody connected is deleted after this long
export const EMPTY_ROOM_TTL_MS = 10 * 60_000;
// How long a dropped player keeps their seat. Long in the lobby: the host may be in
// another app sharing the link, and iOS kills background sockets.
export const LOBBY_GRACE_MS = 60_000;
// During a round the seat is kept for good; after this the player only counts as
// "left", so the round can end without waiting for them. They can still come back.
export const GAME_GRACE_MS = 30_000;
export const NAME_MAX_LENGTH = 24;
const NAME_CHANGE_COOLDOWN_MS = 300;

// No I, L, O, 0 or 1: easy to read out loud or type from another screen
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;
export const ROOM_CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

// Opponent arrow colours, in the order seats are filled. None of them is the
// tile green/yellow/gray, and your own arrow is always green on your screen.
const COLORS = ["#e63946", "#4c8dff", "#b06cff", "#ff8c42", "#ff5fa2", "#2ed3e6"];

export const STATUS = { LOBBY : "lobby", PLAYING : "playing", FINISHED : "finished" };

// Trim, drop control and invisible characters, collapse spaces, cut to NAME_MAX_LENGTH
// characters (not UTF-16 units, so an emoji isn't cut in half). "" if nothing is left.
export const cleanName = (raw) => {
    if(typeof raw !== "string") return "";
    const cleaned = raw.normalize("NFC")
        .replace(/[\p{C}]/gu, "")
        .replace(/\s+/g, " ")
        .trim();
    return Array.from(cleaned).slice(0, NAME_MAX_LENGTH).join("").trim();
};

const randomName = () => {
    let name = generateUsername();
    while(name.length > NAME_MAX_LENGTH) name = generateUsername();
    return name;
};

const sameName = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

class PartyManager {
    constructor(){
        this.rooms = new Map(); // code -> room
    }

    // ---------- Rooms ----------

    // Returns the new room, or null when the server is at MAX_ROOMS
    createRoom(){
        if(this.rooms.size >= MAX_ROOMS){
            logger.warn(`Room limit (${MAX_ROOMS}) reached, refusing to create another`);
            return null;
        }
        let code;
        do{
            code = Array.from(crypto.randomBytes(CODE_LENGTH), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
        }while(this.rooms.has(code));

        const room = {
            code,
            status : STATUS.LOBBY,
            host_id : null,
            players : new Map(),  // id -> player, in join order
            round : 0,            // goes up each time a round starts
            answer : null,
            ends_at : null,       // ms timestamp when the round's clock runs out
            clockTimer : null,
            end_reason : null,    // "all_done" | "timeout" | "abandoned"
            solveCount : 0,
            emptyTimer : null,
            publishPending : false,
        };
        this.rooms.set(code, room);
        this.scheduleExpiryIfEmpty(room); // nobody may ever open the link
        logger.info(`[PARTY] Created room ${code}`);
        return room;
    }

    getRoom(code){
        return typeof code === "string" ? this.rooms.get(code.toUpperCase()) : undefined;
    }

    deleteRoom(room){
        clearTimeout(room.clockTimer);
        clearTimeout(room.emptyTimer);
        for(const player of room.players.values()) clearTimeout(player.graceTimer);
        this.rooms.delete(room.code);
        logger.info(`[PARTY] Deleted room ${room.code}`);
    }

    // Start the expiry countdown when nobody is connected; joining cancels it
    scheduleExpiryIfEmpty(room){
        const anyoneHere = [...room.players.values()].some(p => p.connected);
        if(anyoneHere || room.emptyTimer) return;
        room.emptyTimer = setTimeout(() => {
            room.emptyTimer = null;
            if(this.rooms.get(room.code) !== room) return;
            if([...room.players.values()].some(p => p.connected)) return;
            this.deleteRoom(room);
        }, EMPTY_ROOM_TTL_MS);
    }

    // Tell everyone in the room about a change. Deferred and merged, so a guess's
    // own answer (the socket ack) always reaches the guesser before the new state.
    publish(room){
        if(room.publishPending) return;
        room.publishPending = true;
        setImmediate(() => {
            room.publishPending = false;
            if(this.rooms.get(room.code) === room) partyEvents.emit("state", room);
        });
    }

    // The host left: the longest-seated player still around takes over
    ensureHost(room){
        const host = room.players.get(room.host_id);
        if(host && !host.left) return;
        const candidates = [...room.players.values()].filter(p => !p.left);
        const next = candidates.find(p => p.connected) ?? candidates[0];
        room.host_id = next?.id ?? null;
        if(next) logger.info(`[PARTY] ${next.name} is now host of ${room.code}`);
    }

    // ---------- Seats ----------

    // { ok : true, player, resumed } or { ok : false, error }
    //   error: NO_SUCH_ROOM | ALREADY_STARTED | ROOM_FULL
    join(code, { token, name }, socket){
        const room = this.getRoom(code);
        if(!room) return { ok : false, error : "NO_SUCH_ROOM" };

        const seated = typeof token === "string" && token
            ? [...room.players.values()].find(p => p.token === token)
            : undefined;

        if(seated){
            // the old socket may still look alive (a frozen iOS tab, or a duplicated tab)
            const previousSocket = seated.socket && seated.socket !== socket ? seated.socket : null;
            this.attachSocket(room, seated, socket);
            seated.left = false; // back in time to count again
            this.ensureHost(room);
            this.publish(room);
            logger.info(`[PARTY] ${seated.name} came back to ${room.code}`);
            return { ok : true, player : seated, resumed : true, previousSocket };
        }

        if(room.status !== STATUS.LOBBY) return { ok : false, error : "ALREADY_STARTED" };
        if(room.players.size >= MAX_PLAYERS) return { ok : false, error : "ROOM_FULL" };

        const usedColors = new Set([...room.players.values()].map(p => p.color));
        const player = {
            id : crypto.randomUUID(),
            token : crypto.randomBytes(18).toString("base64url"),
            name : this.uniqueName(room, cleanName(name) || randomName()),
            color : COLORS.find(c => !usedColors.has(c)) ?? COLORS[0],
            socket : null,
            connected : false,
            left : false,
            graceTimer : null,
            // this round's guesses
            attempts : [],        // lowercase words
            statuses : [],        // ["correct" | "present" | "absent" x5] per guess
            solved_place : null,  // 1 = first to solve
            lastNameChangeAt : 0,
            lastEmoteAt : 0,
        };
        room.players.set(player.id, player);
        this.attachSocket(room, player, socket);
        this.ensureHost(room);
        this.publish(room);
        logger.info(`[PARTY] ${player.name} joined ${room.code} (${room.players.size}/${MAX_PLAYERS})`);
        return { ok : true, player, resumed : false };
    }

    attachSocket(room, player, socket){
        clearTimeout(player.graceTimer);
        player.graceTimer = null;
        player.socket = socket;
        player.connected = true;
        clearTimeout(room.emptyTimer);
        room.emptyTimer = null;
    }

    // Same name as someone else in the room (any case): add " 2", " 3", ...
    uniqueName(room, name, except_id){
        const taken = (candidate) => [...room.players.values()]
            .some(p => p.id !== except_id && sameName(p.name, candidate));
        if(!taken(name)) return name;
        for(let n = 2; ; n++){
            const suffix = ` ${n}`;
            const candidate = Array.from(name).slice(0, NAME_MAX_LENGTH - suffix.length).join("").trim() + suffix;
            if(!taken(candidate)) return candidate;
        }
    }

    // A player's socket closed. They keep the seat for a grace period.
    handleDisconnect(room, player){
        player.connected = false;
        player.socket = null;
        clearTimeout(player.graceTimer);
        const grace = room.status === STATUS.LOBBY ? LOBBY_GRACE_MS : GAME_GRACE_MS;
        player.graceTimer = setTimeout(() => this.graceExpired(room, player), grace);
        this.scheduleExpiryIfEmpty(room);
        this.publish(room);
    }

    graceExpired(room, player){
        player.graceTimer = null;
        if(player.connected || room.players.get(player.id) !== player) return;
        if(room.status === STATUS.LOBBY){
            this.removePlayer(room, player);
            return;
        }
        // Mid-round or on the results screen: keep them in the standings
        player.left = true;
        this.ensureHost(room);
        if(room.status === STATUS.PLAYING) this.checkRoundOver(room);
        this.publish(room);
    }

    // Leave button, or the lobby grace period ran out
    removePlayer(room, player){
        clearTimeout(player.graceTimer);
        if(room.status !== STATUS.LOBBY){
            // can't take someone out of a round's standings; they just count as left
            player.left = true;
            player.connected = false;
            player.socket = null;
            this.ensureHost(room);
            if(room.status === STATUS.PLAYING) this.checkRoundOver(room);
        }else{
            room.players.delete(player.id);
            this.ensureHost(room);
        }
        logger.info(`[PARTY] ${player.name} left ${room.code}`);
        this.scheduleExpiryIfEmpty(room);
        this.publish(room);
    }

    // { ok : true, name } or { ok : false, error }: NOT_IN_LOBBY | EMPTY | TAKEN | TOO_FAST
    setName(room, player, raw){
        if(room.status !== STATUS.LOBBY) return { ok : false, error : "NOT_IN_LOBBY" };
        const now = Date.now();
        if(now - player.lastNameChangeAt < NAME_CHANGE_COOLDOWN_MS) return { ok : false, error : "TOO_FAST" };
        const name = cleanName(raw);
        if(!name) return { ok : false, error : "EMPTY" };
        if(name === player.name) return { ok : true, name };
        const taken = [...room.players.values()].some(p => p.id !== player.id && sameName(p.name, name));
        if(taken) return { ok : false, error : "TAKEN" };
        player.lastNameChangeAt = now;
        player.name = name;
        this.publish(room);
        return { ok : true, name };
    }

    // ---------- Rounds ----------

    // { ok : true } or { ok : false, error }: NOT_HOST | NOT_IN_LOBBY | NOT_ENOUGH_PLAYERS
    start(room, player){
        if(room.host_id !== player.id) return { ok : false, error : "NOT_HOST" };
        if(room.status !== STATUS.LOBBY) return { ok : false, error : "NOT_IN_LOBBY" };
        const here = [...room.players.values()].filter(p => p.connected);
        if(here.length < MIN_PLAYERS) return { ok : false, error : "NOT_ENOUGH_PLAYERS" };

        room.round += 1;
        room.status = STATUS.PLAYING;
        room.answer = getRandomWordforWordle();
        room.end_reason = null;
        room.solveCount = 0;
        for(const p of room.players.values()){
            p.attempts = [];
            p.statuses = [];
            p.solved_place = null;
            p.left = false;
        }
        room.ends_at = Date.now() + GAME_DURATION_MS;
        clearTimeout(room.clockTimer);
        room.clockTimer = setTimeout(() => this.finishRound(room, "timeout"), GAME_DURATION_MS);
        logger.info(`[PARTY] Room ${room.code} round ${room.round} started with ${room.players.size} players, answer ${room.answer}`);
        this.publish(room);
        return { ok : true };
    }

    // { ok : true, row, letters : [{ letter, status } x5] }
    // or { ok : false, error }: NOT_PLAYING | NO_ATTEMPTS_LEFT | TIME_UP | NOT_A_WORD
    guess(room, player, raw){
        if(room.status !== STATUS.PLAYING) return { ok : false, error : "NOT_PLAYING" };
        if(player.solved_place || player.attempts.length >= MAX_ATTEMPTS){
            return { ok : false, error : "NO_ATTEMPTS_LEFT" };
        }
        if(this.remainingMs(room) <= 0){
            this.finishRound(room, "timeout");
            return { ok : false, error : "TIME_UP" };
        }
        const word = typeof raw === "string" ? raw.trim().toLowerCase() : "";
        // isGuessValid exits the process on an empty value, so check the shape first
        if(!/^[a-z]{5}$/.test(word) || !isGuessValid(word)){
            return { ok : false, error : "NOT_A_WORD" };
        }

        const [letters] = evaluateGuessAgainstAnswer(word, room.answer);
        const statuses = letters.map(l => l.status);
        const row = player.attempts.length;
        player.attempts.push(word);
        player.statuses.push(statuses);
        if(statuses.every(s => s === "correct")){
            room.solveCount += 1;
            player.solved_place = room.solveCount;
            logger.info(`[PARTY] ${player.name} solved ${room.code} round ${room.round}, place ${player.solved_place}`);
        }
        this.checkRoundOver(room);
        this.publish(room);
        return { ok : true, row, letters };
    }

    isDone(player){
        return !!player.solved_place || player.attempts.length >= MAX_ATTEMPTS;
    }

    // Over when every player still here has solved it or used all their guesses
    checkRoundOver(room){
        if(room.status !== STATUS.PLAYING) return;
        const stillIn = [...room.players.values()].filter(p => !p.left);
        if(stillIn.length === 0){
            this.finishRound(room, "abandoned");
            return;
        }
        if(stillIn.every(p => this.isDone(p))){
            this.finishRound(room, "all_done");
        }
    }

    finishRound(room, reason){
        if(room.status !== STATUS.PLAYING) return;
        clearTimeout(room.clockTimer);
        room.clockTimer = null;
        room.status = STATUS.FINISHED;
        room.end_reason = reason;
        logger.info(`[PARTY] Room ${room.code} round ${room.round} over: ${reason}`);
        this.publish(room);
    }

    // { ok : true } or { ok : false, error }: NOT_HOST | NOT_FINISHED
    playAgain(room, player){
        if(room.host_id !== player.id) return { ok : false, error : "NOT_HOST" };
        if(room.status !== STATUS.FINISHED) return { ok : false, error : "NOT_FINISHED" };
        for(const p of [...room.players.values()]){
            if(p.left){
                clearTimeout(p.graceTimer);
                room.players.delete(p.id);
            }
        }
        for(const p of room.players.values()){
            p.attempts = [];
            p.statuses = [];
            p.solved_place = null;
            // someone dropped right now still gets the (longer) lobby grace
            if(!p.connected){
                clearTimeout(p.graceTimer);
                p.graceTimer = setTimeout(() => this.graceExpired(room, p), LOBBY_GRACE_MS);
            }
        }
        room.status = STATUS.LOBBY;
        room.answer = null;
        room.ends_at = null;
        room.end_reason = null;
        this.ensureHost(room);
        this.publish(room);
        return { ok : true };
    }

    remainingMs(room){
        return room.ends_at ? Math.max(0, room.ends_at - Date.now()) : 0;
    }

    // ---------- What clients see ----------

    // The same for everyone in the room: no letters, and no colours until the round is over
    publicState(room){
        const finished = room.status === STATUS.FINISHED;
        const players = [...room.players.values()];
        return {
            code : room.code,
            status : room.status,
            round : room.round,
            host_id : room.host_id,
            min_players : MIN_PLAYERS,
            max_players : MAX_PLAYERS,
            remaining_ms : room.status === STATUS.PLAYING ? this.remainingMs(room) : 0,
            players : players.map(p => ({
                id : p.id,
                name : p.name,
                color : p.color,
                connected : p.connected,
                left : p.left,
                row : p.attempts.length,  // guesses made this round: where their arrow is
                solved_place : p.solved_place,
                done : this.isDone(p),
            })),
            result : finished ? {
                reason : room.end_reason,
                answer : room.answer,
                // solvers by place, then everyone else in join order
                standings : players
                    .slice()
                    .sort((a, b) => (a.solved_place ?? Infinity) - (b.solved_place ?? Infinity))
                    .map(p => ({ id : p.id, place : p.solved_place, guesses : p.attempts.length, grid : p.statuses })),
            } : null,
        };
    }

    // A player's own board for the current round, letters included, so a page that
    // reconnects can draw it in one go. null in the lobby.
    boardFor(room, player){
        if(room.status === STATUS.LOBBY) return null;
        return {
            round : room.round,
            rows : player.attempts.map((word, i) =>
                Array.from(word, (letter, c) => ({ letter, status : player.statuses[i][c] }))),
        };
    }
}

const partyManager = new PartyManager();
export default partyManager;
