import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type { ListNotificationsQuery } from "./notification.validation.js";

const listNotifications = async (
	query: ListNotificationsQuery,
	user: RequestUser,
) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.NotificationWhereInput = { userId: user.userId };

	if (query.isRead !== undefined) where.isRead = query.isRead;
	if (query.type) where.type = query.type;

	const [total, unreadCount, data] = await Promise.all([
		prisma.notification.count({ where }),
		prisma.notification.count({
			where: { userId: user.userId, isRead: false },
		}),
		prisma.notification.findMany({
			where,
			skip,
			take: limit,
			orderBy: { createdAt: query.sortOrder ?? "desc" },
		}),
	]);

	return {
		data,
		meta: { ...buildMeta(page, limit, total), unreadCount },
	};
};

const markNotificationRead = async (id: string, user: RequestUser) => {
	const notification = await prisma.notification.findUnique({
		where: { id },
	});
	if (!notification || notification.userId !== user.userId) {
		throw new AppError(httpStatus.NOT_FOUND, "Notification not found");
	}

	if (notification.isRead) return notification;

	return prisma.notification.update({
		where: { id },
		data: { isRead: true, readAt: new Date() },
	});
};

const markAllNotificationsRead = async (user: RequestUser) => {
	const result = await prisma.notification.updateMany({
		where: { userId: user.userId, isRead: false },
		data: { isRead: true, readAt: new Date() },
	});

	return { updatedCount: result.count };
};

export const notificationService = {
	listNotifications,
	markNotificationRead,
	markAllNotificationsRead,
};
