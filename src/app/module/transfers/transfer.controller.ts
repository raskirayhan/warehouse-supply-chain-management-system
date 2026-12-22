import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { transferService } from "./transfer.service.js";
import type { ListTransfersQuery } from "./transfer.validation.js";

const listTransfers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await transferService.listTransfers(
		req.query as unknown as ListTransfersQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfers retrieved successfully",
		data,
		meta,
	});
});

const createTransfer = catchAsync(async (req: Request, res: Response) => {
	const result = await transferService.createTransfer(
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Transfer requested successfully",
		data: result,
	});
});

const getTransfer = catchAsync(async (req: Request, res: Response) => {
	const result = await transferService.getTransferById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer retrieved successfully",
		data: result,
	});
});

const approveTransfer = catchAsync(async (req: Request, res: Response) => {
	const body = (req.body ?? {}) as { version?: number };
	const result = await transferService.approveTransfer(
		req.params.id as string,
		body.version,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer approved successfully",
		data: result,
	});
});

const rejectTransfer = catchAsync(async (req: Request, res: Response) => {
	const result = await transferService.rejectTransfer(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer rejected successfully",
		data: result,
	});
});

const cancelTransfer = catchAsync(async (req: Request, res: Response) => {
	const result = await transferService.cancelTransfer(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer cancelled successfully",
		data: result,
	});
});

const dispatchTransfer = catchAsync(async (req: Request, res: Response) => {
	const body = (req.body ?? {}) as { version?: number };
	const result = await transferService.dispatchTransfer(
		req.params.id as string,
		body.version,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer dispatched successfully",
		data: result,
	});
});

const receiveTransfer = catchAsync(async (req: Request, res: Response) => {
	const result = await transferService.receiveTransfer(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Transfer received successfully",
		data: result,
	});
});

export const transferController = {
	listTransfers,
	createTransfer,
	getTransfer,
	approveTransfer,
	rejectTransfer,
	cancelTransfer,
	dispatchTransfer,
	receiveTransfer,
};
