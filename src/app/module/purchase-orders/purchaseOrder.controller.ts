import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { purchaseOrderService } from "./purchaseOrder.service.js";
import type { ListPurchaseOrdersQuery } from "./purchaseOrder.validation.js";

const listPurchaseOrders = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await purchaseOrderService.listPurchaseOrders(
		req.query as unknown as ListPurchaseOrdersQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase orders retrieved successfully",
		data,
		meta,
	});
});

const createPurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.createPurchaseOrder(
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Purchase order created successfully",
		data: result,
	});
});

const getPurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.getPurchaseOrderById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order retrieved successfully",
		data: result,
	});
});

const updatePurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.updatePurchaseOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order updated successfully",
		data: result,
	});
});

const approvePurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const body = (req.body ?? {}) as { version?: number };
	const result = await purchaseOrderService.approvePurchaseOrder(
		req.params.id as string,
		body.version,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order approved successfully",
		data: result,
	});
});

const rejectPurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.rejectPurchaseOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order rejected and returned to draft",
		data: result,
	});
});

const sendPurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.sendPurchaseOrder(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order sent to supplier successfully",
		data: result,
	});
});

const confirmDeliveryDate = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.confirmDeliveryDate(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Delivery date confirmed successfully",
		data: result,
	});
});

const cancelPurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.cancelPurchaseOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order cancelled successfully",
		data: result,
	});
});

const closePurchaseOrder = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.closePurchaseOrder(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase order closed successfully",
		data: result,
	});
});

const rateSupplier = catchAsync(async (req: Request, res: Response) => {
	const result = await purchaseOrderService.rateSupplier(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Supplier rated successfully",
		data: result,
	});
});

export const purchaseOrderController = {
	listPurchaseOrders,
	createPurchaseOrder,
	getPurchaseOrder,
	updatePurchaseOrder,
	approvePurchaseOrder,
	rejectPurchaseOrder,
	sendPurchaseOrder,
	confirmDeliveryDate,
	cancelPurchaseOrder,
	closePurchaseOrder,
	rateSupplier,
};
