import express from "express"
import { Logger } from "./utils/logger.js";
import { createServer } from "node:http"
import { Server } from "socket.io";
import { registerSocketHandlers } from "./sockets/socketConnections.js";
import gameRouter from "./routes/duel.routes.js";
import { clearAnonMatchmakingQueue } from "./services/matchmakingService.js";


const filename = import.meta.url
const logger = new Logger(filename);

const app = express();
const server = createServer(app);

const io = new Server(server,
  {
    pingTimeout : 30000,
    pingInterval : 25000
  }
);

const PORT = 7001;

app.use(gameRouter);
app.use(express.static("public"));
app.use(express.json());


// clear Queue on server restart
await clearAnonMatchmakingQueue()


//socket stuff here
registerSocketHandlers(io);




server.listen(PORT,()=>{
  logger.info(`Server started on Port ${PORT}`);
})