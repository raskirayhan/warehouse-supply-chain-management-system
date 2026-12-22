import * as z from "zod";
import {
	MovementType,
	PurchaseOrderStatus,
	SalesOrderStatus,
} from "../../../generated/prisma/enums.js";
import { booleanQuery, dateSchema, uuidParam } from "../../utils/validation.js";

export const reportTypes = [
	"stock",
	"movements",
	"dead-stock",
	"expiry",
	"purchases",
	"suppliers",
	"sales",
] as const;

const baseQuery = {
	page: z.coerce.number().int().positive().optional(),
	limit: z.coerce.number().int().positive().max(200).optional(),
	searchTerm: z.string().trim().min(1).optional(),
	sortOrder: z.enum(["asc", "desc"]).optional(),
};

const stockQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		categoryId: uuidParam("category").optional(),
		includeExpired: booleanQuery.optional(),
	}),
});

const movementsQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		type: z.enum(MovementType).optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const deadStockQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		days: z.coerce.number().int().positive().max(3650).optional(),
	}),
});

const expiryQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		days: z.coerce.number().int().min(0).max(3650).optional(),
	}),
});

const purchasesQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		supplierId: uuidParam("supplier").optional(),
		status: z.enum(PurchaseOrderStatus).optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const suppliersQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		supplierId: uuidParam("supplier").optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const salesQuerySchema = z.object({
	query: z.object({
		...baseQuery,
		warehouseId: uuidParam("warehouse").optional(),
		customerId: uuidParam("customer").optional(),
		status: z.enum(SalesOrderStatus).optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
	}),
});

const exportParamsSchema = z.object({
	type: z.enum(reportTypes),
});

const exportQuerySchema = z.object({
	query: z.object({
		format: z.enum(["xlsx", "pdf"]).default("xlsx"),
		searchTerm: z.string().trim().min(1).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
		categoryId: uuidParam("category").optional(),
		supplierId: uuidParam("supplier").optional(),
		customerId: uuidParam("customer").optional(),
		status: z
			.union([z.enum(PurchaseOrderStatus), z.enum(SalesOrderStatus)])
			.optional(),
		type: z.enum(MovementType).optional(),
		from: dateSchema.optional(),
		to: dateSchema.optional(),
		days: z.coerce.number().int().min(0).max(3650).optional(),
		includeExpired: booleanQuery.optional(),
	}),
});

export const reportValidation = {
	stockQuerySchema,
	movementsQuerySchema,
	deadStockQuerySchema,
	expiryQuerySchema,
	purchasesQuerySchema,
	suppliersQuerySchema,
	salesQuerySchema,
	exportSchema: z.object({
		params: exportParamsSchema,
		query: exportQuerySchema.shape.query,
	}),
};

export type ReportType = (typeof reportTypes)[number];
export type StockReportQuery = z.infer<typeof stockQuerySchema>["query"];
export type MovementsReportQuery = z.infer<
	typeof movementsQuerySchema
>["query"];
export type DeadStockReportQuery = z.infer<
	typeof deadStockQuerySchema
>["query"];
export type ExpiryReportQuery = z.infer<typeof expiryQuerySchema>["query"];
export type PurchasesReportQuery = z.infer<
	typeof purchasesQuerySchema
>["query"];
export type SuppliersReportQuery = z.infer<
	typeof suppliersQuerySchema
>["query"];
export type SalesReportQuery = z.infer<typeof salesQuerySchema>["query"];
export type ExportReportQuery = z.infer<typeof exportQuerySchema>["query"];
