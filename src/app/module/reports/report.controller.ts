import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { reportService } from "./report.service.js";
import type {
	DeadStockReportQuery,
	ExpiryReportQuery,
	ExportReportQuery,
	MovementsReportQuery,
	PurchasesReportQuery,
	ReportType,
	SalesReportQuery,
	StockReportQuery,
	SuppliersReportQuery,
} from "./report.validation.js";

const stock = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.stockReport(
		req.query as unknown as StockReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Stock report retrieved successfully",
		data,
		meta,
	});
});

const movements = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.movementsReport(
		req.query as unknown as MovementsReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Stock movement report retrieved successfully",
		data,
		meta,
	});
});

const deadStock = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.deadStockReport(
		req.query as unknown as DeadStockReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Dead stock report retrieved successfully",
		data,
		meta,
	});
});

const expiry = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.expiryReport(
		req.query as unknown as ExpiryReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Expiry report retrieved successfully",
		data,
		meta,
	});
});

const purchases = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.purchasesReport(
		req.query as unknown as PurchasesReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Purchase report retrieved successfully",
		data,
		meta,
	});
});

const suppliers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.suppliersReport(
		req.query as unknown as SuppliersReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Supplier performance report retrieved successfully",
		data,
		meta,
	});
});

const sales = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await reportService.salesReport(
		req.query as unknown as SalesReportQuery,
		requireUser(req),
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Sales report retrieved successfully",
		data,
		meta,
	});
});

const exportReport = catchAsync(async (req: Request, res: Response) => {
	const type = req.params.type as ReportType;
	const { fileName, contentType, buffer } = await reportService.exportReport(
		type,
		req.query as unknown as ExportReportQuery,
		requireUser(req),
	);

	res.setHeader("Content-Type", contentType);
	res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
	res.send(buffer);
});

export const reportController = {
	stock,
	movements,
	deadStock,
	expiry,
	purchases,
	suppliers,
	sales,
	exportReport,
};
