import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { dashboardService } from "./dashboard.service.js";

const getDashboard = catchAsync(async (req: Request, res: Response) => {
	const result = await dashboardService.getDashboard(requireUser(req));

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Dashboard retrieved successfully",
		data: result,
	});
});

export const dashboardController = { getDashboard };
