import * as z from "zod";
import { TransferStatus } from "../../../generated/prisma/enums.js";
import { dateSchema, uuidParam } from "../../utils/validation.js";

const transferIdParam = z.object({
	id: uuidParam("transfer"),
});

const transferItemSchema = z.object({
	productId: uuidParam("product"),
	batchId: uuidParam("batch").nullable().optional(),
	quantity: z.coerce
		.number()
		.int()
		.positive("Quantity must be greater than zero"),
});

const transferItemsSchema = z
	.array(transferItemSchema)
	.min(1, "At least one item is required")
	.refine(
		(items) =>
			new Set(items.map((item) => `${item.productId}:${item.batchId ?? ""}`))
				.size === items.length,
		"Duplicate product and batch combinations are not allowed",
	);

const listTransfersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["transferNumber", "status", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(TransferStatus).optional(),
		sourceId: uuidParam("warehouse").optional(),
		destinationId: uuidParam("warehouse").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const createTransferSchema = z.object({
	body: z.object({
		sourceWarehouseId: uuidParam("source warehouse"),
		destinationWarehouseId: uuidParam("destination warehouse"),
		notes: z.string().trim().max(4000).nullable().optional(),
		items: transferItemsSchema,
	}),
});

const transferIdSchema = z.object({ params: transferIdParam });

const transferVersionBodySchema = z
	.object({
		version: z.coerce.number().int().min(0).optional(),
	})
	.optional();

const transferTransitionSchema = z.object({
	params: transferIdParam,
	body: transferVersionBodySchema,
});

const transferReasonSchema = z.object({
	params: transferIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		reason: z.string().trim().min(1, "Reason is required").max(2000),
	}),
});

const receiveEntrySchema = z
	.object({
		transferItemId: uuidParam("transfer item").optional(),
		productId: uuidParam("product").optional(),
		batchId: uuidParam("batch").nullable().optional(),
		receivedQuantity: z.coerce.number().int().min(0).optional(),
		damagedQuantity: z.coerce.number().int().min(0).optional(),
		locationId: uuidParam("location").optional(),
		differenceReason: z.string().trim().max(2000).nullable().optional(),
	})
	.refine(
		(entry) => Boolean(entry.transferItemId || entry.productId),
		"Each receive entry must include transferItemId or productId",
	);

const receiveTransferSchema = z.object({
	params: transferIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		defaultLocationId: uuidParam("location").optional(),
		items: z.array(receiveEntrySchema).min(1).optional(),
	}),
});

export const transferValidation = {
	listTransfersSchema,
	createTransferSchema,
	transferIdSchema,
	transferTransitionSchema,
	transferReasonSchema,
	receiveTransferSchema,
};

export type ListTransfersQuery = z.infer<typeof listTransfersSchema>["query"];
export type CreateTransferInput = z.infer<typeof createTransferSchema>["body"];
export type TransferReasonInput = z.infer<typeof transferReasonSchema>["body"];
export type ReceiveEntryInput = z.infer<typeof receiveEntrySchema>;
export type ReceiveTransferInput = z.infer<
	typeof receiveTransferSchema
>["body"];
