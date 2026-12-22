import type { Request, Response } from "express";
import httpStatus from "http-status";
import { AppError } from "../../errors/AppError.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { paymentService } from "./payment.service.js";
import type {
	CreatePaymentInput,
	ListPaymentsQuery,
	RefundPaymentInput,
} from "./payment.validation.js";

type RawBodyRequest = Request & { rawBody?: Buffer };

const listPayments = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await paymentService.listPayments(
		req.query as unknown as ListPaymentsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payments retrieved successfully",
		data,
		meta,
	});
});

const getPayment = catchAsync(async (req: Request, res: Response) => {
	const result = await paymentService.getPaymentById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payment retrieved successfully",
		data: result,
	});
});

const listInvoicePayments = catchAsync(async (req: Request, res: Response) => {
	const result = await paymentService.listInvoicePayments(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Invoice payments retrieved successfully",
		data: result,
	});
});

const createInvoicePayment = catchAsync(async (req: Request, res: Response) => {
	const result = await paymentService.createInvoicePayment(
		req.params.id as string,
		req.body as CreatePaymentInput,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message:
			result.method === "STRIPE" && result.stripeCheckoutUrl
				? "Stripe checkout session created successfully"
				: "Payment recorded successfully",
		data: result,
	});
});

const refundPayment = catchAsync(async (req: Request, res: Response) => {
	const result = await paymentService.refundPayment(
		req.params.id as string,
		req.body as RefundPaymentInput,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payment refunded successfully",
		data: result,
	});
});

const refundInvoicePayment = catchAsync(async (req: Request, res: Response) => {
	const result = await paymentService.refundPayment(
		req.params.paymentId as string,
		req.body as RefundPaymentInput,
		requireUser(req),
		req.params.id as string,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payment refunded successfully",
		data: result,
	});
});

const getStripeSettings = catchAsync(async (_req: Request, res: Response) => {
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Stripe settings retrieved successfully",
		data: paymentService.getStripeSettings(),
	});
});

const stripeWebhook = catchAsync(async (req: Request, res: Response) => {
	const signature = req.headers["stripe-signature"];
	const rawBody = (req as RawBodyRequest).rawBody;

	if (!rawBody) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Stripe webhook requires a raw request body",
		);
	}
	if (typeof signature !== "string" || !signature) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Stripe signature header is missing",
		);
	}

	const result = await paymentService.handleStripeWebhook(rawBody, signature);

	res.status(httpStatus.OK).json({ received: true, type: result.type });
});

export const paymentController = {
	listPayments,
	getPayment,
	listInvoicePayments,
	createInvoicePayment,
	refundPayment,
	refundInvoicePayment,
	getStripeSettings,
	stripeWebhook,
};
