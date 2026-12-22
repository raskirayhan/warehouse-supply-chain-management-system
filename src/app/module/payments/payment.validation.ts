import * as z from "zod";
import {
	PaymentMethod,
	PaymentStatus,
} from "../../../generated/prisma/enums.js";
import { dateSchema, uuidParam } from "../../utils/validation.js";

const invoiceIdParam = z.object({ id: uuidParam("invoice") });
const paymentIdParam = z.object({ id: uuidParam("payment") });
const invoicePaymentIdParam = z.object({
	id: uuidParam("invoice"),
	paymentId: uuidParam("payment"),
});

const listPaymentsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["createdAt", "paidAt", "amount"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		status: z.enum(PaymentStatus).optional(),
		method: z.enum(PaymentMethod).optional(),
		invoiceId: uuidParam("invoice").optional(),
		customerId: uuidParam("customer").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const createPaymentSchema = z.object({
	params: invoiceIdParam,
	body: z
		.object({
			amount: z.coerce.number().positive().max(1_000_000_000).optional(),
			method: z.enum(PaymentMethod).default(PaymentMethod.STRIPE),
			reference: z.string().trim().min(1).max(255).optional(),
			notes: z.string().trim().max(2000).optional(),
			idempotencyKey: z.string().trim().min(1).max(255).optional(),
			successUrl: z.string().trim().url().max(2048).optional(),
			cancelUrl: z.string().trim().url().max(2048).optional(),
		})
		.superRefine((data, ctx) => {
			if (
				data.method !== PaymentMethod.STRIPE &&
				data.method !== PaymentMethod.CASH &&
				!data.reference
			) {
				ctx.addIssue({
					code: "custom",
					path: ["reference"],
					message:
						"A reference is required for bank transfer or mobile banking payments",
				});
			}
		}),
});

const invoicePaymentsSchema = z.object({
	params: invoiceIdParam,
});

const paymentIdSchema = z.object({
	params: paymentIdParam,
});

const invoicePaymentIdSchema = z.object({
	params: invoicePaymentIdParam,
});

const refundPaymentSchema = z.object({
	params: paymentIdParam,
	body: z.object({
		amount: z.coerce.number().positive().max(1_000_000_000).optional(),
		reason: z
			.enum(["duplicate", "fraudulent", "requested_by_customer"])
			.optional(),
		notes: z.string().trim().max(2000).optional(),
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
	}),
});

const refundInvoicePaymentSchema = z.object({
	params: invoicePaymentIdParam,
	body: refundPaymentSchema.shape.body,
});

export const paymentValidation = {
	listPaymentsSchema,
	createPaymentSchema,
	invoicePaymentsSchema,
	paymentIdSchema,
	invoicePaymentIdSchema,
	refundPaymentSchema,
	refundInvoicePaymentSchema,
};

export type ListPaymentsQuery = z.infer<typeof listPaymentsSchema>["query"];
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>["body"];
export type RefundPaymentInput = z.infer<typeof refundPaymentSchema>["body"];
