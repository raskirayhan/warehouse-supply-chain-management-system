import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { inventoryService } from "./inventory.service.js";
import type {
	ListInventoryQuery,
	ListMovementsQuery,
} from "./inventory.validation.js";

const listInventory = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await inventoryService.listInventory(
		req.query as unknown as ListInventoryQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Inventory retrieved successfully",
		data,
		meta,
	});
});

const listMovements = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await inventoryService.listMovements(
		req.query as unknown as ListMovementsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Stock movements retrieved successfully",
		data,
		meta,
	});
});

const adjustStock = catchAsync(async (req: Request, res: Response) => {
	const result = await inventoryService.adjustStock(req.body, requireUser(req));

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Stock adjusted successfully",
		data: result,
	});
});

export const inventoryController = {
	listInventory,
	listMovements,
	adjustStock,
};
