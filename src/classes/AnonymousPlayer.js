/**
 * Represents an anonymous Player who hasn't found a match.
 */
export class AnonymousPlayer {
    
    /**
     * Creates an instance of AnonymousUser.
     * @constructor
     * @param {string} user_id
     * @param {string} username  random display name, e.g. "Discount Shakespeare"
     */

    // we don't need a socket object here, if we have a mapping of user_id to socket_object done in user service
    constructor(user_id, username) {
        this.connected = true;
        // Set while their duel socket is gone: the 20s forfeit timer and when it fires
        this.abandonTimer = null;
        this.abandonDeadline = null;
        this.user_id = user_id // generate via crypto random uuid
        this.username = username;
        this.attemptCount = 0;
        this.attempts = [];
    }
    destroy(){
    
    }
}


