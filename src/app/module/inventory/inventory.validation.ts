import * as z from "zod";
import { MovementType } from "../../../generated/prisma/enums.js";
import { dateSchema, uuidParam } from "../../utils/validation.js";

const idParam = (label: string) => z.object({ id: uuidParam(label) });

const listInventorySchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z
			.enum(["quantityOnHand", "quantityReserved", "createdAt"])
			.optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		locationId: uuidParam("location").optional(),
		batchId: uuidParam("batch").optional(),
	}),
});

const listMovementsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["createdAt", "quantity"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		type: z.enum(MovementType).optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const adjustmentSchema = z.object({
	body: z
		.object({
			warehouseId: uuidParam("warehouse"),
			locationId: uuidParam("location"),
			productId: uuidParam("product"),
			batchId: uuidParam("batch").nullable().optional(),
			newQuantity: z.coerce
				.number()
				.int()
				.min(0, "Quantity cannot be negative")
				.optional(),
			quantityChange: z.coerce
				.number()
				.int()
				.refine((value) => value !== 0, "Quantity change cannot be zero")
				.optional(),
			reason: z
				.string()
				.trim()
				.min(1, "Adjustment reason is required")
				.max(1000),
			note: z.string().trim().max(2000).optional(),
		})
		.refine(
			(data) =>
				(data.newQuantity !== undefined) !==
				(data.quantityChange !== undefined),
			{
				message: "Provide exactly one of newQuantity or quantityChange",
				path: ["newQuantity"],
			},
		),
});

export const inventoryValidation = {
	listInventorySchema,
	listMovementsSchema,
	adjustmentSchema,
	inventoryIdSchema: z.object({ params: idParam("inventory") }),
};

export type ListInventoryQuery = z.infer<typeof listInventorySchema>["query"];
export type ListMovementsQuery = z.infer<typeof listMovementsSchema>["query"];
export type AdjustmentInput = z.infer<typeof adjustmentSchema>["body"];
