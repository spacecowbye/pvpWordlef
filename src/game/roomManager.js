import { Room } from "../classes/Room.js";
import userService from "../services/userService.js";
import { Logger } from "../utils/logger.js";
import { dumpToDebugFile, generateRoomId } from "../utils/randomUtils.js";
import gameManager, { gameManagerEvents } from "./gameManager.js";
import { generateUsernameExcept } from "../utils/usernameUtils.js";

const filename = import.meta.url;
const logger = new Logger(filename);

// How long a player whose duel socket dropped has to come back before they forfeit
export const ABANDON_GRACE_MS = 20_000;
// How long both matched players have to open the duel page. A player whose home page
// died between "matched" and the duel page never arrives, and the other would wait forever.
export const JOIN_TIMEOUT_MS = 30_000;

class RoomManager{
    constructor(){
        // A set of room Ids,a set of strings not a set of rooms
        //also these room Ids are the socket.io room names
        
        this.userIdToRoomMapping = new Map();
        this.roomIdToRoomMapping = new Map();
    }

    verifyRoom(client_room_id){
        // cant trust room_id here, provided by client
        return this.roomIdToRoomMapping.has(client_room_id) ? client_room_id : false
    }
    verifyUser(client_user_id){
        return this.userIdToRoomMapping.has(client_user_id) ? client_user_id : false
    }
    verifyUserInRoom(client_room_id,client_user_id){
        return this.userIdToRoomMapping.get(client_user_id) === client_room_id ;
    }
    createRoom(playerA,playerB){
        //creats room object on index page
        logger.info(playerA);

        const players = [playerA, playerB];

        // Same random name on both sides would be confusing: reroll the second one.
        // The live player objects are in userService (playerA/B here are Redis copies).
        const liveA = userService.verifyUser(playerA.user_id);
        const liveB = userService.verifyUser(playerB.user_id);
        if(liveA && liveB && liveA.username === liveB.username){
            liveB.username = generateUsernameExcept(liveA.username);
        }

        const room_id = this.generateUniqueRoomId();
        const room = new Room(room_id,players);

        // set room manager maps here
        this.roomIdToRoomMapping.set(room_id,room);
        this.userIdToRoomMapping.set(playerA.user_id,room_id);
        this.userIdToRoomMapping.set(playerB.user_id,room_id);

        room.joinTimer = setTimeout(() => this.handleJoinTimeout(room_id), JOIN_TIMEOUT_MS);

        return room;
    }
    
    getRoomPayloadForClient(room){
        const room_id = room.room_id ; 
        const players = [room.expectedPlayers[0].user_id , room.expectedPlayers[1].user_id];
        return {
            room_id,
            players
        }
    }
    //todo move this function into room object
    generateUniqueRoomId(){
        let attempts = 0;
        let room_id = "";

        //generates a room_id,makes sure its not already existing.

        do{
            room_id = generateRoomId();
            attempts+=1;
            if(attempts > 100){
                
                logger.error(`Too many collisions happened while attempting to generate a unique room id`);
                logger.error(`Increase the room_id length idiot`);
                process.exit(1)
                return;
            }
            
        }while(this.roomIdToRoomMapping.has(room_id))
        return room_id ; 
    }
    getRoomSize(room_id){
        // room_id passed here is trusted and verified to be real.
        // otherwise it wouldnt reach this stage
        let room = this.roomIdToRoomMapping.get(room_id);
        return room.size;
    }
    // Display names for one player's point of view: { you, opponent }
    getPlayerNames(room_id, user_id){
        const room = this.roomIdToRoomMapping.get(room_id);
        if(!room) return null;
        const opponent_user_id = room.expectedPlayers
            .map(player => player.user_id)
            .find(id => id !== user_id);
        return {
            you : userService.verifyUser(user_id)?.username ?? "You",
            opponent : userService.verifyUser(opponent_user_id)?.username ?? "Opponent",
        };
    }
    isPlayerInRoom(room_id, user_id){
        const room = this.roomIdToRoomMapping.get(room_id);
        return !!room && room.players.some(player => player.user_id === user_id);
    }

    addPlayerToRoom(room_id, anonymousUserObject) {
    //room_id has been verified to true here
        const room = this.roomIdToRoomMapping.get(room_id);
        if (!room) {
            logger.error(`Room ${room_id} not found`);
        }

        const current_user_id = anonymousUserObject.user_id;
        logger.info(`Attempting to add ${current_user_id} to ${room_id}`);

        // Check if the player already exists in the room
        const isDuplicate = room.players.some(player => player.user_id === current_user_id);
        if (isDuplicate) {
            // handleJoinRoom rejects this case first, so this is a safety net only.
            // Don't exit: one bad join must not take the whole server down.
            logger.error(`Cannot join your own game ${current_user_id}`);
            return;
        }

        // Check if room is already full (max 2 players)
        if (room.players.length >= 2) {
            logger.warn(`Room ${room_id} is full`);
        }

        // Add the player safely
        room.players.push(anonymousUserObject);
        room.size = room.players.length;
        return;
    }


    handleDuelSocketEvent(room_id,user_id,attemptedGuess){
        //room_id , user_id have already been verified to exist on server.    
        logger.info(`Recieved ${attemptedGuess} from user ${user_id} in room ${room_id}`);
        gameManager.processEvent(room_id,user_id,attemptedGuess);
        return;        
    }
    // A seated player's duel socket dropped. They get ABANDON_GRACE_MS to rejoin with the
    // same user_id (handleJoinRoom cancels the timer); otherwise abandonAfterGrace ends it.
    // The opponent isn't told anything until the game actually ends.
    handlePlayerDisconnect(room_id, user_id){
        const room = this.roomIdToRoomMapping.get(room_id);
        if(!room || room.abandoned_by){
            return;
        }
        const game = gameManager.roomIdToGameStateMap.get(room_id);
        if(game && game.room_status === game.possbile_status.FINISHED){
            return; // normal leave after the result
        }
        const player = room.players.find(p => p.user_id === user_id);
        if(!player){
            return;
        }
        player.connected = false;
        clearTimeout(player.abandonTimer);
        player.abandonTimer = setTimeout(() => this.abandonAfterGrace(room_id, user_id), ABANDON_GRACE_MS);
        logger.info(`${user_id} dropped from room ${room_id}, ${ABANDON_GRACE_MS / 1000}s to come back`);
    }

    // The grace period ran out. A running game ends as a forfeit (stored on the Game).
    // Before the game starts there is no Game yet, so the room is marked and the
    // opponent is told they won as soon as they arrive (see handleJoinRoom).
    abandonAfterGrace(room_id, user_id){
        const room = this.roomIdToRoomMapping.get(room_id);
        const player = room?.players.find(p => p.user_id === user_id);
        if(!room || !player || player.connected){
            return;
        }
        if(room.abandoned_by){
            return; // already settled, e.g. the opponent never showed up
        }
        player.abandonTimer = null;
        if(gameManager.roomIdToGameStateMap.has(room_id)){
            gameManager.endGameByAbandon(room_id, user_id); // no-op if already finished
            return;
        }
        room.abandoned_by = user_id;
        logger.info(`${user_id} abandoned room ${room_id} before it started`);
    }

    // JOIN_TIMEOUT_MS after the match and the game still hasn't started: someone never came.
    handleJoinTimeout(room_id){
        const room = this.roomIdToRoomMapping.get(room_id);
        if(!room){
            return;
        }
        room.joinTimer = null;
        if(gameManager.roomIdToGameStateMap.has(room_id) || room.abandoned_by){
            return; // started in time, or already settled by a pre-start disconnect
        }
        const joinedIds = room.players.map(p => p.user_id);
        const missingIds = room.expectedPlayers.map(p => p.user_id).filter(id => !joinedIds.includes(id));

        if(joinedIds.length === 0){
            // Nobody came: drop the room. A very late arrival gets INVALID_ARGUEMENTS and goes home.
            logger.info(`Nobody joined room ${room_id} within ${JOIN_TIMEOUT_MS / 1000}s, removing it`);
            this.roomIdToRoomMapping.delete(room_id);
            for(const id of missingIds){
                this.userIdToRoomMapping.delete(id);
                userService.removeAnonymousPlayer(id);
            }
            return;
        }

        // One player is waiting: the no-show forfeits, the same as leaving before the start.
        // handleJoinRoom then answers a late arrival (or the waiter reconnecting) with GAME_OVER.
        const noShow = missingIds[0];
        room.abandoned_by = noShow;
        logger.info(`${noShow} never joined room ${room_id} within ${JOIN_TIMEOUT_MS / 1000}s, ${joinedIds[0]} wins by forfeit`);
        // same event as a finished game, so the waiting player gets the usual result dialog
        gameManagerEvents.emit(`duel:anon:game_over`, {
            room_id,
            winner_user_id : joinedIds[0],
            reason : "abandoned",
            answer : null, // the game never started, so there is no word to show
            player_user_ids : joinedIds,
        });
    }

    handleJoinRoom(room_id , user_id, socket){
        // does room exist
        const room = this.roomIdToRoomMapping.get(room_id);
        
        if(!room){
                logger.warn(`No Room object found for ${room_id}`);
                return { msg : "NO_SUCH_ROOM_ON_SERVER"} ; 
        }

        // The game is already over (solved, draw or forfeit): send the stored result
        // instead of seating the player again, e.g. a tab that reconnected
        const result = gameManager.getResultFor(room_id, user_id);
        if(result){
            return { msg : "GAME_OVER", result };
        }
        // Someone ran away before the game started: the arriving opponent wins,
        // and the runaway (reconnecting) is told they lost. There is no answer yet.
        if(room.abandoned_by){
            return {
                msg : "GAME_OVER",
                result : {
                    outcome : room.abandoned_by === user_id ? "lose" : "win",
                    reason : "abandoned",
                    answer : null,
                },
            };
        }
        const verified_room_id = room.room_id ; 
        const verifiedAnonymousUser = userService.verifyUser(user_id);
        if(!verifiedAnonymousUser){
            logger.warn(`No pvpWordle for you`);
            //#TODO handle this return
        }

        const seated = room.players.find(player => player.user_id === user_id);
        if(seated){
            // Same player, socket still live: a second tab. Reject before the socket map
            // is touched, so the first tab keeps its connection.
            if(seated.connected){
                logger.warn(`${user_id} is already in room ${verified_room_id}, rejecting second join`);
                return { msg : "ALREADY_JOINED" };
            }
            // Came back within the grace period (reload, closed tab, network blip):
            // cancel the forfeit and give them the seat back on this socket
            clearTimeout(seated.abandonTimer);
            seated.abandonTimer = null;
            seated.connected = true;
            userService.userIdToSocketMap.set(user_id, socket);
            socket.join(verified_room_id);
            logger.info(`${user_id} came back to room ${verified_room_id}`);
            return { msg : "RESUMED" };
        }

        const mappedRoom = roomManager.userIdToRoomMapping.get(user_id);
        userService.userIdToSocketMap.set(user_id,socket);
        
        const roomSize = this.getRoomSize(verified_room_id);
        console.log(`Room size = ${roomSize}`);
        switch(roomSize){
            case 0: 
                logger.info(`${user_id} is the first person to join the room ${verified_room_id}`);
                //verify player in room
                if(room_id === mappedRoom){
                    this.addPlayerToRoom(verified_room_id,verifiedAnonymousUser);
                    socket.join(verified_room_id);
                    logger.info(`${user_id} has joined room ${verified_room_id} as a player`);
                    return  { msg : "READY_PLAYER_ONE"};
                }
                else{
                    return { msg : "USER_NOT_EXPECTED" };
                }
            case 1:
                logger.info(`${user_id} is the second person to join the room ${verified_room_id}`);
                if(verified_room_id === mappedRoom){
                    this.addPlayerToRoom(verified_room_id,verifiedAnonymousUser);
                    logger.info(`${user_id} has joined room ${room_id} as a player`);
                    socket.join(verified_room_id);
                    clearTimeout(room.joinTimer);
                    room.joinTimer = null;
                    gameManager.startGame(room);
                    return { msg :"READY_PLAYER_TWO" };
                 
                }
                else{
                    return  { msg : "USER_NOT_EXPECTED" } ;
                }
            case 2:
                logger.warn(`Somebody tried to join an already full room ${room_id}`);
                return { msg : "ROOM_IS_FULL" } ;
            default:
                logger.warn(`something broker here`);
                break;

        }
            
    }
}


const roomManager = new RoomManager();
export default roomManager;