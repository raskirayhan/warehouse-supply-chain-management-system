import * as z from "zod";
import { InvoiceStatus } from "../../../generated/prisma/enums.js";
import { uuidParam } from "../../utils/validation.js";

const listInvoicesSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z
			.enum(["invoiceNumber", "totalAmount", "issuedAt", "createdAt"])
			.optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(InvoiceStatus).optional(),
		customerId: uuidParam("customer").optional(),
	}),
});

const invoiceIdSchema = z.object({
	params: z.object({ id: uuidParam("invoice") }),
});

export const invoiceValidation = {
	listInvoicesSchema,
	invoiceIdSchema,
};

export type ListInvoicesQuery = z.infer<typeof listInvoicesSchema>["query"];
