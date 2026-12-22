import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { invoiceService } from "./invoice.service.js";
import type { ListInvoicesQuery } from "./invoice.validation.js";

const listInvoices = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await invoiceService.listInvoices(
		req.query as unknown as ListInvoicesQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Invoices retrieved successfully",
		data,
		meta,
	});
});

const getInvoice = catchAsync(async (req: Request, res: Response) => {
	const result = await invoiceService.getInvoiceById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Invoice retrieved successfully",
		data: result,
	});
});

const downloadInvoicePdf = catchAsync(async (req: Request, res: Response) => {
	const { fileName, buffer } = await invoiceService.buildInvoicePdf(
		req.params.id as string,
		requireUser(req),
	);

	res.setHeader("Content-Type", "application/pdf");
	res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
	res.send(buffer);
});

export const invoiceController = {
	listInvoices,
	getInvoice,
	downloadInvoicePdf,
};
