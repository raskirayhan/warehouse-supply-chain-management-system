import cron from "node-cron";
import { runExpiryAlerts } from "../utils/alerts.js";

let started = false;

export const startCronJobs = () => {
	if (started) return;
	started = true;

	// Expiry alerts every 6 hours; also run once shortly after startup.
	cron.schedule("0 */6 * * *", () => {
		runExpiryAlerts().catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	});

	setTimeout(() => {
		runExpiryAlerts().catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	}, 5000);
};
