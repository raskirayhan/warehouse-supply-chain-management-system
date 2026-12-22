import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { salesOrderService } from "./salesOrder.service.js";
import type { ListSalesOrdersQuery } from "./salesOrder.validation.js";

const listSalesOrders = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await salesOrderService.listSalesOrders(
		req.query as unknown as ListSalesOrdersQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales orders retrieved successfully",
		data,
		meta,
	});
});

const createSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.createSalesOrder(
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Sales order created successfully",
		data: result,
	});
});

const getSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.getSalesOrderById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order retrieved successfully",
		data: result,
	});
});

const updateSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.updateSalesOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order updated successfully",
		data: result,
	});
});

const confirmSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const body = (req.body ?? {}) as { version?: number };
	const result = await salesOrderService.confirmSalesOrder(
		req.params.id as string,
		body.version,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order confirmed and stock reserved successfully",
		data: result,
	});
});

const cancelSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.cancelSalesOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order cancelled successfully",
		data: result,
	});
});

const getPickingList = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.getPickingList(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Picking list retrieved successfully",
		data: result,
	});
});

const pickScan = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.pickScan(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Item picked successfully",
		data: result,
	});
});

const packSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const body = (req.body ?? {}) as { version?: number };
	const result = await salesOrderService.packSalesOrder(
		req.params.id as string,
		body.version,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order packed successfully",
		data: result,
	});
});

const dispatchSalesOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await salesOrderService.dispatchSalesOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales order dispatched successfully",
		data: result,
	});
});

export const salesOrderController = {
	listSalesOrders,
	createSalesOrder,
	getSalesOrder,
	updateSalesOrder,
	confirmSalesOrder,
	cancelSalesOrder,
	getPickingList,
	pickScan,
	packSalesOrder,
	dispatchSalesOrder,
};
