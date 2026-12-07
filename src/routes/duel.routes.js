// duel.routes.js

import express from "express";
import { gameController, serveDuelUI, serveHomeUI, serveRoomUI, createPartyRoom } from "../controllers/game.controller.js";

const router = express.Router();

router.get('/',serveHomeUI);
router.get('/duel/:room_id',serveDuelUI);
router.get('/room/:code',serveRoomUI);
router.post('/api/rooms',createPartyRoom);



export default router;


