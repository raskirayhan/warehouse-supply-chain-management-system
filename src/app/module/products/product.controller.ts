import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { productService } from "./product.service.js";
import type {
	ListProductsQuery,
	SetReorderLevelsInput,
} from "./product.validation.js";

const listProducts = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await productService.listProducts(
		req.query as unknown as ListProductsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Products retrieved successfully",
		data,
		meta,
	});
});

const createProduct = catchAsync(async (req: Request, res: Response) => {
	const result = await productService.createProduct(req.body, requireUser(req));

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Product created successfully",
		data: result,
	});
});

const getProduct = catchAsync(async (req: Request, res: Response) => {
	const result = await productService.getProductById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Product retrieved successfully",
		data: result,
	});
});

const updateProduct = catchAsync(async (req: Request, res: Response) => {
	const result = await productService.updateProduct(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Product updated successfully",
		data: result,
	});
});

const barcodeLookup = catchAsync(async (req: Request, res: Response) => {
	const result = await productService.barcodeLookup(
		req.params.code as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Product retrieved successfully",
		data: result,
	});
});

const setReorderLevels = catchAsync(async (req: Request, res: Response) => {
	const result = await productService.setReorderLevels(
		req.params.id as string,
		req.body as SetReorderLevelsInput,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Reorder levels updated successfully",
		data: result,
	});
});

export const productController = {
	listProducts,
	createProduct,
	getProduct,
	updateProduct,
	barcodeLookup,
	setReorderLevels,
};
