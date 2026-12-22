import * as z from "zod";
import { PurchaseOrderStatus } from "../../../generated/prisma/enums.js";
import {
	dateOnlySchema,
	dateSchema,
	uuidParam,
} from "../../utils/validation.js";

const purchaseOrderIdParam = z.object({
	id: uuidParam("purchase order"),
});

const poItemSchema = z.object({
	productId: uuidParam("product"),
	quantity: z.coerce
		.number()
		.int()
		.positive("Quantity must be greater than zero"),
	unitPrice: z.coerce.number().min(0, "Unit price cannot be negative"),
});

const poItemsSchema = z
	.array(poItemSchema)
	.min(1, "At least one item is required")
	.refine(
		(items) =>
			new Set(items.map((item) => item.productId)).size === items.length,
		"Duplicate products are not allowed in a purchase order",
	);

const listPurchaseOrdersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z
			.enum(["poNumber", "totalAmount", "expectedDate", "createdAt"])
			.optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(PurchaseOrderStatus).optional(),
		supplierId: uuidParam("supplier").optional(),
		warehouseId: uuidParam("warehouse").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const createPurchaseOrderSchema = z.object({
	body: z.object({
		supplierId: uuidParam("supplier"),
		warehouseId: uuidParam("warehouse"),
		expectedDate: dateOnlySchema.nullable().optional(),
		notes: z.string().trim().max(4000).nullable().optional(),
		items: poItemsSchema,
	}),
});

const updatePurchaseOrderSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		supplierId: uuidParam("supplier").optional(),
		warehouseId: uuidParam("warehouse").optional(),
		expectedDate: dateOnlySchema.nullable().optional(),
		notes: z.string().trim().max(4000).nullable().optional(),
		items: poItemsSchema.optional(),
	}),
});

const purchaseOrderIdSchema = z.object({
	params: purchaseOrderIdParam,
});

const transitionWithVersionSchema = z.object({
	params: purchaseOrderIdParam,
	body: z
		.object({
			version: z.coerce.number().int().min(0).optional(),
		})
		.optional(),
});

const rejectPurchaseOrderSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		reason: z.string().trim().min(1, "Rejection reason is required").max(2000),
	}),
});

const cancelPurchaseOrderSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		reason: z
			.string()
			.trim()
			.min(1, "Cancellation reason is required")
			.max(2000),
	}),
});

const closePurchaseOrderSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		reason: z.string().trim().max(2000).optional(),
	}),
});

const confirmDateSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		confirmedDeliveryDate: dateOnlySchema,
	}),
});

const rateSupplierSchema = z.object({
	params: purchaseOrderIdParam,
	body: z.object({
		rating: z.coerce
			.number()
			.int()
			.min(1, "Rating must be between 1 and 5")
			.max(5, "Rating must be between 1 and 5"),
		comment: z.string().trim().max(2000).nullable().optional(),
	}),
});

export const purchaseOrderValidation = {
	listPurchaseOrdersSchema,
	createPurchaseOrderSchema,
	updatePurchaseOrderSchema,
	purchaseOrderIdSchema,
	transitionWithVersionSchema,
	rejectPurchaseOrderSchema,
	cancelPurchaseOrderSchema,
	closePurchaseOrderSchema,
	confirmDateSchema,
	rateSupplierSchema,
};

export type ListPurchaseOrdersQuery = z.infer<
	typeof listPurchaseOrdersSchema
>["query"];
export type CreatePurchaseOrderInput = z.infer<
	typeof createPurchaseOrderSchema
>["body"];
export type UpdatePurchaseOrderInput = z.infer<
	typeof updatePurchaseOrderSchema
>["body"];
export type RejectPurchaseOrderInput = z.infer<
	typeof rejectPurchaseOrderSchema
>["body"];
export type CancelPurchaseOrderInput = z.infer<
	typeof cancelPurchaseOrderSchema
>["body"];
export type ClosePurchaseOrderInput = z.infer<
	typeof closePurchaseOrderSchema
>["body"];
export type ConfirmDateInput = z.infer<typeof confirmDateSchema>["body"];
export type RateSupplierInput = z.infer<typeof rateSupplierSchema>["body"];
