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
import { addStock, assertBinCapacity } from "../../utils/inventory.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	ListShipmentsQuery,
	ProofInput,
	RescheduleInput,
	ReturnShipmentInput,
	UpdateShipmentStatusInput,
} from "./shipment.validation.js";

type Tx = Prisma.TransactionClient;

const shipmentInclude = {
	salesOrder: {
		include: {
			customer: {
				select: {
					id: true,
					name: true,
					contactPerson: true,
					phone: true,
					userId: true,
					user: { select: { id: true, email: true, name: true } },
				},
			},
			warehouse: { select: { id: true, name: true, code: true } },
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
			invoice: {
				select: {
					id: true,
					invoiceNumber: true,
					status: true,
					totalAmount: true,
					paidAmount: true,
				},
			},
		},
	},
	driver: { select: { id: true, name: true, email: true, phone: true } },
	returnCheckedBy: { select: { id: true, name: true, email: true } },
	statusHistory: {
		orderBy: { createdAt: "desc" as const },
		include: {
			changedBy: { select: { id: true, name: true, role: true } },
		},
	},
} satisfies Prisma.ShipmentInclude;

const lockShipment = async (tx: Tx, id: string) => {
	const locked = await tx.$queryRaw<Array<{ id: string }>>`
		SELECT id FROM "Shipment" WHERE id = ${id} FOR UPDATE
	`;
	if (locked.length === 0) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}

	const shipment = await tx.shipment.findUnique({
		where: { id },
		include: {
			salesOrder: {
				include: {
					items: { include: { product: true } },
					customer: { select: { id: true, userId: true } },
				},
			},
		},
	});
	if (!shipment) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}
	return shipment;
};

const assertShipmentView = async (
	shipment: {
		driverId: string | null;
		salesOrder: {
			warehouseId: string;
			customer: { userId: string };
		};
	},
	user: RequestUser,
) => {
	if (user.role === UserRole.DRIVER) {
		if (shipment.driverId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this shipment",
			);
		}
		return;
	}

	if (user.role === UserRole.CUSTOMER) {
		if (shipment.salesOrder.customer.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this shipment",
			);
		}
		return;
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		await assertWarehouseAccess(user, shipment.salesOrder.warehouseId);
	}
};

const getShipmentById = async (id: string, user: RequestUser) => {
	const shipment = await prisma.shipment.findUnique({
		where: { id },
		include: shipmentInclude,
	});
	if (!shipment) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}

	await assertShipmentView(shipment, user);
	return shipment;
};

const listShipments = async (query: ListShipmentsQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const andFilters: Prisma.ShipmentWhereInput[] = [];

	if (user.role === UserRole.DRIVER) {
		andFilters.push({ driverId: user.userId });
	} else if (user.role === UserRole.CUSTOMER) {
		andFilters.push({
			salesOrder: { customer: { userId: user.userId } },
		});
	} else if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const scopeIds = await getWarehouseScopeIds(user);
		if (!scopeIds || scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		andFilters.push({ salesOrder: { warehouseId: { in: scopeIds } } });
	}

	if (query.status) andFilters.push({ status: query.status });
	if (query.driverId) andFilters.push({ driverId: query.driverId });
	if (query.warehouseId) {
		await assertWarehouseAccess(user, query.warehouseId);
		andFilters.push({
			salesOrder: { warehouseId: query.warehouseId },
		});
	}
	if (query.searchTerm) {
		andFilters.push({
			OR: [
				{
					shipmentNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					challanNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					salesOrder: {
						orderNumber: {
							contains: query.searchTerm,
							mode: "insensitive",
						},
					},
				},
				{
					salesOrder: {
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

	const where: Prisma.ShipmentWhereInput =
		andFilters.length > 0 ? { AND: andFilters } : {};

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.ShipmentOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.shipment.count({ where }),
		prisma.shipment.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: shipmentInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const getOrderWarehouseManagers = async (warehouseId: string) => {
	const managers = await prisma.user.findMany({
		where: {
			role: UserRole.WAREHOUSE_MANAGER,
			status: UserStatus.ACTIVE,
			warehouses: { some: { warehouseId } },
		},
		select: { id: true },
	});
	return managers.map((manager) => manager.id);
};

const updateShipmentStatus = async (
	id: string,
	payload: UpdateShipmentStatusInput,
	user: RequestUser,
) => {
	const preview = await prisma.shipment.findUnique({
		where: { id },
		select: {
			driverId: true,
			salesOrder: {
				select: {
					id: true,
					warehouseId: true,
					customer: { select: { userId: true } },
				},
			},
		},
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}
	if (preview.driverId !== user.userId) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Only the assigned driver can update this shipment",
		);
	}

	const outcome = await prisma.$transaction(async (tx) => {
		const shipment = await lockShipment(tx, id);
		if (shipment.driverId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"Only the assigned driver can update this shipment",
			);
		}

		if (payload.idempotencyKey) {
			const existing = await tx.shipmentStatusHistory.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existing) {
				if (existing.shipmentId !== shipment.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another shipment",
					);
				}
				return { replayed: true as const };
			}
		}

		const allowedFrom: Record<string, ShipmentStatus> = {
			[ShipmentStatus.IN_TRANSIT]: ShipmentStatus.DISPATCHED,
			[ShipmentStatus.OUT_FOR_DELIVERY]: ShipmentStatus.IN_TRANSIT,
			[ShipmentStatus.FAILED]: ShipmentStatus.OUT_FOR_DELIVERY,
		};

		const expectedFrom = allowedFrom[payload.status];
		if (!expectedFrom || shipment.status !== expectedFrom) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Cannot change shipment from ${shipment.status} to ${payload.status}`,
			);
		}

		if (payload.status === ShipmentStatus.FAILED && !payload.reason?.trim()) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"A reason is required to mark a delivery as failed",
			);
		}

		await tx.shipment.update({
			where: { id },
			data: {
				status: payload.status,
				...(payload.status === ShipmentStatus.FAILED
					? { failureReason: payload.reason ?? null }
					: {}),
				version: shipment.version + 1,
			},
		});

		await tx.shipmentStatusHistory.create({
			data: {
				shipmentId: shipment.id,
				status: payload.status,
				changedById: user.userId,
				note: payload.reason ?? null,
				idempotencyKey: payload.idempotencyKey ?? null,
			},
		});

		return {
			replayed: false as const,
			shipmentId: shipment.id,
			salesOrderId: shipment.salesOrder.id,
			warehouseId: shipment.salesOrder.warehouseId,
			customerUserId: shipment.salesOrder.customer.userId,
			status: payload.status,
			reason: payload.reason,
		};
	});

	if (!outcome.replayed) {
		emitToOrder(outcome.salesOrderId, "shipment:status", {
			salesOrderId: outcome.salesOrderId,
			shipmentId: outcome.shipmentId,
			status: outcome.status,
		});

		if (outcome.status === ShipmentStatus.FAILED) {
			const managerIds = await getOrderWarehouseManagers(outcome.warehouseId);
			await notifyUsers({
				userIds: [...managerIds, outcome.customerUserId],
				type: "SHIPMENT",
				title: "Delivery failed",
				message: `A delivery for an order at this warehouse failed. Reason: ${outcome.reason ?? "Not provided"}`,
				data: {
					salesOrderId: outcome.salesOrderId,
					shipmentId: outcome.shipmentId,
				},
			}).catch(() => undefined);
		}
	}

	return getShipmentById(id, user);
};

const uploadProof = async (
	id: string,
	payload: ProofInput,
	proofUrl: string | undefined,
	user: RequestUser,
) => {
	const resolvedProofUrl = proofUrl;
	if (!resolvedProofUrl) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Delivery proof (uploaded file or proofUrl) is required",
		);
	}

	const preview = await prisma.shipment.findUnique({
		where: { id },
		select: { driverId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}
	if (preview.driverId !== user.userId) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Only the assigned driver can mark this shipment delivered",
		);
	}

	const outcome = await prisma.$transaction(async (tx) => {
		const shipment = await lockShipment(tx, id);
		if (shipment.driverId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"Only the assigned driver can mark this shipment delivered",
			);
		}

		if (payload.idempotencyKey) {
			const existing = await tx.shipmentStatusHistory.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existing) {
				if (existing.shipmentId !== shipment.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another shipment",
					);
				}
				return { replayed: true as const };
			}
		}

		if (shipment.status !== ShipmentStatus.OUT_FOR_DELIVERY) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Delivery proof can only be submitted when the shipment is OUT_FOR_DELIVERY (current: ${shipment.status})`,
			);
		}

		const deliveredAt = new Date();

		await tx.shipment.update({
			where: { id },
			data: {
				status: ShipmentStatus.DELIVERED,
				deliveredAt,
				proofType: payload.proofType,
				proofUrl: resolvedProofUrl,
				receivedByName: payload.receivedByName ?? null,
				version: shipment.version + 1,
			},
		});

		await tx.shipmentStatusHistory.create({
			data: {
				shipmentId: shipment.id,
				status: ShipmentStatus.DELIVERED,
				changedById: user.userId,
				note: payload.receivedByName
					? `Delivered to ${payload.receivedByName}`
					: "Delivered",
				idempotencyKey: payload.idempotencyKey ?? null,
			},
		});

		await tx.salesOrder.update({
			where: { id: shipment.salesOrder.id },
			data: {
				status: SalesOrderStatus.DELIVERED,
				deliveredAt,
				version: shipment.salesOrder.version + 1,
			},
		});

		return {
			replayed: false as const,
			shipmentId: shipment.id,
			salesOrderId: shipment.salesOrder.id,
			warehouseId: shipment.salesOrder.warehouseId,
			customerUserId: shipment.salesOrder.customer.userId,
		};
	});

	if (!outcome.replayed) {
		emitToOrder(outcome.salesOrderId, "shipment:status", {
			salesOrderId: outcome.salesOrderId,
			shipmentId: outcome.shipmentId,
			status: ShipmentStatus.DELIVERED,
		});

		const managerIds = await getOrderWarehouseManagers(outcome.warehouseId);
		await notifyUsers({
			userIds: [...managerIds, outcome.customerUserId],
			type: "SHIPMENT",
			title: "Delivery completed",
			message: `Your order has been delivered successfully.`,
			data: {
				salesOrderId: outcome.salesOrderId,
				shipmentId: outcome.shipmentId,
			},
		}).catch(() => undefined);
	}

	return getShipmentById(id, user);
};

const rescheduleShipment = async (
	id: string,
	payload: RescheduleInput,
	user: RequestUser,
) => {
	const preview = await prisma.shipment.findUnique({
		where: { id },
		select: { salesOrder: { select: { warehouseId: true } } },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}
	await assertWarehouseAccess(user, preview.salesOrder.warehouseId);

	if (payload.rescheduledFor.getTime() <= Date.now()) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Rescheduled delivery date must be in the future",
		);
	}

	const outcome = await prisma.$transaction(async (tx) => {
		const shipment = await lockShipment(tx, id);

		if (shipment.status !== ShipmentStatus.FAILED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only failed shipments can be rescheduled",
			);
		}

		if (payload.idempotencyKey) {
			const existing = await tx.shipmentStatusHistory.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existing) {
				if (existing.shipmentId !== shipment.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another shipment",
					);
				}
				return { replayed: true as const };
			}
		}

		await tx.shipment.update({
			where: { id },
			data: {
				status: ShipmentStatus.DISPATCHED,
				rescheduledFor: payload.rescheduledFor,
				rescheduleCount: { increment: 1 },
				failureReason: null,
				version: shipment.version + 1,
			},
		});

		await tx.shipmentStatusHistory.create({
			data: {
				shipmentId: shipment.id,
				status: ShipmentStatus.DISPATCHED,
				changedById: user.userId,
				note: `Rescheduled delivery for ${payload.rescheduledFor.toISOString()}`,
				idempotencyKey: payload.idempotencyKey ?? null,
			},
		});

		return {
			replayed: false as const,
			shipmentId: shipment.id,
			salesOrderId: shipment.salesOrder.id,
			driverId: shipment.driverId,
			customerUserId: shipment.salesOrder.customer.userId,
			warehouseId: shipment.salesOrder.warehouseId,
		};
	});

	if (!outcome.replayed) {
		emitToOrder(outcome.salesOrderId, "shipment:status", {
			salesOrderId: outcome.salesOrderId,
			shipmentId: outcome.shipmentId,
			status: ShipmentStatus.DISPATCHED,
		});

		const ids = [outcome.driverId, outcome.customerUserId].filter(
			Boolean,
		) as string[];
		if (ids.length > 0) {
			await notifyUsers({
				userIds: ids,
				type: "SHIPMENT",
				title: "Delivery rescheduled",
				message: `The delivery has been rescheduled for ${payload.rescheduledFor.toISOString().slice(0, 10)}.`,
				data: {
					salesOrderId: outcome.salesOrderId,
					shipmentId: outcome.shipmentId,
				},
			}).catch(() => undefined);
		}
	}

	return getShipmentById(id, user);
};

const returnShipment = async (
	id: string,
	payload: ReturnShipmentInput,
	user: RequestUser,
) => {
	const preview = await prisma.shipment.findUnique({
		where: { id },
		select: { salesOrder: { select: { warehouseId: true } } },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Shipment not found");
	}
	await assertWarehouseAccess(user, preview.salesOrder.warehouseId);

	const affectedProducts = new Set<string>();
	let warehouseId = preview.salesOrder.warehouseId;

	const result = await prisma.$transaction(async (tx) => {
		const shipment = await lockShipment(tx, id);
		warehouseId = shipment.salesOrder.warehouseId;

		if (shipment.status !== ShipmentStatus.FAILED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only failed shipments can be returned and restocked",
			);
		}

		if (payload.idempotencyKey) {
			const existing = await tx.shipmentStatusHistory.findUnique({
				where: { idempotencyKey: payload.idempotencyKey },
			});
			if (existing) {
				if (existing.shipmentId !== shipment.id) {
					throw new AppError(
						httpStatus.CONFLICT,
						"Idempotency key was already used for another shipment",
					);
				}
				const current = await tx.shipment.findUnique({
					where: { id },
					include: shipmentInclude,
				});
				return { replayed: true as const, shipment: current };
			}
		}

		const orderItems = shipment.salesOrder.items;
		const seenItemIds = new Set<string>();

		for (const entry of payload.items) {
			const orderItem = orderItems.find(
				(item) =>
					(entry.salesOrderItemId && item.id === entry.salesOrderItemId) ||
					(!entry.salesOrderItemId &&
						entry.productId &&
						item.productId === entry.productId),
			);
			if (!orderItem) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Return item does not belong to this shipment's order",
				);
			}
			if (seenItemIds.has(orderItem.id)) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Duplicate return items are not allowed",
				);
			}
			seenItemIds.add(orderItem.id);

			const goodQuantity = entry.goodQuantity ?? 0;
			const damagedQuantity = entry.damagedQuantity ?? 0;
			if (goodQuantity + damagedQuantity <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Return quantities for "${orderItem.product.name}" must be greater than zero`,
				);
			}

			const remaining =
				orderItem.quantity -
				orderItem.returnedGoodQuantity -
				orderItem.returnedDamagedQuantity;
			if (goodQuantity + damagedQuantity > remaining) {
				throw new AppError(
					httpStatus.CONFLICT,
					`Returned quantity for "${orderItem.product.name}" cannot exceed the dispatched quantity (${remaining})`,
				);
			}

			const locationId = entry.locationId ?? payload.defaultLocationId;
			if (!locationId) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`A bin location is required to restock "${orderItem.product.name}"`,
				);
			}

			const location = await tx.location.findUnique({
				where: { id: locationId },
			});
			if (!location) {
				throw new AppError(httpStatus.NOT_FOUND, "Location not found");
			}
			if (location.warehouseId !== shipment.salesOrder.warehouseId) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Location must belong to the order's warehouse",
				);
			}

			const batchId = orderItem.product.trackBatches
				? (entry.batchId ?? null)
				: null;
			if (orderItem.product.trackBatches) {
				if (!batchId) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						`A batch is required to restock batch-tracked product "${orderItem.product.name}"`,
					);
				}
				const batch = await tx.batch.findUnique({
					where: { id: batchId },
					select: { productId: true },
				});
				if (!batch) {
					throw new AppError(httpStatus.NOT_FOUND, "Batch not found");
				}
				if (batch.productId !== orderItem.productId) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						"Batch does not belong to the returned product",
					);
				}
			}

			await assertBinCapacity(tx, location, goodQuantity + damagedQuantity);

			if (goodQuantity > 0) {
				await addStock(tx, {
					warehouseId: shipment.salesOrder.warehouseId,
					locationId,
					productId: orderItem.productId,
					batchId,
					quantity: goodQuantity,
					createdById: user.userId,
					movementType: "RETURN",
					referenceType: "SHIPMENT",
					referenceId: shipment.id,
					referenceNumber: shipment.shipmentNumber,
					note: payload.returnNote ?? "Failed delivery return",
					skipCapacityCheck: true,
				});
			}

			if (damagedQuantity > 0) {
				const existing = await tx.inventory.findFirst({
					where: {
						warehouseId: shipment.salesOrder.warehouseId,
						locationId,
						productId: orderItem.productId,
						batchId,
					},
				});
				if (existing) {
					await tx.inventory.update({
						where: { id: existing.id },
						data: {
							quantityDamaged: { increment: damagedQuantity },
						},
					});
				} else {
					await tx.inventory.create({
						data: {
							warehouseId: shipment.salesOrder.warehouseId,
							locationId,
							productId: orderItem.productId,
							batchId,
							quantityOnHand: 0,
							quantityDamaged: damagedQuantity,
						},
					});
				}

				await tx.stockMovement.create({
					data: {
						type: "RETURN",
						productId: orderItem.productId,
						batchId,
						warehouseId: shipment.salesOrder.warehouseId,
						locationId,
						quantity: damagedQuantity,
						referenceType: "SHIPMENT",
						referenceId: shipment.id,
						referenceNumber: shipment.shipmentNumber,
						reason: "Damaged return",
						note:
							payload.returnNote ??
							"Damaged goods returned from failed delivery",
						createdById: user.userId,
					},
				});
			}

			await tx.salesOrderItem.update({
				where: { id: orderItem.id },
				data: {
					returnedGoodQuantity: { increment: goodQuantity },
					returnedDamagedQuantity: { increment: damagedQuantity },
				},
			});

			affectedProducts.add(orderItem.productId);
		}

		const returnedAt = new Date();

		await tx.shipment.update({
			where: { id },
			data: {
				status: ShipmentStatus.RETURNED,
				returnedAt,
				returnCheckedById: user.userId,
				returnNote: payload.returnNote ?? null,
				version: shipment.version + 1,
			},
		});

		await tx.shipmentStatusHistory.create({
			data: {
				shipmentId: shipment.id,
				status: ShipmentStatus.RETURNED,
				changedById: user.userId,
				note: payload.returnNote ?? "Goods checked and restocked",
				idempotencyKey: payload.idempotencyKey ?? null,
			},
		});

		await tx.salesOrder.update({
			where: { id: shipment.salesOrder.id },
			data: {
				status: SalesOrderStatus.RETURNED,
				returnedAt,
				version: shipment.salesOrder.version + 1,
			},
		});

		const invoice = await tx.invoice.findUnique({
			where: { salesOrderId: shipment.salesOrder.id },
		});
		if (invoice && invoice.status !== InvoiceStatus.VOID) {
			await tx.invoice.update({
				where: { id: invoice.id },
				data: {
					status: InvoiceStatus.VOID,
					voidReason: "Order returned after failed delivery",
					voidedAt: returnedAt,
					refundRequired: Number(invoice.paidAmount) > 0,
				},
			});
		}

		return {
			replayed: false as const,
			shipment: await tx.shipment.findUnique({
				where: { id },
				include: shipmentInclude,
			}),
			salesOrderId: shipment.salesOrder.id,
			customerUserId: shipment.salesOrder.customer.userId,
		};
	});

	if (!result.replayed) {
		emitToOrder(result.salesOrderId, "shipment:status", {
			salesOrderId: result.salesOrderId,
			shipmentId: id,
			status: ShipmentStatus.RETURNED,
		});
		emitToWarehouse(warehouseId, "stock:updated", { warehouseId });

		await Promise.all(
			Array.from(affectedProducts).map((productId) =>
				refreshLowStockAlert(warehouseId, productId),
			),
		);

		if (result.customerUserId) {
			await notifyUsers({
				userIds: [result.customerUserId],
				type: "SHIPMENT",
				title: "Order returned",
				message: "Your order was returned after a failed delivery.",
				data: { salesOrderId: result.salesOrderId, shipmentId: id },
			}).catch(() => undefined);
		}
	}

	return result.shipment ?? getShipmentById(id, user);
};

export const shipmentService = {
	listShipments,
	getShipmentById,
	updateShipmentStatus,
	uploadProof,
	rescheduleShipment,
	returnShipment,
};
