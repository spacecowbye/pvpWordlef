import { Game } from "../classes/Game.js";
import { Logger } from "../utils/logger.js";
import { evaluateGuessAgainstAnswer, isGuessValid, } from "../utils/gameUtils.js";
import { EventEmitter } from "node:events";



export const gameManagerEvents = new EventEmitter();

// Both players share one match clock. When it runs out and nobody has solved it, it's a draw.
export const GAME_DURATION_MS = 8 * 60_000;
const filename = import.meta.url;
const logger = new Logger(filename);


// GameManager is like Room Manager should be all knowing and single instance only,
// get game data, manipulate it save it and send to consumers

class GameManager{

    constructor(){
        logger.info(`Initialsing Game Manager service`);
        //stores mapping of room_id to game state
        this.roomIdToGameStateMap = new Map();
    }

    evaluate(room_id,user_id, cleaned_guess)
    {
        //TODO room_id has been verified before it reaches here??
        // user_id has been verified and does exist in the system.
        //cleaned_guess is verified to be real and lowercased and trimmed.
        try{
            const gameState = this.roomIdToGameStateMap.get(room_id);
            if(!gameState){
                // opponent hasn't joined yet, so there is no game. Always answer: the
                // client locks input after submitting and waits for a reply.
                gameManagerEvents.emit(`duel:anon:invalidGuess`, { room_id, user_id, attemptedGuess : cleaned_guess, reason : "not_started" });
                return;
            }
            if(gameState.room_status === gameState.possbile_status.FINISHED){
                return; // game_over was already sent to both players
            }
            if(this.getRemainingMs(gameState) <= 0){
                // clock ran out but the timer hasn't fired yet: too late for this guess
                this.finishGame(gameState, null, "timeout");
                return;
            }
        
            const playerList = gameState.players.filter( element => user_id === element.user_id);
            const WORDLE_ANSWER = gameState.WORDLE_ANSWER
            
            //filter returns a jst list obv but we know there is a single player only
            const player = playerList[0];
            
            if(!player){
                throw new Error("No Such Player in Room");
            }
            // can player actually make a guess as per attempts or is game finished?
            console.log(`Player attempt count is : ${player.attemptCount}`);
            const attemptCount = Number(player.attemptCount);
            if( attemptCount < 6 ){
                logger.info(`Adding ${cleaned_guess} to ${user_id}'s attempt list`);
                player.attempts.push(cleaned_guess);
                player.attemptCount = player.attempts.length;
                const guessResultList =  evaluateGuessAgainstAnswer(cleaned_guess,WORDLE_ANSWER);
                
                let guessResultMetadata = {};
                guessResultMetadata["user_id"] = user_id;
                guessResultMetadata["room_id"] = room_id;
                //todo add data about user_id's current row to show the arrow on the right row.
                guessResultMetadata["playerGuessResult"] = guessResultList[0];
                guessResultMetadata["opponentGuessObject"] = {
                    opponentCurrentRow : player.attemptCount,
                    opponentGuess : guessResultList[1]
                }
                gameManagerEvents.emit(`duel:anon:guess_result`,guessResultMetadata);
                this.checkForGameOver(gameState, room_id, user_id, guessResultList[0]);
                return ;
            }
            else{
                logger.error(`Exceeded attempt count`);
                gameManagerEvents.emit(`duel:anon:invalidGuess`, { room_id, user_id, attemptedGuess : cleaned_guess, reason : "no_attempts_left" });
                return;
            }
        }
        catch ( err ){
            logger.warn(`Something very bad happened here`);
            console.log(err);
            gameManagerEvents.emit(`duel:anon:UNEXPECED_BEHAVIOIR`, { room_id, user_id });    
        }
       

    }   
        
    // Ends the game when this guess solved it, or when both players are out of attempts.
    checkForGameOver(gameState, room_id, user_id, guessResult){
        const solved = guessResult.every(letter => letter.status === "correct");
        const player = gameState.players.find(p => p.user_id === user_id);
        const opponent = gameState.players.find(p => p.user_id !== user_id);
        const bothOutOfAttempts = player.attemptCount >= 6 && opponent.attemptCount >= 6;

        if(!solved && !bothOutOfAttempts){
            return;
        }

        this.finishGame(gameState, solved ? user_id : null, solved ? "solved" : "out_of_attempts");
    }

    // The only place a game ends: stores the result on the Game, then tells both players.
    finishGame(gameState, winner_user_id, reason){
        clearTimeout(gameState.clockTimer);
        gameState.clockTimer = null;
        gameState.room_status = gameState.possbile_status.FINISHED;
        gameState.winner_user_id = winner_user_id;
        gameState.end_reason = reason;
        logger.info(`Room ${gameState.room_id} finished: ${reason}, winner ${winner_user_id ?? "none"}`);

        gameManagerEvents.emit(`duel:anon:game_over`, {
            room_id : gameState.room_id,
            winner_user_id,
            reason,
            answer : gameState.WORDLE_ANSWER,
            player_user_ids : gameState.players.map(p => p.user_id)
        });
    }

    // Milliseconds left on the match clock (0 once it has run out)
    getRemainingMs(gameStateOrRoomId){
        const gameState = typeof gameStateOrRoomId === "string"
            ? this.roomIdToGameStateMap.get(gameStateOrRoomId)
            : gameStateOrRoomId;
        if(!gameState || !gameState.ends_at){
            return 0;
        }
        return Math.max(0, gameState.ends_at - Date.now());
    }

    // The clock ran out with nobody having solved it
    endGameByTimeout(room_id){
        const gameState = this.roomIdToGameStateMap.get(room_id);
        if(!gameState || gameState.room_status === gameState.possbile_status.FINISHED){
            return;
        }
        this.finishGame(gameState, null, "timeout");
    }

    // Stored result of a finished game, from one player's point of view, or null if
    // there is no finished game for this room.
    getResultFor(room_id, user_id){
        const gameState = this.roomIdToGameStateMap.get(room_id);
        if(!gameState || gameState.room_status !== gameState.possbile_status.FINISHED){
            return null;
        }
        const winner = gameState.winner_user_id;
        return {
            outcome : winner === null ? "draw" : (winner === user_id ? "win" : "lose"),
            reason : gameState.end_reason,
            answer : gameState.WORDLE_ANSWER,
        };
    }

    // The whole game from one player's point of view, so a client can draw the board in
    // one go (no animations) after a reload or reconnect. Rebuilt from the stored guesses,
    // so it also covers results that were sent while the player's socket was down.
    // Returns null if the room has no game or this player isn't in it.
    //
    // {
    //   room_id, status : "UNFINISHED" | "FINISHED",
    //   remaining_ms : time left on the match clock (0 once finished)
    //   you      : { name, attemptCount, rows : [[{ letter, status } x5], ...] },
    //   opponent : { name, attemptCount },  // their colours are a one-off animation; only
    //                                       // the count (their arrow) stays on screen
    //   result   : null | { outcome, reason, answer }                       // answer only once finished
    // }
    getSnapshotFor(room_id, user_id){
        const gameState = this.roomIdToGameStateMap.get(room_id);
        if(!gameState){
            return null;
        }
        const player = gameState.players.find(p => p.user_id === user_id);
        const opponent = gameState.players.find(p => p.user_id !== user_id);
        if(!player || !opponent){
            return null;
        }


        return {
            room_id,
            status : gameState.room_status,
            remaining_ms : gameState.room_status === gameState.possbile_status.FINISHED ? 0 : this.getRemainingMs(gameState),
            you : {
                name : player.username,
                attemptCount : player.attempts.length,
                // evaluateGuessAgainstAnswer returns [letters + statuses, statuses only]
                rows : player.attempts.map(guess => evaluateGuessAgainstAnswer(guess, gameState.WORDLE_ANSWER)[0]),
            },
            opponent : {
                name : opponent.username,
                attemptCount : opponent.attempts.length,
            },
            result : this.getResultFor(room_id, user_id),
        };
    }

    // A player left mid-game: the other player wins by forfeit.
    // Returns false if there is no running game to end.
    endGameByAbandon(room_id, quitter_user_id){
        const gameState = this.roomIdToGameStateMap.get(room_id);
        if(!gameState || gameState.room_status === gameState.possbile_status.FINISHED){
            return false;
        }
        const opponent = gameState.players.find(p => p.user_id !== quitter_user_id);
        logger.info(`${quitter_user_id} abandoned room ${room_id} mid-game`);
        this.finishGame(gameState, opponent ? opponent.user_id : null, "abandoned");
        return true;
    }

    //input is room object
    startGame(Room){
        logger.info(`Starting game for room_id ${Room.room_id}`);
        const gameState = new Game(Room);
        this.roomIdToGameStateMap.set(Room.room_id,gameState);
        gameState.ends_at = Date.now() + GAME_DURATION_MS;
        gameState.clockTimer = setTimeout(() => this.endGameByTimeout(Room.room_id), GAME_DURATION_MS);
    }
    processEvent(room_id,user_id,attemptedGuess){
        // all 3 arguements have been verified before reaching this state
        if(!room_id || !user_id || !attemptedGuess){
            logger.warn(`Something went wrong here`);
            process.exit(1);
        }
        
        const cleaned_guess = attemptedGuess.trim().toLowerCase();
        //validate the guess
        const isValidGuess = isGuessValid(attemptedGuess);

        if(!isValidGuess){
            logger.warn(`Despite client side validation somebody made an invalid guess`);
            gameManagerEvents.emit(`duel:anon:invalidGuess`, { room_id, user_id, attemptedGuess })
            return ;
        }
        logger.info(`Attempted guess by ${user_id}: "${cleaned_guess}" is valid`);

        //fetching game object stored for room_id
        logger.info(`Calling evauluate function in game Manager`);
        
        //modifys the game state object directly in memory
        this.evaluate(room_id,user_id,cleaned_guess); 

    }
}

const gameManager = new GameManager();
export default gameManager;

