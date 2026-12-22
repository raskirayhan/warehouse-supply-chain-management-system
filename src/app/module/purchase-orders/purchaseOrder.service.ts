import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	PurchaseOrderStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { sendEmail } from "../../lib/mailer.js";
import { drawPdfTable, generatePdfBuffer } from "../../lib/pdf.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { generateDocNumber } from "../../utils/sequence.js";
import { isDateOnlyInPast } from "../../utils/validation.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	CancelPurchaseOrderInput,
	ClosePurchaseOrderInput,
	ConfirmDateInput,
	CreatePurchaseOrderInput,
	ListPurchaseOrdersQuery,
	RateSupplierInput,
	RejectPurchaseOrderInput,
	UpdatePurchaseOrderInput,
} from "./purchaseOrder.validation.js";

type Tx = Prisma.TransactionClient;

const purchaseOrderInclude = {
	supplier: {
		select: {
			id: true,
			userId: true,
			companyName: true,
			contactPerson: true,
			phone: true,
			address: true,
			paymentTerms: true,
			averageRating: true,
			user: { select: { id: true, name: true, email: true } },
		},
	},
	warehouse: { select: { id: true, name: true, code: true } },
	createdBy: { select: { id: true, name: true, email: true } },
	approvedBy: { select: { id: true, name: true, email: true } },
	ratedBy: { select: { id: true, name: true, email: true } },
	items: {
		include: {
			product: {
				select: {
					id: true,
					name: true,
					sku: true,
					barcode: true,
					trackBatches: true,
					unit: { select: { id: true, name: true, abbreviation: true } },
				},
			},
		},
	},
	grns: {
		select: {
			id: true,
			grnNumber: true,
			status: true,
			requiresReview: true,
			createdAt: true,
			reviewedAt: true,
		},
	},
} satisfies Prisma.PurchaseOrderInclude;

const lockPurchaseOrder = async (tx: Tx, id: string) => {
	const locked = await tx.$queryRaw<Array<{ id: string }>>`
		SELECT id FROM "PurchaseOrder" WHERE id = ${id} FOR UPDATE
	`;
	if (locked.length === 0) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}
	const po = await tx.purchaseOrder.findUnique({
		where: { id },
		include: { items: true },
	});
	if (!po) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}
	return po;
};

const assertVersion = (
	expected: number | undefined,
	actual: number,
	label = "Purchase order",
) => {
	if (expected !== undefined && expected !== actual) {
		throw new AppError(
			httpStatus.CONFLICT,
			`${label} was modified by another user. Please refresh and try again.`,
		);
	}
};

const assertCanView = async (
	po: { warehouseId: string; supplierId: string; supplier: { userId: string } },
	user: RequestUser,
) => {
	if (user.role === UserRole.SUPPLIER) {
		if (po.supplier.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this purchase order",
			);
		}
		return;
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		await assertWarehouseAccess(user, po.warehouseId);
	}
};

const recalcTotal = (items: Array<{ quantity: number; unitPrice: number }>) =>
	Number(
		items
			.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
			.toFixed(2),
	);

const validateItems = async (
	items: Array<{ productId: string; quantity: number; unitPrice: number }>,
) => {
	const productIds = items.map((item) => item.productId);
	const products = await prisma.product.findMany({
		where: { id: { in: productIds } },
		select: { id: true, name: true, isActive: true },
	});

	if (products.length !== productIds.length) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"One or more selected products do not exist",
		);
	}

	for (const product of products) {
		if (!product.isActive) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`Inactive product "${product.name}" cannot be added to a purchase order`,
			);
		}
	}
};

const ensureSupplierAndWarehouse = async (
	supplierId: string,
	warehouseId: string,
) => {
	const [supplier, warehouse] = await Promise.all([
		prisma.supplier.findUnique({
			where: { id: supplierId },
			select: { id: true, isActive: true },
		}),
		prisma.warehouse.findUnique({
			where: { id: warehouseId },
			select: { id: true, isActive: true },
		}),
	]);

	if (!supplier) {
		throw new AppError(httpStatus.BAD_REQUEST, "Supplier not found");
	}
	if (!supplier.isActive) {
		throw new AppError(httpStatus.BAD_REQUEST, "Supplier is inactive");
	}
	if (!warehouse) {
		throw new AppError(httpStatus.BAD_REQUEST, "Warehouse not found");
	}
	if (!warehouse.isActive) {
		throw new AppError(httpStatus.BAD_REQUEST, "Warehouse is inactive");
	}
};

const getPurchaseOrderById = async (id: string, user: RequestUser) => {
	const po = await prisma.purchaseOrder.findUnique({
		where: { id },
		include: purchaseOrderInclude,
	});

	if (!po) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	await assertCanView(po, user);
	return po;
};

const listPurchaseOrders = async (
	query: ListPurchaseOrdersQuery,
	user: RequestUser,
) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.PurchaseOrderWhereInput = {};

	if (user.role === UserRole.SUPPLIER) {
		const supplier = await prisma.supplier.findUnique({
			where: { userId: user.userId },
			select: { id: true },
		});
		if (!supplier) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.supplierId = supplier.id;
	} else if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const scopeIds = await getWarehouseScopeIds(user);
		if (!scopeIds || scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouseId = { in: scopeIds };
	}

	if (query.status) where.status = query.status;
	if (query.supplierId) where.supplierId = query.supplierId;
	if (query.warehouseId) {
		if (
			user.role === UserRole.WAREHOUSE_MANAGER ||
			user.role === UserRole.WAREHOUSE_STAFF
		) {
			await assertWarehouseAccess(user, query.warehouseId);
		}
		where.warehouseId = query.warehouseId;
	}

	if (query.from || query.to) {
		where.createdAt = {
			...(query.from ? { gte: query.from } : {}),
			...(query.to ? { lte: query.to } : {}),
		};
	}

	if (query.searchTerm) {
		where.OR = [
			{ poNumber: { contains: query.searchTerm, mode: "insensitive" } },
			{
				supplier: {
					companyName: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
			},
			{
				warehouse: {
					name: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.PurchaseOrderOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.purchaseOrder.count({ where }),
		prisma.purchaseOrder.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: purchaseOrderInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createPurchaseOrder = async (
	payload: CreatePurchaseOrderInput,
	user: RequestUser,
) => {
	await ensureSupplierAndWarehouse(payload.supplierId, payload.warehouseId);
	await validateItems(payload.items);

	if (payload.expectedDate && isDateOnlyInPast(payload.expectedDate)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Expected date cannot be in the past",
		);
	}

	const totalAmount = recalcTotal(payload.items);

	const po = await prisma.purchaseOrder.create({
		data: {
			poNumber: generateDocNumber("PO"),
			supplierId: payload.supplierId,
			warehouseId: payload.warehouseId,
			expectedDate: payload.expectedDate ?? null,
			notes: payload.notes ?? null,
			totalAmount,
			createdById: user.userId,
			items: {
				create: payload.items.map((item) => ({
					productId: item.productId,
					quantity: item.quantity,
					unitPrice: item.unitPrice,
				})),
			},
		},
		include: purchaseOrderInclude,
	});

	return po;
};

const updatePurchaseOrder = async (
	id: string,
	payload: UpdatePurchaseOrderInput,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (po.status !== PurchaseOrderStatus.DRAFT) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only draft purchase orders can be edited",
			);
		}

		assertVersion(payload.version, po.version);

		const supplierId = payload.supplierId ?? po.supplierId;
		const warehouseId = payload.warehouseId ?? po.warehouseId;

		if (payload.supplierId || payload.warehouseId) {
			await ensureSupplierAndWarehouse(supplierId, warehouseId);
		}

		if (payload.expectedDate && isDateOnlyInPast(payload.expectedDate)) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Expected date cannot be in the past",
			);
		}

		let totalAmount = Number(po.totalAmount);
		if (payload.items) {
			await validateItems(payload.items);
			totalAmount = recalcTotal(payload.items);
			await tx.purchaseOrderItem.deleteMany({
				where: { purchaseOrderId: id },
			});
			await tx.purchaseOrderItem.createMany({
				data: payload.items.map((item) => ({
					purchaseOrderId: id,
					productId: item.productId,
					quantity: item.quantity,
					unitPrice: item.unitPrice,
				})),
			});
		}

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				supplierId,
				warehouseId,
				...(payload.expectedDate !== undefined
					? { expectedDate: payload.expectedDate }
					: {}),
				...(payload.notes !== undefined ? { notes: payload.notes } : {}),
				totalAmount,
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}
	void user;
	return updated;
};

const approvePurchaseOrder = async (
	id: string,
	version: number | undefined,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (po.status !== PurchaseOrderStatus.DRAFT) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only draft purchase orders can be approved",
			);
		}

		if (po.createdById === user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You cannot approve your own purchase order",
			);
		}

		assertVersion(version, po.version);

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				status: PurchaseOrderStatus.APPROVED,
				approvedById: user.userId,
				approvedAt: new Date(),
				rejectionReason: null,
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	if (updated.createdById !== user.userId) {
		await notifyUsers({
			userIds: [updated.createdById],
			type: "PURCHASE",
			title: `Purchase order ${updated.poNumber} approved`,
			message: `Purchase order ${updated.poNumber} has been approved by ${user.name}.`,
			data: { purchaseOrderId: updated.id },
		}).catch(() => undefined);
	}

	return updated;
};

const rejectPurchaseOrder = async (
	id: string,
	payload: RejectPurchaseOrderInput,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (po.status !== PurchaseOrderStatus.APPROVED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only approved purchase orders can be rejected",
			);
		}

		assertVersion(payload.version, po.version);

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				status: PurchaseOrderStatus.DRAFT,
				rejectionReason: payload.reason,
				approvedById: null,
				approvedAt: null,
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	await notifyUsers({
		userIds: [updated.createdById],
		type: "PURCHASE",
		title: `Purchase order ${updated.poNumber} rejected`,
		message: `Purchase order ${updated.poNumber} was returned to draft. Reason: ${payload.reason}`,
		data: { purchaseOrderId: updated.id },
	}).catch(() => undefined);

	void user;
	return updated;
};

const buildPurchaseOrderPdf = async (po: {
	id: string;
	poNumber: string;
	status: string;
	expectedDate: Date | null;
	confirmedDeliveryDate: Date | null;
	totalAmount: unknown;
	notes: string | null;
	supplier: {
		companyName: string;
		contactPerson: string | null;
		phone: string | null;
		address: string | null;
	};
	warehouse: { name: string; code: string };
	items: Array<{
		quantity: number;
		unitPrice: unknown;
		product: { name: string; sku: string };
	}>;
}) => {
	const company = await prisma.company.findFirst();

	return generatePdfBuffer((doc) => {
		doc
			.font("Helvetica-Bold")
			.fontSize(18)
			.text(company?.name ?? "StockFlow");
		doc
			.font("Helvetica")
			.fontSize(9)
			.text(company?.address ?? "");
		if (company?.phone || company?.email) {
			doc.text([company?.phone, company?.email].filter(Boolean).join(" | "));
		}
		doc.moveDown();
		doc.font("Helvetica-Bold").fontSize(14).text("PURCHASE ORDER");
		doc.font("Helvetica").fontSize(10);
		doc.text(`PO Number: ${po.poNumber}`);
		doc.text(`Status: ${po.status}`);
		doc.text(
			`Expected Date: ${po.expectedDate ? po.expectedDate.toISOString().slice(0, 10) : "N/A"}`,
		);
		if (po.confirmedDeliveryDate) {
			doc.text(
				`Confirmed Delivery Date: ${po.confirmedDeliveryDate.toISOString().slice(0, 10)}`,
			);
		}
		doc.moveDown();
		doc.font("Helvetica-Bold").text("Supplier");
		doc.font("Helvetica");
		doc.text(po.supplier.companyName);
		if (po.supplier.contactPerson) doc.text(po.supplier.contactPerson);
		if (po.supplier.phone) doc.text(po.supplier.phone);
		if (po.supplier.address) doc.text(po.supplier.address);
		doc.moveDown();
		doc.font("Helvetica-Bold").text("Destination Warehouse");
		doc.font("Helvetica");
		doc.text(`${po.warehouse.name} (${po.warehouse.code})`);
		doc.moveDown();

		drawPdfTable(
			doc,
			[
				{ header: "Product", key: "product", width: 200 },
				{ header: "SKU", key: "sku", width: 90 },
				{ header: "Qty", key: "quantity", width: 60, align: "right" },
				{ header: "Unit Price", key: "unitPrice", width: 80, align: "right" },
				{ header: "Line Total", key: "lineTotal", width: 85, align: "right" },
			],
			po.items.map((item) => {
				const unitPrice = Number(item.unitPrice);
				return {
					product: item.product.name,
					sku: item.product.sku,
					quantity: item.quantity,
					unitPrice: unitPrice.toFixed(2),
					lineTotal: (unitPrice * item.quantity).toFixed(2),
				};
			}),
		);

		doc
			.font("Helvetica-Bold")
			.fontSize(11)
			.text(`Total: ${Number(po.totalAmount).toFixed(2)}`, {
				align: "right",
			});
		if (po.notes) {
			doc.moveDown();
			doc.font("Helvetica-Bold").fontSize(10).text("Notes");
			doc.font("Helvetica").text(po.notes);
		}
	});
};

const sendPurchaseOrder = async (id: string, user: RequestUser) => {
	const po = await prisma.$transaction(async (tx) => {
		const locked = await lockPurchaseOrder(tx, id);

		if (locked.status !== PurchaseOrderStatus.APPROVED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only approved purchase orders can be sent to the supplier",
			);
		}

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				status: PurchaseOrderStatus.SENT,
				sentAt: new Date(),
				version: locked.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!po) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	const company = await prisma.company.findFirst();
	const pdf = await buildPurchaseOrderPdf(po);

	await sendEmail({
		to: po.supplier.user.email,
		subject: `Purchase Order ${po.poNumber} from ${company?.name ?? "StockFlow"}`,
		text: `Hello ${po.supplier.contactPerson ?? po.supplier.companyName},\n\nPlease find attached purchase order ${po.poNumber}. Kindly confirm the delivery date in the StockFlow supplier portal.\n\nThank you.`,
		html: `<p>Hello ${po.supplier.contactPerson ?? po.supplier.companyName},</p><p>Please find attached purchase order <strong>${po.poNumber}</strong>. Kindly confirm the delivery date in the StockFlow supplier portal.</p>`,
		attachments: [
			{
				filename: `${po.poNumber}.pdf`,
				content: pdf,
				contentType: "application/pdf",
			},
		],
	});

	await notifyUsers({
		userIds: [po.supplier.user.id],
		type: "PURCHASE",
		title: `Purchase order ${po.poNumber} sent`,
		message: `A purchase order ${po.poNumber} has been sent to you. Please confirm the delivery date.`,
		data: { purchaseOrderId: po.id },
	}).catch(() => undefined);

	void user;
	return po;
};

const confirmDeliveryDate = async (
	id: string,
	payload: ConfirmDateInput,
	user: RequestUser,
) => {
	if (isDateOnlyInPast(payload.confirmedDeliveryDate)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Confirmed delivery date cannot be in the past",
		);
	}

	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);
		const supplier = await tx.supplier.findUnique({
			where: { id: po.supplierId },
			select: { userId: true },
		});

		if (!supplier || supplier.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this purchase order",
			);
		}

		if (
			po.status !== PurchaseOrderStatus.SENT &&
			po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Delivery date can only be confirmed for a sent purchase order",
			);
		}

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				confirmedDeliveryDate: payload.confirmedDeliveryDate,
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	return updated;
};

const cancelPurchaseOrder = async (
	id: string,
	payload: CancelPurchaseOrderInput,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (
			po.status !== PurchaseOrderStatus.DRAFT &&
			po.status !== PurchaseOrderStatus.APPROVED &&
			po.status !== PurchaseOrderStatus.SENT
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Purchase order cannot be cancelled after goods have been received",
			);
		}

		const grnCount = await tx.gRN.count({
			where: { purchaseOrderId: id },
		});
		if (grnCount > 0) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Purchase order cannot be cancelled after a GRN has been created",
			);
		}

		assertVersion(payload.version, po.version);

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				status: PurchaseOrderStatus.CANCELLED,
				cancellationReason: payload.reason,
				cancelledAt: new Date(),
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	if (updated.status === PurchaseOrderStatus.CANCELLED) {
		await notifyUsers({
			userIds: [updated.supplier.user.id],
			type: "PURCHASE",
			title: `Purchase order ${updated.poNumber} cancelled`,
			message: `Purchase order ${updated.poNumber} has been cancelled.`,
			data: { purchaseOrderId: updated.id },
		}).catch(() => undefined);
	}

	void user;
	return updated;
};

const closePurchaseOrder = async (
	id: string,
	payload: ClosePurchaseOrderInput,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (po.status === PurchaseOrderStatus.PARTIALLY_RECEIVED) {
			if (!payload.reason) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"A reason is required to close a partially received purchase order",
				);
			}
		} else if (po.status !== PurchaseOrderStatus.RECEIVED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only received or partially received purchase orders can be closed",
			);
		}

		assertVersion(payload.version, po.version);

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				status: PurchaseOrderStatus.CLOSED,
				closeReason: payload.reason ?? null,
				closedAt: new Date(),
				version: po.version + 1,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	await notifyUsers({
		userIds: [updated.createdById],
		type: "PURCHASE",
		title: `Purchase order ${updated.poNumber} closed`,
		message: `Purchase order ${updated.poNumber} has been closed.`,
		data: { purchaseOrderId: updated.id },
	}).catch(() => undefined);

	void user;
	return updated;
};

const rateSupplier = async (
	id: string,
	payload: RateSupplierInput,
	user: RequestUser,
) => {
	const updated = await prisma.$transaction(async (tx) => {
		const po = await lockPurchaseOrder(tx, id);

		if (po.status !== PurchaseOrderStatus.CLOSED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Supplier can only be rated after the purchase order is closed",
			);
		}

		if (po.supplierRating !== null) {
			throw new AppError(
				httpStatus.CONFLICT,
				"This purchase order has already been rated",
			);
		}

		await tx.purchaseOrder.update({
			where: { id },
			data: {
				supplierRating: payload.rating,
				supplierRatingComment: payload.comment ?? null,
				ratedById: user.userId,
				ratedAt: new Date(),
				version: po.version + 1,
			},
		});

		const aggregate = await tx.purchaseOrder.aggregate({
			where: { supplierId: po.supplierId, supplierRating: { not: null } },
			_avg: { supplierRating: true },
		});

		await tx.supplier.update({
			where: { id: po.supplierId },
			data: {
				averageRating: aggregate._avg.supplierRating ?? 0,
			},
		});

		return tx.purchaseOrder.findUnique({
			where: { id },
			include: purchaseOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	return updated;
};

export const purchaseOrderService = {
	listPurchaseOrders,
	getPurchaseOrderById,
	createPurchaseOrder,
	updatePurchaseOrder,
	approvePurchaseOrder,
	rejectPurchaseOrder,
	sendPurchaseOrder,
	confirmDeliveryDate,
	cancelPurchaseOrder,
	closePurchaseOrder,
	rateSupplier,
};
