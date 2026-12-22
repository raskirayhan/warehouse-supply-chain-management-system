import * as z from "zod";
import { booleanQuery, uuidParam } from "../../utils/validation.js";

const productIdParam = z.object({
	id: uuidParam("product"),
});

const reorderItemSchema = z.object({
	warehouseId: uuidParam("warehouse"),
	reorderLevel: z.coerce
		.number()
		.int()
		.min(0, "Reorder level cannot be negative"),
	safetyStock: z.coerce
		.number()
		.int()
		.min(0, "Safety stock cannot be negative")
		.optional(),
});

const listProductsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["name", "sku", "salePrice", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		categoryId: uuidParam("category").optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createProductSchema = z.object({
	body: z.object({
		sku: z.string().trim().min(1, "SKU is required").max(100),
		barcode: z.string().trim().min(1).max(100).nullable().optional(),
		name: z.string().trim().min(1, "Product name is required").max(255),
		description: z.string().trim().max(4000).nullable().optional(),
		categoryId: uuidParam("category"),
		unitId: uuidParam("unit"),
		costPrice: z.coerce.number().min(0).nullable().optional(),
		salePrice: z.coerce.number().min(0, "Sale price cannot be negative"),
		trackBatches: z.boolean().optional(),
		imageUrl: z.string().trim().max(2048).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const updateProductSchema = z.object({
	params: productIdParam,
	body: z.object({
		sku: z.string().trim().min(1, "SKU cannot be empty").max(100).optional(),
		barcode: z.string().trim().min(1).max(100).nullable().optional(),
		name: z
			.string()
			.trim()
			.min(1, "Product name cannot be empty")
			.max(255)
			.optional(),
		description: z.string().trim().max(4000).nullable().optional(),
		categoryId: uuidParam("category").optional(),
		unitId: uuidParam("unit").optional(),
		costPrice: z.coerce.number().min(0).nullable().optional(),
		salePrice: z.coerce.number().min(0).optional(),
		trackBatches: z.boolean().optional(),
		imageUrl: z.string().trim().max(2048).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const productIdSchema = z.object({
	params: productIdParam,
});

const barcodeParamSchema = z.object({
	params: z.object({
		code: z.string().trim().min(1, "Barcode is required").max(100),
	}),
});

const setReorderLevelsSchema = z.object({
	params: productIdParam,
	body: z.union([
		z.object({ levels: z.array(reorderItemSchema).min(1) }),
		reorderItemSchema,
		z.array(reorderItemSchema).min(1),
	]),
});

export const productValidation = {
	listProductsSchema,
	createProductSchema,
	updateProductSchema,
	productIdSchema,
	barcodeParamSchema,
	setReorderLevelsSchema,
};

export type ListProductsQuery = z.infer<typeof listProductsSchema>["query"];
export type CreateProductInput = z.infer<typeof createProductSchema>["body"];
export type UpdateProductInput = z.infer<typeof updateProductSchema>["body"];
export type SetReorderLevelsInput = z.infer<
	typeof setReorderLevelsSchema
>["body"];
export type ReorderItemInput = z.infer<typeof reorderItemSchema>;
