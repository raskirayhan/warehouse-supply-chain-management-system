import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	InvoiceStatus,
	SalesOrderStatus,
	ShipmentStatus,
	UserRole,
	UserStatus,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToOrder, emitToWarehouse } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import {
	availableQuantity,
	consumeReservations,
	isBatchExpired,
	releaseReservations,
	reserveStock,
} from "../../utils/inventory.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { generateDocNumber } from "../../utils/sequence.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	CancelSalesOrderInput,
	CreateSalesOrderInput,
	DispatchSalesOrderInput,
	ListSalesOrdersQuery,
	PickScanInput,
	UpdateSalesOrderInput,
} from "./salesOrder.validation.js";

type Tx = Prisma.TransactionClient;

const salesOrderInclude = {
	customer: {
		select: {
			id: true,
			name: true,
			contactPerson: true,
			phone: true,
			billingAddress: true,
			deliveryAddresses: true,
			userId: true,
			user: { select: { id: true, name: true, email: true } },
		},
	},
	warehouse: { select: { id: true, name: true, code: true } },
	createdBy: { select: { id: true, name: true, email: true } },
	confirmedBy: { select: { id: true, name: true, email: true } },
	cancelledBy: { select: { id: true, name: true, email: true } },
	items: {
		include: {
			product: {
				select: {
					id: true,
					name: true,
					sku: true,
					barcode: true,
					trackBatches: true,
					isActive: true,
					unit: { select: { id: true, name: true, abbreviation: true } },
				},
			},
			reservations: {
				where: { status: "ACTIVE" },
				include: {
					inventory: {
						include: {
							location: { select: { id: true, code: true } },
							batch: {
								select: {
									id: true,
									batchNumber: true,
									expiryDate: true,
								},
							},
						},
					},
				},
			},
		},
	},
	shipment: {
		include: {
			driver: { select: { id: true, name: true, email: true, phone: true } },
			statusHistory: {
				orderBy: { createdAt: "desc" as const },
				include: {
					changedBy: { select: { id: true, name: true, role: true } },
				},
			},
		},
	},
	invoice: {
		select: {
			id: true,
			invoiceNumber: true,
			status: true,
			totalAmount: true,
			paidAmount: true,
			issuedAt: true,
			dueDate: true,
		},
	},
} satisfies Prisma.SalesOrderInclude;

const lockSalesOrder = async (tx: Tx, id: string) => {
	const locked = await tx.$queryRaw<Array<{ id: string }>>`
		SELECT id FROM "SalesOrder" WHERE id = ${id} FOR UPDATE
	`;
	if (locked.length === 0) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	const order = await tx.salesOrder.findUnique({
		where: { id },
		include: {
			items: { include: { product: true } },
			customer: { select: { id: true, userId: true } },
			shipment: true,
		},
	});
	if (!order) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	return order;
};

const assertVersion = (expected: number | undefined, actual: number) => {
	if (expected !== undefined && expected !== actual) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Sales order was modified by another user. Please refresh and try again.",
		);
	}
};

const assertCanViewOrder = async (
	order: {
		warehouseId: string;
		customer: { userId: string };
	},
	user: RequestUser,
) => {
	if (user.role === UserRole.CUSTOMER) {
		if (order.customer.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this sales order",
			);
		}
		return;
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		await assertWarehouseAccess(user, order.warehouseId);
	}
};

const getCustomerProfileForUser = async (userId: string) => {
	const customer = await prisma.customer.findUnique({
		where: { userId },
		select: { id: true, isActive: true, userId: true },
	});
	if (!customer) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Customer profile not found for this account",
		);
	}
	if (!customer.isActive) {
		throw new AppError(httpStatus.FORBIDDEN, "Customer account is inactive");
	}
	return customer;
};

const getSalesOrderById = async (id: string, user: RequestUser) => {
	const order = await prisma.salesOrder.findUnique({
		where: { id },
		include: salesOrderInclude,
	});
	if (!order) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	await assertCanViewOrder(order, user);
	return order;
};

const listSalesOrders = async (
	query: ListSalesOrdersQuery,
	user: RequestUser,
) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.SalesOrderWhereInput = {};

	if (user.role === UserRole.CUSTOMER) {
		const customer = await prisma.customer.findUnique({
			where: { userId: user.userId },
			select: { id: true },
		});
		if (!customer) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.customerId = customer.id;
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
	if (query.customerId) {
		if (user.role === UserRole.CUSTOMER) {
			const customer = await prisma.customer.findUnique({
				where: { userId: user.userId },
				select: { id: true },
			});
			if (customer?.id !== query.customerId) {
				throw new AppError(
					httpStatus.FORBIDDEN,
					"You do not have access to this customer",
				);
			}
		}
		where.customerId = query.customerId;
	}
	if (query.warehouseId) {
		await assertWarehouseAccess(user, query.warehouseId);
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
			{ orderNumber: { contains: query.searchTerm, mode: "insensitive" } },
			{
				customer: {
					name: { contains: query.searchTerm, mode: "insensitive" },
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
	} as Prisma.SalesOrderOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.salesOrder.count({ where }),
		prisma.salesOrder.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: salesOrderInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createSalesOrder = async (
	payload: CreateSalesOrderInput,
	user: RequestUser,
) => {
	let customerId = payload.customerId;

	if (user.role === UserRole.CUSTOMER) {
		const customer = await getCustomerProfileForUser(user.userId);
		if (customerId && customerId !== customer.id) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"Customers can only place orders for their own account",
			);
		}
		customerId = customer.id;
	}

	if (!customerId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"customerId is required for this order",
		);
	}

	const [customer, warehouse, products] = await Promise.all([
		prisma.customer.findUnique({
			where: { id: customerId },
			select: { id: true, isActive: true },
		}),
		prisma.warehouse.findUnique({
			where: { id: payload.warehouseId },
			select: { id: true, isActive: true },
		}),
		prisma.product.findMany({
			where: { id: { in: payload.items.map((item) => item.productId) } },
			select: { id: true, name: true, salePrice: true, isActive: true },
		}),
	]);

	if (!customer) {
		throw new AppError(httpStatus.BAD_REQUEST, "Customer not found");
	}
	if (!customer.isActive) {
		throw new AppError(httpStatus.BAD_REQUEST, "Customer is inactive");
	}
	if (!warehouse) {
		throw new AppError(httpStatus.BAD_REQUEST, "Warehouse not found");
	}
	if (!warehouse.isActive) {
		throw new AppError(httpStatus.BAD_REQUEST, "Warehouse is inactive");
	}

	const productMap = new Map(products.map((product) => [product.id, product]));
	const itemRows = payload.items.map((item) => {
		const product = productMap.get(item.productId);
		if (!product) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"One or more selected products do not exist",
			);
		}
		if (!product.isActive) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`Inactive product "${product.name}" cannot be ordered`,
			);
		}
		const unitPrice =
			user.role === UserRole.CUSTOMER
				? Number(product.salePrice)
				: (item.unitPrice ?? Number(product.salePrice));
		return {
			productId: item.productId,
			quantity: item.quantity,
			unitPrice,
		};
	});

	const totalAmount = Number(
		itemRows
			.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
			.toFixed(2),
	);

	const order = await prisma.salesOrder.create({
		data: {
			orderNumber: generateDocNumber("SO"),
			customerId,
			warehouseId: payload.warehouseId,
			notes: payload.notes ?? null,
			totalAmount,
			createdById: user.userId,
			items: {
				create: itemRows.map((item) => ({
					productId: item.productId,
					quantity: item.quantity,
					unitPrice: item.unitPrice,
				})),
			},
		},
		include: salesOrderInclude,
	});

	if (user.role === UserRole.CUSTOMER) {
		const managers = await prisma.user.findMany({
			where: {
				role: UserRole.WAREHOUSE_MANAGER,
				status: UserStatus.ACTIVE,
				warehouses: { some: { warehouseId: payload.warehouseId } },
			},
			select: { id: true },
		});
		if (managers.length > 0) {
			await notifyUsers({
				userIds: managers.map((manager) => manager.id),
				type: "SALES",
				title: `New sales order ${order.orderNumber}`,
				message: `A new sales order ${order.orderNumber} has been placed for ${order.warehouse.name}.`,
				data: { salesOrderId: order.id },
			}).catch(() => undefined);
		}
	}

	return order;
};

const updateSalesOrder = async (
	id: string,
	payload: UpdateSalesOrderInput,
	user: RequestUser,
) => {
	void user;
	const updated = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);
		if (order.status !== SalesOrderStatus.PENDING) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only pending sales orders can be edited",
			);
		}
		assertVersion(payload.version, order.version);

		let warehouseId = order.warehouseId;
		if (payload.warehouseId && payload.warehouseId !== order.warehouseId) {
			const warehouse = await tx.warehouse.findUnique({
				where: { id: payload.warehouseId },
				select: { id: true, isActive: true },
			});
			if (!warehouse) {
				throw new AppError(httpStatus.BAD_REQUEST, "Warehouse not found");
			}
			if (!warehouse.isActive) {
				throw new AppError(httpStatus.BAD_REQUEST, "Warehouse is inactive");
			}
			warehouseId = payload.warehouseId;
		}

		let totalAmount = Number(order.totalAmount);

		if (payload.items) {
			const products = await tx.product.findMany({
				where: {
					id: { in: payload.items.map((item) => item.productId) },
				},
				select: { id: true, name: true, salePrice: true, isActive: true },
			});
			const productMap = new Map(
				products.map((product) => [product.id, product]),
			);
			const rows = payload.items.map((item) => {
				const product = productMap.get(item.productId);
				if (!product) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						"One or more selected products do not exist",
					);
				}
				if (!product.isActive) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						`Inactive product "${product.name}" cannot be ordered`,
					);
				}
				return {
					productId: item.productId,
					quantity: item.quantity,
					unitPrice: item.unitPrice ?? Number(product.salePrice),
				};
			});
			totalAmount = Number(
				rows
					.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
					.toFixed(2),
			);

			await tx.salesOrderItem.deleteMany({ where: { salesOrderId: id } });
			await tx.salesOrderItem.createMany({
				data: rows.map((item) => ({
					salesOrderId: id,
					productId: item.productId,
					quantity: item.quantity,
					unitPrice: item.unitPrice,
				})),
			});
		}

		await tx.salesOrder.update({
			where: { id },
			data: {
				warehouseId,
				totalAmount,
				...(payload.notes !== undefined ? { notes: payload.notes } : {}),
				version: order.version + 1,
			},
		});

		return tx.salesOrder.findUnique({
			where: { id },
			include: salesOrderInclude,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	return updated;
};

const confirmSalesOrder = async (
	id: string,
	version: number | undefined,
	user: RequestUser,
) => {
	const result = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);

		if (order.status !== SalesOrderStatus.PENDING) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only pending sales orders can be confirmed",
			);
		}
		assertVersion(version, order.version);

		for (const item of order.items) {
			await reserveStock(tx, {
				warehouseId: order.warehouseId,
				productId: item.productId,
				quantity: item.quantity,
				salesOrderItemId: item.id,
				batchId: item.product.trackBatches ? undefined : null,
				productLabel: item.product.name,
			});
		}

		await tx.salesOrder.update({
			where: { id },
			data: {
				status: SalesOrderStatus.CONFIRMED,
				confirmedById: user.userId,
				confirmedAt: new Date(),
				version: order.version + 1,
			},
		});

		return tx.salesOrder.findUnique({
			where: { id },
			include: salesOrderInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	emitToWarehouse(result.warehouseId, "stock:updated", {
		warehouseId: result.warehouseId,
		salesOrderId: result.id,
	});
	await Promise.all(
		Array.from(new Set(result.items.map((item) => item.productId))).map(
			(productId) => refreshLowStockAlert(result.warehouseId, productId),
		),
	);

	return result;
};

const cancelSalesOrder = async (
	id: string,
	payload: CancelSalesOrderInput,
	user: RequestUser,
) => {
	const preview = await prisma.salesOrder.findUnique({
		where: { id },
		select: {
			warehouseId: true,
			customer: { select: { userId: true } },
		},
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	if (user.role === UserRole.CUSTOMER) {
		if (preview.customer.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this sales order",
			);
		}
	} else {
		await assertWarehouseAccess(user, preview.warehouseId);
	}

	const affectedProducts = new Set<string>();
	let warehouseId = preview.warehouseId;

	const result = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);

		if (user.role === UserRole.CUSTOMER) {
			if (
				order.status === SalesOrderStatus.PICKING ||
				order.status === SalesOrderStatus.PACKED ||
				order.status === SalesOrderStatus.DISPATCHED ||
				order.status === SalesOrderStatus.DELIVERED ||
				order.status === SalesOrderStatus.RETURNED
			) {
				throw new AppError(
					httpStatus.CONFLICT,
					"Orders cannot be cancelled by the customer once picking has started",
				);
			}
		} else if (
			order.status === SalesOrderStatus.DISPATCHED ||
			order.status === SalesOrderStatus.DELIVERED ||
			order.status === SalesOrderStatus.RETURNED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"A dispatched order cannot be cancelled; it follows the failed delivery process",
			);
		}

		if (order.status === SalesOrderStatus.CANCELLED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Sales order is already cancelled",
			);
		}

		assertVersion(payload.version, order.version);
		warehouseId = order.warehouseId;

		for (const item of order.items) {
			affectedProducts.add(item.productId);
		}

		await releaseReservations(tx, {
			salesOrderItemId: { in: order.items.map((item) => item.id) },
		});

		if (
			order.status === SalesOrderStatus.PICKING ||
			order.status === SalesOrderStatus.PACKED
		) {
			await tx.salesOrderItem.updateMany({
				where: { salesOrderId: order.id },
				data: { pickedQuantity: 0 },
			});
		}

		if (order.shipment) {
			if (order.shipment.status !== ShipmentStatus.PACKED) {
				throw new AppError(
					httpStatus.CONFLICT,
					"Only packed shipments can be cancelled with the order",
				);
			}
			await tx.shipment.update({
				where: { id: order.shipment.id },
				data: {
					status: ShipmentStatus.CANCELLED,
					version: order.shipment.version + 1,
				},
			});
			await tx.shipmentStatusHistory.create({
				data: {
					shipmentId: order.shipment.id,
					status: ShipmentStatus.CANCELLED,
					changedById: user.userId,
					note: `Order cancelled: ${payload.reason}`,
				},
			});
		}

		await tx.salesOrder.update({
			where: { id },
			data: {
				status: SalesOrderStatus.CANCELLED,
				cancellationReason: payload.reason,
				cancelledById: user.userId,
				cancelledAt: new Date(),
				version: order.version + 1,
			},
		});

		return tx.salesOrder.findUnique({
			where: { id },
			include: salesOrderInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	emitToWarehouse(warehouseId, "stock:updated", {
		warehouseId,
		salesOrderId: result.id,
	});
	emitToOrder(result.id, "shipment:status", {
		salesOrderId: result.id,
		shipmentId: result.shipment?.id ?? null,
		status: result.shipment?.status ?? ShipmentStatus.CANCELLED,
	});

	await Promise.all(
		Array.from(affectedProducts).map((productId) =>
			refreshLowStockAlert(warehouseId, productId),
		),
	);

	return result;
};

const getPickingList = async (id: string, user: RequestUser) => {
	const order = await prisma.salesOrder.findUnique({
		where: { id },
		include: {
			warehouse: { select: { id: true, name: true, code: true } },
			customer: { select: { id: true, name: true } },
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
					reservations: {
						where: { status: "ACTIVE" },
						include: {
							inventory: {
								include: {
									location: { select: { id: true, code: true, type: true } },
									batch: {
										select: {
											id: true,
											batchNumber: true,
											expiryDate: true,
										},
									},
								},
							},
						},
					},
				},
			},
		},
	});

	if (!order) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	await assertWarehouseAccess(user, order.warehouseId);

	if (
		order.status !== SalesOrderStatus.CONFIRMED &&
		order.status !== SalesOrderStatus.PICKING
	) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Picking list is only available for confirmed or picking orders",
		);
	}

	const items = order.items.map((item) => ({
		id: item.id,
		productId: item.productId,
		product: item.product,
		quantity: item.quantity,
		pickedQuantity: item.pickedQuantity,
		remainingToPick: Math.max(0, item.quantity - item.pickedQuantity),
		allocations: item.reservations.map((reservation) => ({
			reservationId: reservation.id,
			quantity: reservation.quantity,
			locationId: reservation.inventory.locationId,
			location: reservation.inventory.location,
			batchId: reservation.inventory.batchId,
			batch: reservation.inventory.batch,
			expired: isBatchExpired(reservation.inventory.batch?.expiryDate ?? null),
		})),
	}));

	return {
		id: order.id,
		orderNumber: order.orderNumber,
		status: order.status,
		warehouse: order.warehouse,
		customer: order.customer,
		notes: order.notes,
		items,
	};
};

const pickScan = async (
	id: string,
	payload: PickScanInput,
	user: RequestUser,
) => {
	const preview = await prisma.salesOrder.findUnique({
		where: { id },
		select: { warehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	await assertWarehouseAccess(user, preview.warehouseId);

	let reassigned = false;

	const result = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);
		await assertWarehouseAccess(user, order.warehouseId);

		if (
			order.status !== SalesOrderStatus.CONFIRMED &&
			order.status !== SalesOrderStatus.PICKING
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Items can only be picked for confirmed or picking orders",
			);
		}

		let productId = payload.productId;
		if (payload.barcode) {
			const product = await tx.product.findUnique({
				where: { barcode: payload.barcode },
				select: { id: true },
			});
			if (!product) {
				throw new AppError(
					httpStatus.NOT_FOUND,
					"Product not found for barcode",
				);
			}
			productId = product.id;
		}

		if (!productId) {
			throw new AppError(httpStatus.BAD_REQUEST, "Product is required");
		}

		const item = order.items.find((row) => row.productId === productId);
		if (!item) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Scanned product is not part of this order",
			);
		}

		const quantity = payload.quantity ?? 1;
		if (item.pickedQuantity + quantity > item.quantity) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Picked quantity cannot exceed ordered quantity (${item.quantity})`,
			);
		}

		const reservations = await tx.stockReservation.findMany({
			where: { salesOrderItemId: item.id, status: "ACTIVE" },
			include: { inventory: { include: { batch: true } } },
		});

		const expiredReservations = reservations.filter((reservation) =>
			isBatchExpired(reservation.inventory.batch?.expiryDate ?? null),
		);

		if (expiredReservations.length > 0) {
			const reassignQuantity = expiredReservations.reduce(
				(sum, reservation) => sum + reservation.quantity,
				0,
			);

			for (const reservation of expiredReservations) {
				const available = availableQuantity(
					reservation.inventory,
					reservation.inventory.batch?.expiryDate ?? null,
				);
				void available;
				await tx.$executeRaw`
					UPDATE "Inventory"
					SET "quantityReserved" = GREATEST(0, "quantityReserved" - ${reservation.quantity}),
						"updatedAt" = NOW()
					WHERE id = ${reservation.inventoryId}
				`;
				await tx.stockReservation.update({
					where: { id: reservation.id },
					data: { status: "RELEASED", releasedAt: new Date() },
				});
			}

			await reserveStock(tx, {
				warehouseId: order.warehouseId,
				productId: item.productId,
				quantity: reassignQuantity,
				salesOrderItemId: item.id,
				batchId: item.product.trackBatches ? undefined : null,
				productLabel: item.product.name,
			});
			reassigned = true;
		}

		const updatedItem = await tx.salesOrderItem.update({
			where: { id: item.id },
			data: { pickedQuantity: { increment: quantity } },
		});

		const nowPicking = order.status === SalesOrderStatus.CONFIRMED;
		await tx.salesOrder.update({
			where: { id },
			data: {
				...(nowPicking ? { status: SalesOrderStatus.PICKING } : {}),
				version: order.version + 1,
			},
		});

		return {
			salesOrderId: order.id,
			orderStatus: nowPicking ? SalesOrderStatus.PICKING : order.status,
			warehouseId: order.warehouseId,
			item: updatedItem,
		};
	});

	if (reassigned) {
		emitToWarehouse(result.warehouseId, "stock:updated", {
			warehouseId: result.warehouseId,
			salesOrderId: result.salesOrderId,
		});
	}

	const order = await prisma.salesOrder.findUnique({
		where: { id },
		include: {
			items: {
				select: {
					id: true,
					productId: true,
					quantity: true,
					pickedQuantity: true,
				},
			},
		},
	});

	return {
		...result,
		order,
	};
};

const packSalesOrder = async (
	id: string,
	version: number | undefined,
	user: RequestUser,
) => {
	const preview = await prisma.salesOrder.findUnique({
		where: { id },
		select: { warehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	await assertWarehouseAccess(user, preview.warehouseId);

	const result = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);

		if (order.status !== SalesOrderStatus.PICKING) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only picking orders can be packed",
			);
		}
		assertVersion(version, order.version);

		for (const item of order.items) {
			if (item.pickedQuantity !== item.quantity) {
				throw new AppError(
					httpStatus.CONFLICT,
					`All items must be fully picked before packing (${item.product.name})`,
				);
			}
		}

		if (order.shipment) {
			throw new AppError(
				httpStatus.CONFLICT,
				"A shipment already exists for this order",
			);
		}

		const shipment = await tx.shipment.create({
			data: {
				shipmentNumber: generateDocNumber("SHP"),
				salesOrderId: order.id,
				status: ShipmentStatus.PACKED,
				statusHistory: {
					create: {
						status: ShipmentStatus.PACKED,
						changedById: user.userId,
						note: "Order packed",
					},
				},
			},
		});

		await tx.salesOrder.update({
			where: { id },
			data: {
				status: SalesOrderStatus.PACKED,
				packedAt: new Date(),
				version: order.version + 1,
			},
		});

		const updated = await tx.salesOrder.findUnique({
			where: { id },
			include: salesOrderInclude,
		});

		return { updated, shipment };
	});

	emitToOrder(id, "shipment:status", {
		salesOrderId: id,
		shipmentId: result.shipment.id,
		status: ShipmentStatus.PACKED,
	});

	return result.updated;
};

const dispatchSalesOrder = async (
	id: string,
	payload: DispatchSalesOrderInput,
	user: RequestUser,
) => {
	const preview = await prisma.salesOrder.findUnique({
		where: { id },
		select: { warehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}
	await assertWarehouseAccess(user, preview.warehouseId);

	const affectedProducts = new Set<string>();
	let warehouseId = preview.warehouseId;

	const outcome = await prisma.$transaction(async (tx) => {
		const order = await lockSalesOrder(tx, id);
		warehouseId = order.warehouseId;

		if (!order.shipment) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Order must be packed before dispatch",
			);
		}

		if (payload.idempotencyKey) {
			const existingHistory = await tx.shipmentStatusHistory.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existingHistory) {
				if (existingHistory.shipmentId !== order.shipment.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another shipment",
					);
				}
				const current = await tx.salesOrder.findUnique({
					where: { id },
					include: salesOrderInclude,
				});
				return { order: current, replayed: true as const };
			}
		}

		if (
			order.status !== SalesOrderStatus.PACKED ||
			order.shipment.status !== ShipmentStatus.PACKED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only packed orders can be dispatched",
			);
		}
		assertVersion(payload.version, order.version);

		const driver = await tx.user.findUnique({
			where: { id: payload.driverId },
			select: { id: true, role: true, status: true, name: true },
		});
		if (!driver) {
			throw new AppError(httpStatus.BAD_REQUEST, "Driver not found");
		}
		if (driver.role !== UserRole.DRIVER) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Selected user is not a driver",
			);
		}
		if (driver.status !== UserStatus.ACTIVE) {
			throw new AppError(httpStatus.BAD_REQUEST, "Driver is not active");
		}

		for (const item of order.items) {
			affectedProducts.add(item.productId);
		}

		const reservations = await tx.stockReservation.findMany({
			where: {
				salesOrderItemId: { in: order.items.map((item) => item.id) },
				status: "ACTIVE",
			},
			include: { inventory: true },
		});

		const reservedTotal = reservations.reduce(
			(sum, reservation) => sum + reservation.quantity,
			0,
		);
		const orderedTotal = order.items.reduce(
			(sum, item) => sum + item.quantity,
			0,
		);
		if (reservedTotal !== orderedTotal) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Reservations are not in sync with the ordered quantities",
			);
		}

		await consumeReservations(tx, reservations, {
			type: "DISPATCH",
			referenceType: "SALES_ORDER",
			referenceId: order.id,
			referenceNumber: order.orderNumber,
			createdById: user.userId,
		});

		const dispatchedAt = new Date();
		const challanNumber = generateDocNumber("CHAL");

		await tx.shipment.update({
			where: { id: order.shipment.id },
			data: {
				status: ShipmentStatus.DISPATCHED,
				challanNumber,
				driverId: driver.id,
				dispatchedAt,
				version: order.shipment.version + 1,
			},
		});

		await tx.shipmentStatusHistory.create({
			data: {
				shipmentId: order.shipment.id,
				status: ShipmentStatus.DISPATCHED,
				changedById: user.userId,
				note: `Dispatched with challan ${challanNumber}`,
				idempotencyKey: payload.idempotencyKey ?? null,
			},
		});

		const dueDate = new Date(
			Date.UTC(
				dispatchedAt.getUTCFullYear(),
				dispatchedAt.getUTCMonth(),
				dispatchedAt.getUTCDate() + 30,
			),
		);

		await tx.invoice.create({
			data: {
				invoiceNumber: generateDocNumber("INV"),
				salesOrderId: order.id,
				shipmentId: order.shipment.id,
				customerId: order.customerId,
				status: InvoiceStatus.UNPAID,
				subtotal: order.totalAmount,
				discountAmount: 0,
				taxAmount: 0,
				totalAmount: order.totalAmount,
				paidAmount: 0,
				issuedAt: dispatchedAt,
				dueDate,
			},
		});

		await tx.salesOrder.update({
			where: { id },
			data: {
				status: SalesOrderStatus.DISPATCHED,
				dispatchedAt,
				version: order.version + 1,
			},
		});

		const updated = await tx.salesOrder.findUnique({
			where: { id },
			include: salesOrderInclude,
		});

		return { order: updated, replayed: false as const };
	});

	if (outcome.replayed) {
		return outcome.order;
	}

	const order = outcome.order;
	if (!order) {
		throw new AppError(httpStatus.NOT_FOUND, "Sales order not found");
	}

	emitToWarehouse(warehouseId, "stock:updated", {
		warehouseId,
		salesOrderId: order.id,
	});
	emitToOrder(order.id, "shipment:status", {
		salesOrderId: order.id,
		shipmentId: order.shipment?.id ?? null,
		status: ShipmentStatus.DISPATCHED,
	});

	await Promise.all(
		Array.from(affectedProducts).map((productId) =>
			refreshLowStockAlert(warehouseId, productId),
		),
	);

	if (order.customer.userId) {
		await notifyUsers({
			userIds: [order.customer.userId],
			type: "SHIPMENT",
			title: `Order ${order.orderNumber} dispatched`,
			message: `Your order ${order.orderNumber} has been dispatched.`,
			data: {
				salesOrderId: order.id,
				shipmentId: order.shipment?.id,
			},
		}).catch(() => undefined);
	}
	if (order.shipment?.driverId) {
		await notifyUsers({
			userIds: [order.shipment.driverId],
			type: "SHIPMENT",
			title: `New delivery assigned: ${order.orderNumber}`,
			message: `You have been assigned to deliver order ${order.orderNumber}.`,
			data: {
				salesOrderId: order.id,
				shipmentId: order.shipment.id,
			},
		}).catch(() => undefined);
	}

	return order;
};

export const salesOrderService = {
	listSalesOrders,
	getSalesOrderById,
	createSalesOrder,
	updateSalesOrder,
	confirmSalesOrder,
	cancelSalesOrder,
	getPickingList,
	pickScan,
	packSalesOrder,
	dispatchSalesOrder,
};
