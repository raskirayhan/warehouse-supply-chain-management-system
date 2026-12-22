import httpStatus from "http-status";
import type Stripe from "stripe";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	InvoiceStatus,
	PaymentMethod,
	PaymentStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToOrder, emitToUser } from "../../lib/socket.js";
import {
	constructStripeEvent,
	getStripe,
	getStripeCurrency,
	isStripeConfigured,
	toStripeAmount,
} from "../../lib/stripe.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreatePaymentInput,
	ListPaymentsQuery,
	RefundPaymentInput,
} from "./payment.validation.js";

const paymentInclude = {
	recordedBy: {
		select: { id: true, name: true, email: true, role: true },
	},
	invoice: {
		select: {
			id: true,
			invoiceNumber: true,
			status: true,
			totalAmount: true,
			paidAmount: true,
			refundRequired: true,
			customerId: true,
			salesOrderId: true,
			customer: {
				select: {
					id: true,
					name: true,
					userId: true,
					user: { select: { id: true, name: true, email: true } },
				},
			},
		},
	},
} satisfies Prisma.PaymentInclude;

const paymentListInclude = {
	recordedBy: {
		select: { id: true, name: true, email: true, role: true },
	},
} satisfies Prisma.PaymentInclude;

const roundMoney = (value: number) =>
	Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const getAllowedFrontendUrl = (value: string) => {
	try {
		return new URL(value).origin;
	} catch {
		return null;
	}
};

const validateRedirectUrl = (value: string) => {
	const allowedOrigin = getAllowedFrontendUrl(config.frontend_url);
	const redirect = new URL(value);

	if (!allowedOrigin || redirect.origin !== allowedOrigin) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Payment redirect URL must use the configured frontend origin",
		);
	}

	return value;
};

const amountOf = (value: Prisma.Decimal | number | string | null | undefined) =>
	Number(value ?? 0);

const computeInvoiceStatus = (
	total: number,
	paid: number,
	current: InvoiceStatus,
): InvoiceStatus => {
	if (current === InvoiceStatus.VOID) return InvoiceStatus.VOID;
	if (paid <= 0) return InvoiceStatus.UNPAID;
	if (paid + 0.005 >= total) return InvoiceStatus.PAID;
	return InvoiceStatus.PARTIALLY_PAID;
};

const validatePaymentAmount = (amount: number, outstanding: number) => {
	if (!Number.isFinite(amount) || amount <= 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Payment amount must be greater than zero",
		);
	}

	const rounded = roundMoney(amount);
	if (rounded > outstanding + 0.005) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Payment amount cannot exceed the outstanding balance of ${outstanding.toFixed(2)}`,
		);
	}

	return rounded;
};

const getInvoiceForPayment = async (invoiceId: string, user: RequestUser) => {
	const invoice = await prisma.invoice.findUnique({
		where: { id: invoiceId },
		select: {
			id: true,
			invoiceNumber: true,
			status: true,
			totalAmount: true,
			paidAmount: true,
			refundRequired: true,
			customerId: true,
			salesOrderId: true,
			customer: {
				select: {
					id: true,
					name: true,
					userId: true,
					user: { select: { id: true, name: true, email: true } },
				},
			},
		},
	});

	if (!invoice) {
		throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
	}

	if (
		user.role === UserRole.CUSTOMER &&
		invoice.customer.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You do not have access to this invoice",
		);
	}

	return invoice;
};

const assertPaymentAccess = (
	payment: { invoice: { customer: { userId: string } } },
	user: RequestUser,
) => {
	if (
		user.role === UserRole.CUSTOMER &&
		payment.invoice.customer.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You do not have access to this payment",
		);
	}
};

const getPaymentById = async (id: string, user: RequestUser) => {
	const payment = await prisma.payment.findUnique({
		where: { id },
		include: paymentInclude,
	});
	if (!payment) {
		throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
	}

	assertPaymentAccess(payment, user);
	return payment;
};

const listPayments = async (query: ListPaymentsQuery, _user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const andFilters: Prisma.PaymentWhereInput[] = [];

	if (query.status) andFilters.push({ status: query.status });
	if (query.method) andFilters.push({ method: query.method });
	if (query.invoiceId) andFilters.push({ invoiceId: query.invoiceId });
	if (query.customerId) {
		andFilters.push({ invoice: { customerId: query.customerId } });
	}
	if (query.from || query.to) {
		andFilters.push({
			createdAt: {
				...(query.from ? { gte: query.from } : {}),
				...(query.to ? { lte: query.to } : {}),
			},
		});
	}
	if (query.searchTerm) {
		andFilters.push({
			OR: [
				{
					reference: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					invoice: {
						invoiceNumber: {
							contains: query.searchTerm,
							mode: "insensitive",
						},
					},
				},
				{
					invoice: {
						customer: {
							name: {
								contains: query.searchTerm,
								mode: "insensitive",
							},
						},
					},
				},
			],
		});
	}

	const where: Prisma.PaymentWhereInput =
		andFilters.length > 0 ? { AND: andFilters } : {};

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.PaymentOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.payment.count({ where }),
		prisma.payment.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: paymentInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const listInvoicePayments = async (invoiceId: string, user: RequestUser) => {
	await getInvoiceForPayment(invoiceId, user);

	const data = await prisma.payment.findMany({
		where: { invoiceId },
		orderBy: { createdAt: "desc" },
		include: paymentListInclude,
	});

	return data;
};

const notifyPaymentUpdate = async (payload: {
	customerUserId?: string;
	salesOrderId?: string;
	paymentId: string;
	invoiceId: string;
	title: string;
	message: string;
	status: PaymentStatus;
	amount: number;
}) => {
	const data = {
		paymentId: payload.paymentId,
		invoiceId: payload.invoiceId,
		status: payload.status,
		amount: payload.amount,
	};

	if (payload.customerUserId) {
		await notifyUsers({
			userIds: [payload.customerUserId],
			type: "SALES",
			title: payload.title,
			message: payload.message,
			data,
		}).catch(() => undefined);
		emitToUser(payload.customerUserId, "payment:updated", data);
	}

	if (payload.salesOrderId) {
		emitToOrder(payload.salesOrderId, "payment:updated", data);
	}
};

const createManualPayment = async (
	invoice: Awaited<ReturnType<typeof getInvoiceForPayment>>,
	payload: CreatePaymentInput,
	user: RequestUser,
	amount: number,
) => {
	const reference = payload.reference?.trim();
	if (
		(payload.method === PaymentMethod.BANK_TRANSFER ||
			payload.method === PaymentMethod.MOBILE_BANKING) &&
		!reference
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"A reference is required for bank transfer or mobile banking payments",
		);
	}

	const result = await prisma.$transaction(async (tx) => {
		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "Invoice" WHERE id = ${invoice.id} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
		}

		const current = await tx.invoice.findUnique({
			where: { id: invoice.id },
			include: {
				customer: { select: { userId: true } },
			},
		});
		if (!current) {
			throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
		}
		if (current.status === InvoiceStatus.VOID) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Payments cannot be recorded against a void invoice",
			);
		}

		const total = amountOf(current.totalAmount);
		const paid = amountOf(current.paidAmount);
		const outstanding = roundMoney(total - paid);
		const finalAmount = validatePaymentAmount(amount, outstanding);

		const payment = await tx.payment.create({
			data: {
				invoiceId: current.id,
				amount: finalAmount.toFixed(2),
				currency: getStripeCurrency(),
				method: payload.method,
				status: PaymentStatus.SUCCEEDED,
				reference: reference ?? null,
				notes: payload.notes ?? null,
				idempotencyKey: payload.idempotencyKey ?? null,
				recordedById: user.userId,
				paidAt: new Date(),
			},
		});

		const newPaid = roundMoney(paid + finalAmount);
		const updatedInvoice = await tx.invoice.update({
			where: { id: current.id },
			data: {
				paidAmount: newPaid.toFixed(2),
				status: computeInvoiceStatus(total, newPaid, current.status),
			},
		});

		return { payment, invoice: updatedInvoice };
	});

	await notifyPaymentUpdate({
		customerUserId: invoice.customer.userId,
		salesOrderId: invoice.salesOrderId,
		paymentId: result.payment.id,
		invoiceId: invoice.id,
		title: "Payment received",
		message: `Payment of ${amount.toFixed(2)} was recorded for invoice ${invoice.invoiceNumber}.`,
		status: result.payment.status,
		amount: Number(result.payment.amount),
	});

	return getPaymentById(result.payment.id, user);
};

const createStripeCheckout = async (
	invoice: Awaited<ReturnType<typeof getInvoiceForPayment>>,
	payload: CreatePaymentInput,
	user: RequestUser,
	amount: number,
) => {
	// Fail fast with a clear 503 when Stripe is not configured instead of
	// creating an orphaned PENDING payment row.
	getStripe();

	const payment = await prisma.$transaction(async (tx) => {
		await tx.$queryRaw`
			SELECT pg_advisory_xact_lock(hashtext(${`stripe-payment:${invoice.id}`})::bigint)
		`;

		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "Invoice" WHERE id = ${invoice.id} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
		}

		const current = await tx.invoice.findUnique({
			where: { id: invoice.id },
		});
		if (!current) {
			throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
		}
		if (current.status === InvoiceStatus.VOID) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Payments cannot be started for a void invoice",
			);
		}

		const total = amountOf(current.totalAmount);
		const paid = amountOf(current.paidAmount);
		const outstanding = roundMoney(total - paid);
		const finalAmount = validatePaymentAmount(amount, outstanding);

		if (payload.idempotencyKey) {
			const existing = await tx.payment.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existing) {
				if (existing.invoiceId !== current.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another invoice",
					);
				}
				return existing;
			}
		}

		const pending = await tx.payment.findFirst({
			where: {
				invoiceId: current.id,
				method: PaymentMethod.STRIPE,
				status: PaymentStatus.PENDING,
			},
			orderBy: { createdAt: "desc" },
		});
		if (
			pending?.stripeCheckoutUrl &&
			Math.abs(Number(pending.amount) - finalAmount) < 0.005 &&
			(!payload.idempotencyKey ||
				pending.idempotencyKey === payload.idempotencyKey)
		) {
			return pending;
		}
		if (pending) {
			await tx.payment.update({
				where: { id: pending.id },
				data: {
					status: PaymentStatus.FAILED,
					failureReason: "Replaced by a new Stripe checkout attempt",
				},
			});
		}

		return tx.payment.create({
			data: {
				invoiceId: current.id,
				amount: finalAmount.toFixed(2),
				currency: getStripeCurrency(),
				method: PaymentMethod.STRIPE,
				status: PaymentStatus.PENDING,
				notes: payload.notes ?? null,
				idempotencyKey: payload.idempotencyKey ?? null,
				recordedById: user.userId,
			},
		});
	});

	if (payment.status !== PaymentStatus.PENDING || payment.stripeCheckoutUrl) {
		return getPaymentById(payment.id, user);
	}

	const metadata = {
		paymentId: payment.id,
		invoiceId: invoice.id,
		customerId: invoice.customerId,
	};
	const successUrl =
		payload.successUrl ??
		`${config.frontend_url}/invoices/${invoice.id}?payment=success&session_id={CHECKOUT_SESSION_ID}`;
	const cancelUrl =
		payload.cancelUrl ??
		`${config.frontend_url}/invoices/${invoice.id}?payment=cancelled`;

	const safeSuccessUrl = validateRedirectUrl(successUrl);
	const safeCancelUrl = validateRedirectUrl(cancelUrl);

	try {
		const session = await getStripe().checkout.sessions.create(
			{
				mode: "payment",
				customer_email: invoice.customer.user.email,
				client_reference_id: invoice.id,
				line_items: [
					{
						price_data: {
							currency: getStripeCurrency(),
							product_data: {
								name: `Invoice ${invoice.invoiceNumber}`,
								description: `Payment for sales order ${invoice.salesOrderId}`,
							},
							unit_amount: toStripeAmount(Number(payment.amount)),
						},
						quantity: 1,
					},
				],
				success_url: safeSuccessUrl,
				cancel_url: safeCancelUrl,
				metadata,
				payment_intent_data: { metadata },
			},
			{ idempotencyKey: `checkout:${payment.id}` },
		);

		await prisma.payment.update({
			where: { id: payment.id },
			data: {
				stripeCheckoutSessionId: session.id,
				stripeCheckoutUrl: session.url,
				reference: session.id,
			},
		});

		return getPaymentById(payment.id, user);
	} catch (error) {
		await prisma.payment
			.update({
				where: { id: payment.id },
				data: {
					status: PaymentStatus.FAILED,
					failureReason:
						error instanceof Error
							? error.message
							: "Unable to create Stripe checkout session",
				},
			})
			.catch(() => undefined);

		throw new AppError(
			httpStatus.BAD_GATEWAY,
			"Unable to start Stripe checkout. Please try again.",
		);
	}
};

const createInvoicePayment = async (
	invoiceId: string,
	payload: CreatePaymentInput,
	user: RequestUser,
) => {
	const invoice = await getInvoiceForPayment(invoiceId, user);

	if (
		user.role === UserRole.CUSTOMER &&
		payload.method !== PaymentMethod.STRIPE
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Customers can only pay online using Stripe",
		);
	}

	if (payload.idempotencyKey) {
		const existing = await prisma.payment.findUnique({
			where: { idempotencyKey: payload.idempotencyKey },
		});
		if (existing) {
			if (existing.invoiceId !== invoice.id) {
				throw new AppError(
					httpStatus.CONFLICT,
					"Idempotency key was already used for another invoice",
				);
			}
			return getPaymentById(existing.id, user);
		}
	}

	if (invoice.status === InvoiceStatus.VOID) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Payments cannot be recorded against a void invoice",
		);
	}

	const total = amountOf(invoice.totalAmount);
	const paid = amountOf(invoice.paidAmount);
	const outstanding = roundMoney(total - paid);
	const requestedAmount = payload.amount ?? outstanding;
	const amount = validatePaymentAmount(requestedAmount, outstanding);

	if (payload.method === PaymentMethod.STRIPE) {
		return createStripeCheckout(invoice, payload, user, amount);
	}

	return createManualPayment(invoice, payload, user, amount);
};

const refundPayment = async (
	paymentId: string,
	payload: RefundPaymentInput,
	user: RequestUser,
	invoiceId?: string,
) => {
	if (user.role === UserRole.CUSTOMER) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Customers cannot refund payments",
		);
	}

	const result = await prisma.$transaction(async (tx) => {
		await tx.$queryRaw`
			SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE
		`;
		const fresh = await tx.payment.findUnique({
			where: { id: paymentId },
			include: {
				invoice: {
					include: {
						customer: { select: { userId: true } },
					},
				},
			},
		});
		if (!fresh) {
			throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
		}
		if (invoiceId && fresh.invoiceId !== invoiceId) {
			throw new AppError(
				httpStatus.NOT_FOUND,
				"Payment not found for this invoice",
			);
		}
		if (fresh.method !== PaymentMethod.STRIPE) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Only Stripe payments can be refunded through the payment gateway",
			);
		}
		if (
			fresh.status !== PaymentStatus.SUCCEEDED &&
			fresh.status !== PaymentStatus.PARTIALLY_REFUNDED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only successful payments can be refunded",
			);
		}
		if (!fresh.stripePaymentIntentId) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Stripe payment intent is missing for this payment",
			);
		}

		const currentRefunded = amountOf(fresh.refundedAmount);
		const refundable = roundMoney(amountOf(fresh.amount) - currentRefunded);
		const refundAmount = validatePaymentAmount(
			payload.amount ?? refundable,
			refundable,
		);

		const refund = await getStripe().refunds.create(
			{
				payment_intent: fresh.stripePaymentIntentId,
				amount: toStripeAmount(refundAmount),
				reason: payload.reason,
				metadata: {
					paymentId: fresh.id,
					invoiceId: fresh.invoiceId,
				},
			},
			{
				idempotencyKey:
					payload.idempotencyKey ??
					`refund:${fresh.id}:${currentRefunded.toFixed(2)}:${refundAmount.toFixed(2)}`,
			},
		);

		const invoice = fresh.invoice;
		const total = amountOf(invoice.totalAmount);
		const paid = amountOf(invoice.paidAmount);
		const newRefunded = roundMoney(currentRefunded + refundAmount);
		const newPaid = roundMoney(Math.max(0, paid - refundAmount));
		const paymentStatus =
			newRefunded + 0.005 >= amountOf(fresh.amount)
				? PaymentStatus.REFUNDED
				: PaymentStatus.PARTIALLY_REFUNDED;
		const invoiceStatus =
			invoice.status === InvoiceStatus.VOID
				? InvoiceStatus.VOID
				: computeInvoiceStatus(total, newPaid, invoice.status);

		const updatedPayment = await tx.payment.update({
			where: { id: fresh.id },
			data: {
				refundedAmount: newRefunded.toFixed(2),
				status: paymentStatus,
				stripeRefundId: refund.id,
				refundedAt: new Date(),
				notes: payload.notes ?? fresh.notes,
			},
		});

		await tx.invoice.update({
			where: { id: invoice.id },
			data: {
				paidAmount: newPaid.toFixed(2),
				status: invoiceStatus,
				refundRequired:
					invoice.status === InvoiceStatus.VOID
						? newPaid > 0
						: invoice.refundRequired,
			},
		});

		return {
			payment: updatedPayment,
			invoice,
			refundAmount,
		};
	});

	await notifyPaymentUpdate({
		customerUserId: result.invoice.customer.userId,
		salesOrderId: result.invoice.salesOrderId,
		paymentId: result.payment.id,
		invoiceId: result.invoice.id,
		title: "Refund processed",
		message: `A refund of ${result.refundAmount.toFixed(2)} was processed for invoice ${result.invoice.invoiceNumber}.`,
		status: result.payment.status,
		amount: result.refundAmount,
	});

	return getPaymentById(result.payment.id, user);
};

const stripeId = (value: unknown) => {
	if (typeof value === "string") return value;
	if (
		value &&
		typeof value === "object" &&
		"id" in value &&
		typeof (value as { id?: unknown }).id === "string"
	) {
		return (value as { id: string }).id;
	}
	return undefined;
};

const findStripePayment = async (input: {
	paymentId?: string;
	sessionId?: string;
	paymentIntentId?: string;
}) => {
	const filters: Prisma.PaymentWhereInput[] = [];
	if (input.paymentId) filters.push({ id: input.paymentId });
	if (input.sessionId) {
		filters.push({ stripeCheckoutSessionId: input.sessionId });
	}
	if (input.paymentIntentId) {
		filters.push({ stripePaymentIntentId: input.paymentIntentId });
	}
	if (filters.length === 0) return null;

	return prisma.payment.findFirst({ where: { OR: filters } });
};

const settleStripePayment = async (input: {
	paymentId?: string;
	sessionId?: string;
	paymentIntentId?: string;
	chargeId?: string;
}) => {
	const payment = await findStripePayment(input);
	if (!payment) return { handled: false as const };

	const outcome = await prisma.$transaction(
		async (
			tx,
		): Promise<
			| { handled: true; alreadyProcessed: true }
			| {
					handled: true;
					alreadyProcessed: false;
					paymentId: string;
					invoiceId: string;
					invoiceNumber: string;
					customerUserId: string;
					salesOrderId: string;
					amount: number;
					applied: number;
					refundAmount: number;
					paymentStatus: PaymentStatus;
			  }
		> => {
			await tx.$queryRaw`
			SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE
		`;
			const fresh = await tx.payment.findUnique({
				where: { id: payment.id },
			});
			if (!fresh) {
				throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
			}
			if (
				fresh.status === PaymentStatus.SUCCEEDED ||
				fresh.status === PaymentStatus.PARTIALLY_REFUNDED ||
				fresh.status === PaymentStatus.REFUNDED
			) {
				return { handled: true as const, alreadyProcessed: true };
			}

			await tx.$queryRaw`
			SELECT id FROM "Invoice" WHERE id = ${fresh.invoiceId} FOR UPDATE
		`;
			const invoice = await tx.invoice.findUnique({
				where: { id: fresh.invoiceId },
				include: { customer: { select: { userId: true } } },
			});
			if (!invoice) {
				throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
			}

			const amount = amountOf(fresh.amount);
			const total = amountOf(invoice.totalAmount);
			const paid = amountOf(invoice.paidAmount);
			let applied = amount;
			let refundAmount = 0;

			if (invoice.status === InvoiceStatus.VOID) {
				applied = 0;
				refundAmount = amount;
			} else {
				const outstanding = roundMoney(total - paid);
				if (amount > outstanding + 0.005) {
					applied = Math.max(0, outstanding);
					refundAmount = roundMoney(amount - applied);
				}
			}

			const newPaid = roundMoney(paid + applied);
			const invoiceStatus =
				invoice.status === InvoiceStatus.VOID
					? InvoiceStatus.VOID
					: computeInvoiceStatus(total, newPaid, invoice.status);

			const updatedPayment = await tx.payment.update({
				where: { id: fresh.id },
				data: {
					status: PaymentStatus.SUCCEEDED,
					paidAt: new Date(),
					stripePaymentIntentId:
						input.paymentIntentId ?? fresh.stripePaymentIntentId,
					stripeCheckoutSessionId:
						input.sessionId ?? fresh.stripeCheckoutSessionId,
					stripeChargeId: input.chargeId ?? fresh.stripeChargeId,
					failureReason: null,
				},
			});

			await tx.invoice.update({
				where: { id: invoice.id },
				data: {
					paidAmount: newPaid.toFixed(2),
					status: invoiceStatus,
					refundRequired: refundAmount > 0 ? true : invoice.refundRequired,
				},
			});

			return {
				handled: true as const,
				alreadyProcessed: false,
				paymentId: fresh.id,
				invoiceId: invoice.id,
				invoiceNumber: invoice.invoiceNumber,
				customerUserId: invoice.customer.userId,
				salesOrderId: invoice.salesOrderId,
				amount,
				applied,
				refundAmount,
				paymentStatus: updatedPayment.status,
			};
		},
	);

	if (outcome.handled && "paymentId" in outcome && !outcome.alreadyProcessed) {
		await notifyPaymentUpdate({
			customerUserId: outcome.customerUserId,
			salesOrderId: outcome.salesOrderId,
			paymentId: outcome.paymentId,
			invoiceId: outcome.invoiceId,
			title: "Payment received",
			message:
				outcome.refundAmount > 0
					? `Payment of ${outcome.amount.toFixed(2)} was received for invoice ${outcome.invoiceNumber}. ${outcome.refundAmount.toFixed(2)} is flagged for refund.`
					: `Payment of ${outcome.amount.toFixed(2)} was received for invoice ${outcome.invoiceNumber}.`,
			status: outcome.paymentStatus,
			amount: outcome.amount,
		});
	}

	return outcome;
};

const failStripePayment = async (input: {
	paymentId?: string;
	sessionId?: string;
	paymentIntentId?: string;
	reason?: string;
}) => {
	const payment = await findStripePayment(input);
	if (!payment) return { handled: false as const };
	if (
		payment.status === PaymentStatus.SUCCEEDED ||
		payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
		payment.status === PaymentStatus.REFUNDED
	) {
		return { handled: true as const };
	}

	await prisma.payment.updateMany({
		where: {
			id: payment.id,
			status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
		},
		data: {
			status: PaymentStatus.FAILED,
			failureReason: input.reason ?? "Stripe payment failed",
		},
	});

	return { handled: true as const };
};

const handleStripeWebhook = async (rawBody: Buffer, signature: string) => {
	const event = constructStripeEvent(rawBody, signature);

	switch (event.type) {
		case "checkout.session.completed": {
			const session = event.data.object as Stripe.Checkout.Session;
			if (
				session.payment_status !== "paid" &&
				session.payment_status !== "no_payment_required"
			) {
				return { received: true as const, type: event.type };
			}
			await settleStripePayment({
				paymentId: session.metadata?.paymentId,
				sessionId: session.id,
				paymentIntentId: stripeId(session.payment_intent),
			});
			break;
		}
		case "checkout.session.async_payment_succeeded": {
			const session = event.data.object as Stripe.Checkout.Session;
			await settleStripePayment({
				paymentId: session.metadata?.paymentId,
				sessionId: session.id,
				paymentIntentId: stripeId(session.payment_intent),
			});
			break;
		}
		case "checkout.session.async_payment_failed": {
			const session = event.data.object as Stripe.Checkout.Session;
			await failStripePayment({
				paymentId: session.metadata?.paymentId,
				sessionId: session.id,
				reason: "Stripe async payment failed",
			});
			break;
		}
		case "payment_intent.succeeded": {
			const paymentIntent = event.data.object as Stripe.PaymentIntent;
			await settleStripePayment({
				paymentId: paymentIntent.metadata?.paymentId,
				paymentIntentId: paymentIntent.id,
				chargeId: stripeId(paymentIntent.latest_charge),
			});
			break;
		}
		case "payment_intent.payment_failed": {
			const paymentIntent = event.data.object as Stripe.PaymentIntent;
			await failStripePayment({
				paymentId: paymentIntent.metadata?.paymentId,
				paymentIntentId: paymentIntent.id,
				reason:
					paymentIntent.last_payment_error?.message ?? "Stripe payment failed",
			});
			break;
		}
		case "payment_intent.canceled": {
			const paymentIntent = event.data.object as Stripe.PaymentIntent;
			await failStripePayment({
				paymentId: paymentIntent.metadata?.paymentId,
				paymentIntentId: paymentIntent.id,
				reason: "Stripe payment intent was canceled",
			});
			break;
		}
		case "checkout.session.expired": {
			const session = event.data.object as Stripe.Checkout.Session;
			await failStripePayment({
				paymentId: session.metadata?.paymentId,
				sessionId: session.id,
				reason: "Stripe Checkout session expired",
			});
			break;
		}
		default:
			break;
	}

	return { received: true as const, type: event.type };
};

const getStripeSettings = () => ({
	configured: isStripeConfigured(),
	webhookConfigured: Boolean(config.stripe_webhook_secret),
	publishableKey: config.stripe_publishable_key,
	currency: getStripeCurrency(),
});

export const paymentService = {
	listPayments,
	getPaymentById,
	listInvoicePayments,
	createInvoicePayment,
	refundPayment,
	handleStripeWebhook,
	getStripeSettings,
};
