import * as z from "zod";
import { NotificationType } from "../../../generated/prisma/enums.js";
import { booleanQuery, uuidParam } from "../../utils/validation.js";

const listNotificationsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isRead: booleanQuery.optional(),
		type: z.enum(NotificationType).optional(),
	}),
});

const notificationIdSchema = z.object({
	params: z.object({ id: uuidParam("notification") }),
});

export const notificationValidation = {
	listNotificationsSchema,
	notificationIdSchema,
};

export type ListNotificationsQuery = z.infer<
	typeof listNotificationsSchema
>["query"];
