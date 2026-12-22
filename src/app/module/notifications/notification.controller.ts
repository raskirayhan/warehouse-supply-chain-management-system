import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { notificationService } from "./notification.service.js";
import type { ListNotificationsQuery } from "./notification.validation.js";

const listNotifications = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await notificationService.listNotifications(
		req.query as unknown as ListNotificationsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Notifications retrieved successfully",
		data,
		meta,
	});
});

const markNotificationRead = catchAsync(async (req: Request, res: Response) => {
	const result = await notificationService.markNotificationRead(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Notification marked as read",
		data: result,
	});
});

const markAllNotificationsRead = catchAsync(
	async (req: Request, res: Response) => {
		const result = await notificationService.markAllNotificationsRead(
			requireUser(req),
		);

		sendResponse(res, {
			statusCode: httpStatus.OK,
			success: true,
			message: "All notifications marked as read",
			data: result,
		});
	},
);

export const notificationController = {
	listNotifications,
	markNotificationRead,
	markAllNotificationsRead,
};
