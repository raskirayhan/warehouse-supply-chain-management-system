import { Router } from "express";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { notificationController } from "./notification.controller.js";
import { notificationValidation } from "./notification.validation.js";

const router = Router();

router.get(
	"/",
	auth(),
	validateRequest(notificationValidation.listNotificationsSchema),
	notificationController.listNotifications,
);

router.patch(
	"/read-all",
	auth(),
	notificationController.markAllNotificationsRead,
);

router.patch(
	"/:id/read",
	auth(),
	validateRequest(notificationValidation.notificationIdSchema),
	notificationController.markNotificationRead,
);

export const NotificationRoutes = router;
