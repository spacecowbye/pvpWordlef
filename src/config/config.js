import dotenv from "dotenv";
import { Logger } from "../utils/logger.js";





const filepath = import.meta.url
const logger = new Logger(filepath)
dotenv.config();


logger.info("Loading in Environment variables from config");
export const config = {
    NODE_ENV : process.env.NODE_ENV,
    PORT : process.env.PORT,
    // e.g. redis://redis:6379 in Docker; unset means localhost:6379
    REDIS_URL : process.env.REDIS_URL
}
console.log(config);
logger.info("Finished loading in environment variables from config");


