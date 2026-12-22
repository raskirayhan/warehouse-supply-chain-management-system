import * as z from "zod";
import {
	dateOnlySchema,
	dateSchema,
	uuidParam,
} from "../../utils/validation.js";

const grnIdParam = z.object({
	id: uuidParam("GRN"),
});

const grnItemSchema = z.object({
	productId: uuidParam("product"),
	acceptedQuantity: z.coerce.number().int().min(0).optional(),
	damagedQuantity: z.coerce.number().int().min(0).optional(),
	shortQuantity: z.coerce.number().int().min(0).optional(),
	batchNumber: z.string().trim().min(1).max(100).nullable().optional(),
	manufactureDate: dateOnlySchema.nullable().optional(),
	expiryDate: dateOnlySchema.nullable().optional(),
});

const createGrnSchema = z.object({
	body: z.object({
		purchaseOrderId: uuidParam("purchase order"),
		photos: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
		items: z
			.array(grnItemSchema)
			.min(1, "At least one GRN item is required")
			.refine(
				(items) =>
					new Set(items.map((item) => item.productId)).size === items.length,
				"Duplicate products are not allowed in a GRN",
			),
	}),
});

const listGrnsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["grnNumber", "status", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		purchaseOrderId: uuidParam("purchase order").optional(),
		warehouseId: uuidParam("warehouse").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const grnIdSchema = z.object({
	params: grnIdParam,
});

const reviewGrnSchema = z.object({
	params: grnIdParam,
	body: z.object({
		reviewNote: z.string().trim().min(1, "Review note is required").max(4000),
		photos: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
	}),
});

const putawayEntrySchema = z.object({
	grnItemId: uuidParam("GRN item"),
	locationId: uuidParam("location"),
	quantity: z.coerce
		.number()
		.int()
		.positive("Putaway quantity must be greater than zero"),
});

const putawaySchema = z.object({
	params: grnIdParam,
	body: z.union([
		z.object({ entries: z.array(putawayEntrySchema).min(1) }),
		z.object({ items: z.array(putawayEntrySchema).min(1) }),
		z.array(putawayEntrySchema).min(1),
	]),
});

export const grnValidation = {
	createGrnSchema,
	listGrnsSchema,
	grnIdSchema,
	reviewGrnSchema,
	putawaySchema,
};

export type CreateGrnInput = z.infer<typeof createGrnSchema>["body"];
export type ListGrnsQuery = z.infer<typeof listGrnsSchema>["query"];
export type ReviewGrnInput = z.infer<typeof reviewGrnSchema>["body"];
export type PutawayEntryInput = z.infer<typeof putawayEntrySchema>;
export type PutawayInput = z.infer<typeof putawaySchema>["body"];
