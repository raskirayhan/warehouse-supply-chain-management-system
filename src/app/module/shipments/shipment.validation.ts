import * as z from "zod";
import { ProofType, ShipmentStatus } from "../../../generated/prisma/enums.js";
import { dateSchema, uuidParam } from "../../utils/validation.js";

const shipmentIdParam = z.object({
	id: uuidParam("shipment"),
});

const listShipmentsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["shipmentNumber", "status", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(ShipmentStatus).optional(),
		driverId: uuidParam("driver").optional(),
		warehouseId: uuidParam("warehouse").optional(),
	}),
});

const shipmentIdSchema = z.object({
	params: shipmentIdParam,
});

const updateStatusSchema = z.object({
	params: shipmentIdParam,
	body: z
		.object({
			status: z.enum([
				ShipmentStatus.IN_TRANSIT,
				ShipmentStatus.OUT_FOR_DELIVERY,
				ShipmentStatus.FAILED,
			]),
			reason: z.string().trim().max(2000).optional(),
			idempotencyKey: z.string().trim().min(1).max(255).optional(),
		})
		.refine(
			(data) => data.status !== ShipmentStatus.FAILED || Boolean(data.reason),
			{
				message: "A reason is required when marking a delivery as failed",
				path: ["reason"],
			},
		),
});

const proofSchema = z.object({
	params: shipmentIdParam,
	body: z.object({
		proofType: z.enum(ProofType),
		proofUrl: z.string().trim().min(1).max(2048).optional(),
		receivedByName: z.string().trim().min(1).max(255).optional(),
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
	}),
});

const rescheduleSchema = z.object({
	params: shipmentIdParam,
	body: z.object({
		rescheduledFor: dateSchema,
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
	}),
});

const returnItemSchema = z
	.object({
		salesOrderItemId: uuidParam("sales order item").optional(),
		productId: uuidParam("product").optional(),
		goodQuantity: z.coerce.number().int().min(0).optional(),
		damagedQuantity: z.coerce.number().int().min(0).optional(),
		locationId: uuidParam("location").optional(),
		batchId: uuidParam("batch").nullable().optional(),
	})
	.refine(
		(item) => Boolean(item.salesOrderItemId) !== Boolean(item.productId),
		"Provide exactly one of salesOrderItemId or productId per return item",
	);

const returnSchema = z.object({
	params: shipmentIdParam,
	body: z.object({
		defaultLocationId: uuidParam("location").optional(),
		returnNote: z.string().trim().max(4000).optional(),
		items: z
			.array(returnItemSchema)
			.min(1, "At least one return item is required"),
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
	}),
});

export const shipmentValidation = {
	listShipmentsSchema,
	shipmentIdSchema,
	updateStatusSchema,
	proofSchema,
	rescheduleSchema,
	returnSchema,
};

export type ListShipmentsQuery = z.infer<typeof listShipmentsSchema>["query"];
export type UpdateShipmentStatusInput = z.infer<
	typeof updateStatusSchema
>["body"];
export type ProofInput = z.infer<typeof proofSchema>["body"];
export type RescheduleInput = z.infer<typeof rescheduleSchema>["body"];
export type ReturnShipmentInput = z.infer<typeof returnSchema>["body"];
