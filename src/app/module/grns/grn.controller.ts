import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { grnService } from "./grn.service.js";
import type { ListGrnsQuery } from "./grn.validation.js";

const listGrns = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await grnService.listGrns(
		req.query as unknown as ListGrnsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "GRNs retrieved successfully",
		data,
		meta,
	});
});

const createGrn = catchAsync(async (req: Request, res: Response) => {
	const result = await grnService.createGrn(req.body, requireUser(req));

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "GRN submitted successfully",
		data: result,
	});
});

const getGrn = catchAsync(async (req: Request, res: Response) => {
	const result = await grnService.getGrnById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "GRN retrieved successfully",
		data: result,
	});
});

const reviewGrn = catchAsync(async (req: Request, res: Response) => {
	const result = await grnService.reviewGrn(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "GRN reviewed successfully",
		data: result,
	});
});

const putawayGrn = catchAsync(async (req: Request, res: Response) => {
	const result = await grnService.putawayGrn(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "GRN putaway completed successfully",
		data: result,
	});
});

export const grnController = {
	listGrns,
	createGrn,
	getGrn,
	reviewGrn,
	putawayGrn,
};
