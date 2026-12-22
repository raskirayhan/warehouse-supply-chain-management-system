import "dotenv/config";
import { createServer } from "node:http";
import config from "./app/config/index.js";
import { startCronJobs } from "./app/lib/cron.js";
import { prisma } from "./app/lib/prisma.js";
import { redisClient } from "./app/lib/redis.js";
import { initSocket } from "./app/lib/socket.js";
import app from "./app.js";

const PORT = config.port;

const main = async () => {
	try {
		await prisma.$connect();
		console.log("Connected to the database successfully.");
		await redisClient.connect();
		console.log("Redis connected successfully.");

		const server = createServer(app);
		initSocket(server);
		startCronJobs();

		server.listen(PORT, () => {
			console.log(`Server running on http://localhost:${PORT}`);
		});
	} catch (error) {
		console.error("Error starting the server:", error);
		await prisma.$disconnect().catch(() => undefined);
		process.exit(1);
	}
};

main();
