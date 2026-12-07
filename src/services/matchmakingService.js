import { Logger } from "../utils/logger.js";
import { Redis } from "ioredis";
import { config } from "../config/config.js";
import { EventEmitter } from "node:events";
import { getStringForRedis,getObjectFromRedisString } from "../utils/redisUtils.js";
import userService from "./userService.js";
import roomManager from "../game/roomManager.js";

const filename = import.meta.url;
const logger = new Logger(filename);
const redis = config.REDIS_URL ? new Redis(config.REDIS_URL) : new Redis();
const ANONYMOUS_MATCHMAKING_QUEUE_KEY = "fANONYMOUS_MATCHMAKING_QUEUE";
const MATCHMAKING_WINDOW_SIZE = 100;
// A player still unmatched after this long is taken out of the queue and told so
export const QUEUE_MAX_AGE_MS = 120_000;
export const matchmakingEvents = new EventEmitter();

export const addToAnonMatchmakingQueue = async ( anonymousPlayer ) => {
    logger.info(`[ANONYMOUS Q] Attempting to add above User to the matchmaking Queue`);

    try{
        const timestamp = Date.now();
        const stringifiedAnonymousPlayer = getStringForRedis(anonymousPlayer);
        await redis.zadd(ANONYMOUS_MATCHMAKING_QUEUE_KEY,timestamp,stringifiedAnonymousPlayer);
        logger.info(`[ANONYMOUS Q]Succedded in putting the anonymous user in the matchmaking queue`);
        matchmakingEvents.emit("matchmaking:anon:queued",anonymousPlayer);
        
        
    }catch(err){
        console.log(err);
        logger.error(`An error occured while trying to add the anonymous user to the redis queue`);
        process.exit(1);
    }
};

// Take one player out of the queue, e.g. they closed the tab while searching.
// Members are the player JSON, so find theirs by user_id. Returns true if it was there.
export const removeFromAnonMatchmakingQueue = async ( user_id ) => {
    const members = await redis.zrange(ANONYMOUS_MATCHMAKING_QUEUE_KEY, 0, -1);
    const raw = members.find(member => getObjectFromRedisString(member).user_id === user_id);
    if(!raw){
        return false;
    }
    const removed = await redis.zrem(ANONYMOUS_MATCHMAKING_QUEUE_KEY, raw);
    if(removed){
        logger.info(`[ANONYMOUS Q] Removed ${user_id} from the queue`);
    }
    return removed === 1;
};

// Remove everyone who has waited longer than QUEUE_MAX_AGE_MS (score = time they joined)
// and emit matchmaking:anon:expired for each, so their page can stop searching.
const expireStaleQueueEntries = async() => {
    const cutoff = Date.now() - QUEUE_MAX_AGE_MS;
    const stale = await redis.zrangebyscore(ANONYMOUS_MATCHMAKING_QUEUE_KEY, "-inf", cutoff);
    for(const raw of stale){
        // zrem result guards against a player being matched at the same moment
        const removed = await redis.zrem(ANONYMOUS_MATCHMAKING_QUEUE_KEY, raw);
        if(!removed) continue;
        const { user_id } = getObjectFromRedisString(raw);
        logger.info(`[ANONYMOUS Q] ${user_id} waited over ${QUEUE_MAX_AGE_MS / 1000}s, removed from the queue`);
        matchmakingEvents.emit("matchmaking:anon:expired", { user_id });
    }
};

const runAnonymousMatchmaking = async() => {
    // stale players must not be paired: their tab may be long gone
    await expireStaleQueueEntries();

    //Step 1 of matchmaking anonymously, is to find all the people in the queue.    
    const anonymousQueueMembers = await redis.zrange(ANONYMOUS_MATCHMAKING_QUEUE_KEY,
        0,
        MATCHMAKING_WINDOW_SIZE - 1,
        "WITHSCORES"
    )
    if(anonymousQueueMembers.length < 4){
        return;
    }  
    // now we have an array like [object1, score1, object2 , score2 ] so putting that its proper form
    let anonymousQueue = []
    for(let i = 0; i < anonymousQueueMembers.length ; i+=2){
        const rawString = anonymousQueueMembers[i];
        const anonymousPlayer = getObjectFromRedisString(rawString);
        // we have no use of age, we only added that for sorting purposes based on timestamp
        anonymousQueue.push({
            ...anonymousPlayer, _raw : rawString, _score : anonymousQueueMembers[i+1]
        })
    }

    // now we have a queue of players whose adjacent members can be matched and game can be started
    for(let i = 0 ; i < anonymousQueue.length ; i+=2 ){
        logger.info(`Check here`);
        //take the first two players for matchmaking,
        const playerA = anonymousQueue[i];
        const playerB = anonymousQueue[i+1];
        if(!playerB) continue;
        const playerA_stringified = playerA._raw ; 
        const playerB_stringified = playerB._raw ;

        //start to matchmake them
        const tx = redis.multi();
            tx.zrem(ANONYMOUS_MATCHMAKING_QUEUE_KEY,playerA_stringified);
            tx.zrem(ANONYMOUS_MATCHMAKING_QUEUE_KEY,playerB_stringified);

        const results = await tx.exec();
        
        const playerAisRemoved = results[0][1] ; 
        const playerBisRemoved = results[1][1] ;
        if( playerAisRemoved && playerBisRemoved  ){
            if( playerA.user_id && playerB.user_id ){
                logger.info(`Found a match between two Anonymous Players!`);
                logger.info(`Passing context to and starting activating Room Manager`);
                
                const room = roomManager.createRoom(playerA,playerB);
                
                const payload = roomManager.getRoomPayloadForClient(room);
                matchmakingEvents.emit("matchmaking:anon:match_found",payload);

            }
            else{
                logger.error(`Something went very wrong with matchmaking service`);
                logger.error(`Stopping server`);
                process.exit(1);
            }
         
        }else{
                // The other one was removed meanwhile (left, expired). Put back whoever
                // this pass did remove, at their original place, or they'd wait forever.
                logger.warn(`Collision: one player of the pair was already gone, skipping pair`);
                if(playerAisRemoved){
                    await redis.zadd(ANONYMOUS_MATCHMAKING_QUEUE_KEY, playerA._score, playerA_stringified);
                }
                if(playerBisRemoved){
                    await redis.zadd(ANONYMOUS_MATCHMAKING_QUEUE_KEY, playerB._score, playerB_stringified);
                }
        }
    }
}

export const clearAnonMatchmakingQueue = async() => {
        logger.info(`Removing Anonymous members on server start`);
        const removed = await redis.del(ANONYMOUS_MATCHMAKING_QUEUE_KEY);
        logger.info(`Anonymous Matchmaking queue cleared (${removed ? "queue existed" : "queue already empty"})`);
}


setInterval(async() => {
   await runAnonymousMatchmaking();
},2100);



