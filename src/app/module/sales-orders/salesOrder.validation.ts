import * as z from "zod";
import { SalesOrderStatus } from "../../../generated/prisma/enums.js";
import { dateSchema, uuidParam } from "../../utils/validation.js";

const salesOrderIdParam = z.object({
	id: uuidParam("sales order"),
});

const salesOrderItemSchema = z.object({
	productId: uuidParam("product"),
	quantity: z.coerce
		.number()
		.int()
		.positive("Quantity must be greater than zero"),
	unitPrice: z.coerce
		.number()
		.min(0, "Unit price cannot be negative")
		.optional(),
});

const salesOrderItemsSchema = z
	.array(salesOrderItemSchema)
	.min(1, "At least one item is required")
	.refine(
		(items) =>
			new Set(items.map((item) => item.productId)).size === items.length,
		"Duplicate products are not allowed in a sales order",
	);

const listSalesOrdersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["orderNumber", "totalAmount", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(SalesOrderStatus).optional(),
		customerId: uuidParam("customer").optional(),
		warehouseId: uuidParam("warehouse").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const createSalesOrderSchema = z.object({
	body: z.object({
		customerId: uuidParam("customer").optional(),
		warehouseId: uuidParam("warehouse"),
		notes: z.string().trim().max(4000).nullable().optional(),
		items: salesOrderItemsSchema,
	}),
});

const updateSalesOrderSchema = z.object({
	params: salesOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		warehouseId: uuidParam("warehouse").optional(),
		notes: z.string().trim().max(4000).nullable().optional(),
		items: salesOrderItemsSchema.optional(),
	}),
});

const salesOrderIdSchema = z.object({
	params: salesOrderIdParam,
});

const orderTransitionSchema = z.object({
	params: salesOrderIdParam,
	body: z
		.object({
			version: z.coerce.number().int().min(0).optional(),
		})
		.optional(),
});

const cancelSalesOrderSchema = z.object({
	params: salesOrderIdParam,
	body: z.object({
		version: z.coerce.number().int().min(0).optional(),
		reason: z
			.string()
			.trim()
			.min(1, "Cancellation reason is required")
			.max(2000),
	}),
});

const pickScanSchema = z.object({
	params: salesOrderIdParam,
	body: z
		.object({
			barcode: z.string().trim().min(1).max(100).optional(),
			productId: uuidParam("product").optional(),
			quantity: z.coerce.number().int().positive().optional(),
		})
		.refine(
			(data) => Boolean(data.barcode) !== Boolean(data.productId),
			"Provide exactly one of barcode or productId",
		),
});

const dispatchSalesOrderSchema = z.object({
	params: salesOrderIdParam,
	body: z.object({
		driverId: uuidParam("driver"),
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
		version: z.coerce.number().int().min(0).optional(),
	}),
});

export const salesOrderValidation = {
	listSalesOrdersSchema,
	createSalesOrderSchema,
	updateSalesOrderSchema,
	salesOrderIdSchema,
	orderTransitionSchema,
	cancelSalesOrderSchema,
	pickScanSchema,
	dispatchSalesOrderSchema,
};

export type ListSalesOrdersQuery = z.infer<
	typeof listSalesOrdersSchema
>["query"];
export type CreateSalesOrderInput = z.infer<
	typeof createSalesOrderSchema
>["body"];
export type UpdateSalesOrderInput = z.infer<
	typeof updateSalesOrderSchema
>["body"];
export type CancelSalesOrderInput = z.infer<
	typeof cancelSalesOrderSchema
>["body"];
export type PickScanInput = z.infer<typeof pickScanSchema>["body"];
export type DispatchSalesOrderInput = z.infer<
	typeof dispatchSalesOrderSchema
>["body"];
