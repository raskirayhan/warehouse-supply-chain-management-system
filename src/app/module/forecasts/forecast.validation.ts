import * as z from "zod";
import { uuidParam } from "../../utils/validation.js";

const listForecastsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(200).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z
			.enum(["productName", "forecast", "suggestedOrder", "available"])
			.optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		warehouseId: uuidParam("warehouse").optional(),
		productId: uuidParam("product").optional(),
	}),
});

export const forecastValidation = { listForecastsSchema };

export type ListForecastsQuery = z.infer<typeof listForecastsSchema>["query"];
