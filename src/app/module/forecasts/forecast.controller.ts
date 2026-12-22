import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { forecastService } from "./forecast.service.js";
import type { ListForecastsQuery } from "./forecast.validation.js";

const listForecasts = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await forecastService.listForecasts(
		req.query as unknown as ListForecastsQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Forecast suggestions retrieved successfully",
		data,
		meta,
	});
});

export const forecastController = { listForecasts };
