import { Logger } from "../utils/logger.js"
import { addToAnonMatchmakingQueue } from "../services/matchmakingService.js";
import  userService  from "../services/userService.js";
import { matchmakingEvents } from "../services/matchmakingService.js";
import roomManager from "../game/roomManager.js";
import gameManager, { gameManagerEvents } from "../game/gameManager.js";


// TODO -> flow should be event recieved here, triggers and event to go to roomManager.js api


const filepath = import.meta.url;
const logger = new Logger(filepath);


// Tell this player if their opponent is currently away (dropped, timer running)
const emitIfOpponentAway = (socket, room_id, user_id) => {
    const away = roomManager.getAwayOpponent(room_id, user_id);
    if(away){
        const name = roomManager.getPlayerNames(room_id, user_id)?.opponent ?? "Your opponent";
        socket.emit(`duel:anon:OPP_AWAY`, { name, remaining_ms : away.remaining_ms });
    }
};

export const registerSocketHandlers = (io) => {
    //socket middleware handling


    matchmakingEvents.on("matchmaking:anon:queued",(payload) => {
        logger.info(`Sending confirmation to client ${payload.user_id} that they have been queued`);
        // missing socket.emit here
        const userSocket = userService.getSocketForAnonymousPlayer(payload.user_id);
        if(userSocket){
            userSocket.emit(`matchmaking:anon:queued`,payload);
        }
        else{
            // TODO Bad Path handling here
        }

    })

    matchmakingEvents.on("matchmaking:anon:match_found",(payload) => {
                logger.info(`Matchmaking Service has found a match`);
                logger.info(payload);
                const { room_id,players } = payload;
                const user_id_playerA = players[0];
                const user_id_playerB = players[1];
                const socketA = userService.getSocketForAnonymousPlayer(user_id_playerA);
                const socketB = userService.getSocketForAnonymousPlayer(user_id_playerB);
                socketA.emit("matchmaking:anon:matched",room_id);
                socketB.emit("matchmaking:anon:matched",room_id);
    })

    // handle all future gameManagerEvents here
    gameManagerEvents.on(`duel:anon:guess_result`,(payload) => {

        //below user_id,room_id have been verified server-side    
        const {user_id, room_id ,playerGuessResult,opponentGuessObject } = payload;    
        const room_obj = roomManager.roomIdToRoomMapping.get(room_id);
        const opp_user_object_list = room_obj.players.filter((el) => el.user_id !== user_id);
        const opp_user_object = opp_user_object_list[0];
        const opp_user_id = opp_user_object.user_id ; 
        logger.info(`${opp_user_id} is the opponent for ${user_id} in room ${room_id}`);
        
        const socketPlayer = userService.userIdToSocketMap.get(user_id);
        const socketOpponent = userService.userIdToSocketMap.get(opp_user_id);
        
        socketPlayer.emit(`duel:anon:guess_result`,playerGuessResult);
        socketOpponent.emit(`duel:anon:opp_guess_result`,opponentGuessObject);
    });

    // tell each player how the game ended, from their own point of view
    gameManagerEvents.on(`duel:anon:game_over`,(payload) => {
        const { winner_user_id, reason, answer, player_user_ids } = payload;
        for(const user_id of player_user_ids){
            const socketPlayer = userService.userIdToSocketMap.get(user_id);
            if(!socketPlayer) continue;
            const outcome = winner_user_id === null ? "draw" : (winner_user_id === user_id ? "win" : "lose");
            const opponent_name = roomManager.getPlayerNames(payload.room_id, user_id)?.opponent ?? "Opponent";
            socketPlayer.emit(`duel:anon:game_over`, { outcome, reason, answer, opponent_name });
        }
    });

    // forward guess rejections and unexpected errors from gameManager to the player who caused them
    gameManagerEvents.on(`duel:anon:invalidGuess`,(payload) => {
        const { user_id, attemptedGuess } = payload;
        const socketPlayer = userService.userIdToSocketMap.get(user_id);
        if(socketPlayer){
            socketPlayer.emit(`duel:anon:invalidGuess`, { attemptedGuess });
        }
    });

    gameManagerEvents.on(`duel:anon:UNEXPECED_BEHAVIOIR`,(payload) => {
        const { user_id } = payload;
        const socketPlayer = userService.userIdToSocketMap.get(user_id);
        if(socketPlayer){
            socketPlayer.emit(`duel:anon:UNEXPECED_BEHAVIOIR`);
        }
    });

    io.on("connection",(socket) => {
        logger.info(`A new connection recieved from socket ${socket.id} `)
        
        socket.on("duel:anon:joinRoom",(payload) => {
            logger.info(`Somebody wants to join a duel`);
            const {room_id , user_id } = payload; 
            let verified_room_id = roomManager.verifyRoom(room_id);
            if(!verified_room_id){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return ;
            }
            let verified_user_id = roomManager.verifyUser(user_id);
            if(!verified_user_id){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return ;
            }
            const isRightUserInRightRoom = roomManager.verifyUserInRoom(room_id,user_id);
            if(!isRightUserInRightRoom){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return ;
            }

            //todo verify room and user before passing them on.
            const joinResult = roomManager.handleJoinRoom(verified_room_id,verified_user_id, socket);
            const { msg } = joinResult;

            // seated players get both display names for the side panels
            if(msg === "READY_PLAYER_ONE" || msg === "READY_PLAYER_TWO" || msg === "GAME_OVER" || msg === "RESUMED"){
                socket.emit(`duel:anon:PLAYER_NAMES`, roomManager.getPlayerNames(verified_room_id, verified_user_id));
            }

            // remember which seat this socket holds, so a disconnect can start the forfeit timer
            if(msg === "READY_PLAYER_ONE" || msg === "READY_PLAYER_TWO" || msg === "RESUMED"){
                socket.data.user_id = verified_user_id;
                socket.data.room_id = verified_room_id;
            }

            switch(msg){
                case "NO_SUCH_ROOM_ON_SERVER":
                    logger.info(`Emitting event for NO_SUCH_ROOM_ON_SERVER`);
                    socket.emit(`duel:anon:NO_SUCH_ROOM`);
                    return;
                case "READY_PLAYER_ONE":
                    
                    socket.emit(`duel:anon:READY_PLAYER_ONE`);
                    return;
                case "READY_PLAYER_TWO":
                    io.to(room_id).emit(`duel:anon:BEGIN_GAME`);
                    socket.emit(`duel:anon:ROOM_READY`);
                    // player one dropped while waiting and their timer is still running
                    emitIfOpponentAway(socket, verified_room_id, verified_user_id);
                    return;
                case "RESUMED": {
                    const snapshot = gameManager.getSnapshotFor(verified_room_id, verified_user_id);
                    if(!snapshot){
                        // still waiting for the opponent to arrive
                        socket.emit(`duel:anon:READY_PLAYER_ONE`);
                        return;
                    }
                    socket.emit(`duel:anon:RESUME`, snapshot);
                    socket.to(verified_room_id).emit(`duel:anon:OPP_BACK`, { name : snapshot.you.name });
                    emitIfOpponentAway(socket, verified_room_id, verified_user_id);
                    return;
                }
                case "USER_NOT_EXPECTED":
                    logger.error(`This should not have happened`);
                    logger.error(`How do we have a user verified by the mathchmaking service but unknow here`);
                    socket.emit(`duel:anon:USER_NOT_EXPECTED`);
                    return;
                case "ALREADY_JOINED":
                    logger.warn(`Rejected a second join for ${user_id} in room ${room_id}`);
                    socket.emit(`duel:anon:ALREADY_JOINED`);
                    return;
                case "GAME_OVER":
                    socket.emit(`duel:anon:game_over`, {
                        ...joinResult.result,
                        opponent_name : roomManager.getPlayerNames(verified_room_id, verified_user_id)?.opponent ?? "Opponent",
                    });
                    return;
                case "ROOM_IS_FULL":
                    socket.emit(`duel:anon:IMPROPER_CONDUCT_LAD`);
                    logger.warn(`Somebody tried to join an already full room ${room_id}`);
                    return;                    
            }

        })
        socket.on("duel:anon:SUBMIT_GUESS",(payload) => {
            const {room_id , user_id , attemptedGuess } = payload; 
            let verified_room_id = roomManager.verifyRoom(room_id);
            if(!verified_room_id){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return;
            }
            let verified_user_id = roomManager.verifyUser(user_id);
            if(!verified_user_id){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return;
            }
            const isRightUserInRightRoom = roomManager.verifyUserInRoom(room_id,user_id);
            if(!isRightUserInRightRoom){
                socket.emit(`duel:anon:INVALID_ARGUEMENTS`);
                return;
            }
            roomManager.handleDuelSocketEvent(verified_room_id,verified_user_id,attemptedGuess);
        })
        
        socket.on("matchmaking:anon:join",async() => {    
            const anonymousPlayer = userService.createAnonymousPlayer(socket);
            await addToAnonMatchmakingQueue(anonymousPlayer);
            logger.info(`Successfully joined the anonymous matchmaking queue with user_id : ${anonymousPlayer.user_id}`);
        })

        socket.on("disconnect",(reason) => {
            // #TODO 
            // if a queued socket is disconnected then remove it from the matchmaking queuue, remove it from socket mapping
            logger.info(`Socket ${socket.id} has disconnected. Reason: ${reason}`);
            // a seated duel player leaving an unfinished game gets ABANDON_GRACE_MS to come back
            const { user_id, room_id } = socket.data;
            if(!user_id || !room_id){
                return;
            }
            // an old socket closing after the player already came back on a new one
            if(userService.userIdToSocketMap.get(user_id) !== socket){
                return;
            }
            const away = roomManager.handlePlayerDisconnect(room_id, user_id);
            if(away){
                const name = roomManager.getPlayerNames(room_id, user_id)?.you ?? "Your opponent";
                socket.to(room_id).emit(`duel:anon:OPP_AWAY`, { name, remaining_ms : away.grace_ms });
            }
        })
    })
}