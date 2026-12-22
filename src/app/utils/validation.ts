import * as z from "zod";

export const booleanQuery = z
	.enum(["true", "false"])
	.transform((value) => value === "true");

/**
 * Parses a date-only string (YYYY-MM-DD) or ISO timestamp into a Date.
 * Date-only values are anchored at UTC midnight to match @db.Date columns.
 */
export const dateSchema = z
	.string()
	.trim()
	.min(1, "Date is required")
	.transform((value, ctx) => {
		const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value)
			? `${value}T00:00:00.000Z`
			: value;
		const parsed = new Date(normalized);
		if (Number.isNaN(parsed.getTime())) {
			ctx.addIssue({
				code: "custom",
				message: "Invalid date value",
			});
			return z.NEVER;
		}
		return parsed;
	});

export const dateOnlySchema = z
	.string()
	.trim()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
	.transform((value) => new Date(`${value}T00:00:00.000Z`));

export const startOfUtcDay = (date: Date = new Date()) =>
	new Date(
		Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
	);

export const isDateOnlyInPast = (date: Date, now: Date = new Date()) => {
	const today = startOfUtcDay(now);
	return startOfUtcDay(date).getTime() < today.getTime();
};

export const isDateTimeInPast = (date: Date, now: Date = new Date()) =>
	date.getTime() < now.getTime();

export const paginationQueryShape = {
	page: z.coerce.number().int().positive().optional(),
	limit: z.coerce.number().int().positive().max(100).optional(),
	searchTerm: z.string().trim().min(1).optional(),
	sortOrder: z.enum(["asc", "desc"]).optional(),
};

export const uuidParam = (label: string) =>
	z.string().uuid(`Invalid ${label} id`);
