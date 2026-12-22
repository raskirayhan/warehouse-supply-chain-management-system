import * as z from "zod";
import { booleanQuery, uuidParam } from "../../utils/validation.js";

const customerIdParam = z.object({
	id: uuidParam("customer"),
});

const listCustomersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["name", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createCustomerSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Name is required").max(255),
		email: z
			.string()
			.trim()
			.min(1, "Email is required")
			.max(255)
			.email("Invalid email address"),
		contactPerson: z.string().trim().max(255).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		billingAddress: z.string().trim().max(2000).nullable().optional(),
		deliveryAddresses: z.array(z.string().trim().min(1).max(1000)).optional(),
	}),
});

const updateCustomerSchema = z.object({
	params: customerIdParam,
	body: z.object({
		name: z.string().trim().min(1).max(255).optional(),
		email: z
			.string()
			.trim()
			.min(1)
			.max(255)
			.email("Invalid email address")
			.optional(),
		contactPerson: z.string().trim().max(255).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		billingAddress: z.string().trim().max(2000).nullable().optional(),
		deliveryAddresses: z
			.array(z.string().trim().min(1).max(1000))
			.nullable()
			.optional(),
		isActive: z.boolean().optional(),
	}),
});

const customerIdSchema = z.object({
	params: customerIdParam,
});

export const customerValidation = {
	listCustomersSchema,
	createCustomerSchema,
	updateCustomerSchema,
	customerIdSchema,
};

export type ListCustomersQuery = z.infer<typeof listCustomersSchema>["query"];
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>["body"];
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>["body"];
