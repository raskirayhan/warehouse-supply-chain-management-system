import type { Prisma } from "../../generated/prisma/client.js";
import {
	type NotificationType,
	UserRole,
	UserStatus,
} from "../../generated/prisma/enums.js";
import { sendEmail } from "../lib/mailer.js";
import { prisma } from "../lib/prisma.js";
import { emitToUser } from "../lib/socket.js";

export type NotifyPayload = {
	userIds: string[];
	type: NotificationType;
	title: string;
	message: string;
	data?: Prisma.InputJsonValue;
	email?: boolean;
};

export const notifyUsers = async (payload: NotifyPayload) => {
	const ids = Array.from(new Set(payload.userIds.filter(Boolean)));
	if (ids.length === 0) return [];

	const users = await prisma.user.findMany({
		where: { id: { in: ids }, status: UserStatus.ACTIVE },
		select: { id: true, email: true },
	});

	if (users.length === 0) return [];

	const notifications = await Promise.all(
		users.map((user) =>
			prisma.notification.create({
				data: {
					userId: user.id,
					type: payload.type,
					title: payload.title,
					message: payload.message,
					data: payload.data,
				},
			}),
		),
	);

	for (const notification of notifications) {
		emitToUser(notification.userId, "notification:new", notification);
	}

	if (payload.email) {
		await Promise.allSettled(
			users.map((user) =>
				sendEmail({
					to: user.email,
					subject: payload.title,
					text: payload.message,
					html: `<p>${payload.message}</p>`,
				}),
			),
		);
	}

	return notifications;
};

export const getAlertRecipientIds = async (warehouseId?: string) => {
	const users = await prisma.user.findMany({
		where: {
			status: UserStatus.ACTIVE,
			OR: [
				{ role: { in: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER] } },
				{
					role: UserRole.WAREHOUSE_MANAGER,
					...(warehouseId ? { warehouses: { some: { warehouseId } } } : {}),
				},
			],
		},
		select: { id: true },
	});

	return users.map((user) => user.id);
};

export const notifyRole = async (
	roles: UserRole[],
	payload: Omit<NotifyPayload, "userIds">,
) => {
	const users = await prisma.user.findMany({
		where: { status: UserStatus.ACTIVE, role: { in: roles } },
		select: { id: true },
	});
	return notifyUsers({ ...payload, userIds: users.map((user) => user.id) });
};
