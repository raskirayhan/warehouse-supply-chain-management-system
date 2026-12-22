import * as z from "zod";
import { booleanQuery, uuidParam } from "../../utils/validation.js";

const supplierIdParam = z.object({
	id: uuidParam("supplier"),
});

const supplierProductSchema = z.object({
	productId: uuidParam("product"),
	unitPrice: z.coerce.number().min(0, "Unit price cannot be negative"),
	leadTimeDays: z.coerce.number().int().min(0, "Lead time cannot be negative"),
	isActive: z.boolean().optional(),
});

const listSuppliersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["companyName", "averageRating", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createSupplierSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1).max(255).optional(),
		email: z
			.string()
			.trim()
			.min(1, "Email is required")
			.max(255)
			.email("Invalid email address"),
		companyName: z.string().trim().min(1, "Company name is required").max(255),
		contactPerson: z.string().trim().max(255).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		address: z.string().trim().max(2000).nullable().optional(),
		paymentTerms: z.string().trim().max(255).nullable().optional(),
	}),
});

const updateSupplierSchema = z.object({
	params: supplierIdParam,
	body: z.object({
		name: z.string().trim().min(1).max(255).optional(),
		email: z
			.string()
			.trim()
			.min(1)
			.max(255)
			.email("Invalid email address")
			.optional(),
		companyName: z.string().trim().min(1).max(255).optional(),
		contactPerson: z.string().trim().max(255).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		address: z.string().trim().max(2000).nullable().optional(),
		paymentTerms: z.string().trim().max(255).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const supplierIdSchema = z.object({
	params: supplierIdParam,
});

const setSupplierProductsSchema = z.object({
	params: supplierIdParam,
	body: z.union([
		z.object({
			products: z.array(supplierProductSchema),
		}),
		z.array(supplierProductSchema),
	]),
});

export const supplierValidation = {
	listSuppliersSchema,
	createSupplierSchema,
	updateSupplierSchema,
	supplierIdSchema,
	setSupplierProductsSchema,
};

export type ListSuppliersQuery = z.infer<typeof listSuppliersSchema>["query"];
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>["body"];
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>["body"];
export type SupplierProductInput = z.infer<typeof supplierProductSchema>;
export type SetSupplierProductsInput = z.infer<
	typeof setSupplierProductsSchema
>["body"];
