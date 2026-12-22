import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { supplierService } from "./supplier.service.js";
import type { ListSuppliersQuery } from "./supplier.validation.js";

const listSuppliers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await supplierService.listSuppliers(
		req.query as unknown as ListSuppliersQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Suppliers retrieved successfully",
		data,
		meta,
	});
});

const createSupplier = catchAsync(async (req: Request, res: Response) => {
	const result = await supplierService.createSupplier(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Supplier created and invitation sent successfully",
		data: result,
	});
});

const getSupplier = catchAsync(async (req: Request, res: Response) => {
	const result = await supplierService.getSupplierById(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Supplier retrieved successfully",
		data: result,
	});
});

const updateSupplier = catchAsync(async (req: Request, res: Response) => {
	const result = await supplierService.updateSupplier(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Supplier updated successfully",
		data: result,
	});
});

const setSupplierProducts = catchAsync(async (req: Request, res: Response) => {
	const result = await supplierService.setSupplierProducts(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Supplier products updated successfully",
		data: result,
	});
});

export const supplierController = {
	listSuppliers,
	createSupplier,
	getSupplier,
	updateSupplier,
	setSupplierProducts,
};
