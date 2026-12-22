import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	TransferStatus,
	UserRole,
	UserStatus,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToWarehouse } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import {
	addStock,
	assertBinCapacity,
	consumeReservations,
	releaseReservations,
	reserveStock,
} from "../../utils/inventory.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { generateDocNumber } from "../../utils/sequence.js";
import {
	assertWarehouseAccess,
	getAssignedWarehouseIds,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	CreateTransferInput,
	ListTransfersQuery,
	ReceiveTransferInput,
	TransferReasonInput,
} from "./transfer.validation.js";

type Tx = Prisma.TransactionClient;

const transferInclude = {
	sourceWarehouse: { select: { id: true, name: true, code: true } },
	destinationWarehouse: { select: { id: true, name: true, code: true } },
	requestedBy: { select: { id: true, name: true, email: true } },
	approvedBy: { select: { id: true, name: true, email: true } },
	rejectedBy: { select: { id: true, name: true, email: true } },
	cancelledBy: { select: { id: true, name: true, email: true } },
	items: {
		include: {
			product: {
				select: {
					id: true,
					name: true,
					sku: true,
					trackBatches: true,
					unit: { select: { id: true, name: true, abbreviation: true } },
				},
			},
			batch: {
				select: { id: true, batchNumber: true, expiryDate: true },
			},
		},
	},
} satisfies Prisma.TransferInclude;

const lockTransfer = async (tx: Tx, id: string) => {
	const locked = await tx.$queryRaw<Array<{ id: string }>>`
		SELECT id FROM "Transfer" WHERE id = ${id} FOR UPDATE
	`;
	if (locked.length === 0) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	const transfer = await tx.transfer.findUnique({
		where: { id },
		include: { items: { include: { product: true } } },
	});
	if (!transfer) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	return transfer;
};

const assertVersion = (expected: number | undefined, actual: number) => {
	if (expected !== undefined && expected !== actual) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Transfer was modified by another user. Please refresh and try again.",
		);
	}
};

const assertTransferView = async (
	transfer: { sourceWarehouseId: string; destinationWarehouseId: string },
	user: RequestUser,
) => {
	if (
		user.role !== UserRole.WAREHOUSE_MANAGER &&
		user.role !== UserRole.WAREHOUSE_STAFF
	) {
		return;
	}

	const scopeIds = await getAssignedWarehouseIds(user.userId);
	if (
		!scopeIds.includes(transfer.sourceWarehouseId) &&
		!scopeIds.includes(transfer.destinationWarehouseId)
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You do not have access to this warehouse",
		);
	}
};

const getWarehouseManagerIds = async (warehouseId: string) => {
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

const getTransferById = async (id: string, user: RequestUser) => {
	const transfer = await prisma.transfer.findUnique({
		where: { id },
		include: transferInclude,
	});

	if (!transfer) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	await assertTransferView(transfer, user);
	return transfer;
};

const listTransfers = async (query: ListTransfersQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.TransferWhereInput = {};

	const scopeIds = await getWarehouseScopeIds(user);
	if (scopeIds !== null) {
		if (scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.OR = [
			{ sourceWarehouseId: { in: scopeIds } },
			{ destinationWarehouseId: { in: scopeIds } },
		];
	}

	if (query.status) where.status = query.status;
	if (query.sourceId) where.sourceWarehouseId = query.sourceId;
	if (query.destinationId) where.destinationWarehouseId = query.destinationId;

	if (query.from || query.to) {
		where.createdAt = {
			...(query.from ? { gte: query.from } : {}),
			...(query.to ? { lte: query.to } : {}),
		};
	}

	if (query.searchTerm) {
		where.AND = [
			{
				OR: [
					{
						transferNumber: {
							contains: query.searchTerm,
							mode: "insensitive",
						},
					},
					{
						sourceWarehouse: {
							name: {
								contains: query.searchTerm,
								mode: "insensitive",
							},
						},
					},
					{
						destinationWarehouse: {
							name: {
								contains: query.searchTerm,
								mode: "insensitive",
							},
						},
					},
				],
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.TransferOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.transfer.count({ where }),
		prisma.transfer.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: transferInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createTransfer = async (
	payload: CreateTransferInput,
	user: RequestUser,
) => {
	if (payload.sourceWarehouseId === payload.destinationWarehouseId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Source and destination warehouses must differ",
		);
	}

	await assertWarehouseAccess(user, payload.sourceWarehouseId);

	const [warehouses, products, batches] = await Promise.all([
		prisma.warehouse.findMany({
			where: {
				id: {
					in: [payload.sourceWarehouseId, payload.destinationWarehouseId],
				},
			},
			select: { id: true, isActive: true },
		}),
		prisma.product.findMany({
			where: { id: { in: payload.items.map((item) => item.productId) } },
			select: { id: true, name: true, trackBatches: true, isActive: true },
		}),
		prisma.batch.findMany({
			where: {
				id: {
					in: payload.items
						.map((item) => item.batchId)
						.filter(Boolean) as string[],
				},
			},
			select: { id: true, productId: true },
		}),
	]);

	if (warehouses.length !== 2) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Source or destination warehouse not found",
		);
	}
	if (warehouses.some((warehouse) => !warehouse.isActive)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Source and destination warehouses must be active",
		);
	}

	const productMap = new Map(products.map((product) => [product.id, product]));
	const batchMap = new Map(batches.map((batch) => [batch.id, batch]));

	for (const item of payload.items) {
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
				`Inactive product "${product.name}" cannot be transferred`,
			);
		}

		if (product.trackBatches) {
			if (!item.batchId) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Batch is required for batch-tracked product "${product.name}"`,
				);
			}
			const batch = batchMap.get(item.batchId);
			if (!batch || batch.productId !== product.id) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Batch not found for product "${product.name}"`,
				);
			}
		} else if (item.batchId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`Batch cannot be set for non-batch product "${product.name}"`,
			);
		}
	}

	const created = await prisma.transfer.create({
		data: {
			transferNumber: generateDocNumber("TRF"),
			sourceWarehouseId: payload.sourceWarehouseId,
			destinationWarehouseId: payload.destinationWarehouseId,
			notes: payload.notes ?? null,
			requestedById: user.userId,
			items: {
				create: payload.items.map((item) => ({
					productId: item.productId,
					batchId: item.batchId ?? null,
					quantity: item.quantity,
				})),
			},
		},
		include: transferInclude,
	});

	const managerIds = (
		await getWarehouseManagerIds(payload.sourceWarehouseId)
	).filter((id) => id !== user.userId);
	if (managerIds.length > 0) {
		await notifyUsers({
			userIds: managerIds,
			type: "TRANSFER",
			title: `Transfer ${created.transferNumber} requested`,
			message: `${user.name} requested a stock transfer (${created.transferNumber}) from ${created.sourceWarehouse.name} to ${created.destinationWarehouse.name}.`,
			data: { transferId: created.id },
		}).catch(() => undefined);
	}

	return created;
};

const approveTransfer = async (
	id: string,
	version: number | undefined,
	user: RequestUser,
) => {
	const preview = await prisma.transfer.findUnique({
		where: { id },
		select: { sourceWarehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	await assertWarehouseAccess(user, preview.sourceWarehouseId);

	const result = await prisma.$transaction(async (tx) => {
		const transfer = await lockTransfer(tx, id);

		if (transfer.status !== TransferStatus.REQUESTED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only requested transfers can be approved",
			);
		}

		assertVersion(version, transfer.version);

		for (const item of transfer.items) {
			await reserveStock(tx, {
				warehouseId: transfer.sourceWarehouseId,
				productId: item.productId,
				quantity: item.quantity,
				transferItemId: item.id,
				batchId: item.product.trackBatches ? item.batchId : null,
				productLabel: item.product.name,
			});
		}

		await tx.transfer.update({
			where: { id },
			data: {
				status: TransferStatus.APPROVED,
				approvedById: user.userId,
				approvedAt: new Date(),
				version: transfer.version + 1,
			},
		});

		return tx.transfer.findUnique({
			where: { id },
			include: transferInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	await Promise.all(
		Array.from(new Set(result.items.map((item) => item.productId))).map(
			(productId) => refreshLowStockAlert(result.sourceWarehouseId, productId),
		),
	);
	emitToWarehouse(result.sourceWarehouseId, "stock:updated", {
		warehouseId: result.sourceWarehouseId,
	});

	await notifyUsers({
		userIds: [result.requestedById],
		type: "TRANSFER",
		title: `Transfer ${result.transferNumber} approved`,
		message: `Transfer ${result.transferNumber} has been approved and stock is reserved.`,
		data: { transferId: result.id },
	}).catch(() => undefined);

	return result;
};

const rejectTransfer = async (
	id: string,
	payload: TransferReasonInput,
	user: RequestUser,
) => {
	const preview = await prisma.transfer.findUnique({
		where: { id },
		select: { sourceWarehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	await assertWarehouseAccess(user, preview.sourceWarehouseId);

	const result = await prisma.$transaction(async (tx) => {
		const transfer = await lockTransfer(tx, id);

		if (transfer.status !== TransferStatus.REQUESTED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only requested transfers can be rejected",
			);
		}

		assertVersion(payload.version, transfer.version);

		await tx.transfer.update({
			where: { id },
			data: {
				status: TransferStatus.REJECTED,
				rejectionReason: payload.reason,
				rejectedById: user.userId,
				version: transfer.version + 1,
			},
		});

		return tx.transfer.findUnique({
			where: { id },
			include: transferInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	await notifyUsers({
		userIds: [result.requestedById],
		type: "TRANSFER",
		title: `Transfer ${result.transferNumber} rejected`,
		message: `Transfer ${result.transferNumber} was rejected. Reason: ${payload.reason}`,
		data: { transferId: result.id },
	}).catch(() => undefined);

	return result;
};

const cancelTransfer = async (
	id: string,
	payload: TransferReasonInput,
	user: RequestUser,
) => {
	const preview = await prisma.transfer.findUnique({
		where: { id },
		select: { sourceWarehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	await assertWarehouseAccess(user, preview.sourceWarehouseId);

	const result = await prisma.$transaction(async (tx) => {
		const transfer = await lockTransfer(tx, id);

		if (
			transfer.status !== TransferStatus.REQUESTED &&
			transfer.status !== TransferStatus.APPROVED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only requested or approved transfers can be cancelled before dispatch",
			);
		}

		assertVersion(payload.version, transfer.version);

		if (transfer.status === TransferStatus.APPROVED) {
			await releaseReservations(tx, {
				transferItemId: { in: transfer.items.map((item) => item.id) },
			});
		}

		await tx.transfer.update({
			where: { id },
			data: {
				status: TransferStatus.CANCELLED,
				cancellationReason: payload.reason,
				cancelledById: user.userId,
				version: transfer.version + 1,
			},
		});

		return tx.transfer.findUnique({
			where: { id },
			include: transferInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	await Promise.all(
		Array.from(new Set(result.items.map((item) => item.productId))).map(
			(productId) => refreshLowStockAlert(result.sourceWarehouseId, productId),
		),
	);
	emitToWarehouse(result.sourceWarehouseId, "stock:updated", {
		warehouseId: result.sourceWarehouseId,
	});

	return result;
};

const dispatchTransfer = async (
	id: string,
	version: number | undefined,
	user: RequestUser,
) => {
	const preview = await prisma.transfer.findUnique({
		where: { id },
		select: { sourceWarehouseId: true, transferNumber: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	await assertWarehouseAccess(user, preview.sourceWarehouseId);

	const result = await prisma.$transaction(async (tx) => {
		const transfer = await lockTransfer(tx, id);

		if (transfer.status !== TransferStatus.APPROVED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only approved transfers can be dispatched",
			);
		}

		assertVersion(version, transfer.version);

		const reservations = await tx.stockReservation.findMany({
			where: {
				transferItemId: { in: transfer.items.map((item) => item.id) },
				status: "ACTIVE",
			},
			include: { inventory: true },
		});

		const reservedTotal = reservations.reduce(
			(sum, reservation) => sum + reservation.quantity,
			0,
		);
		const requestedTotal = transfer.items.reduce(
			(sum, item) => sum + item.quantity,
			0,
		);

		if (reservedTotal !== requestedTotal) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Transfer reservations are not in sync with the requested quantities",
			);
		}

		await consumeReservations(tx, reservations, {
			type: "TRANSFER_OUT",
			referenceType: "TRANSFER",
			referenceId: transfer.id,
			referenceNumber: transfer.transferNumber,
			createdById: user.userId,
		});

		await tx.transfer.update({
			where: { id },
			data: {
				status: TransferStatus.IN_TRANSIT,
				dispatchedAt: new Date(),
				version: transfer.version + 1,
			},
		});

		return tx.transfer.findUnique({
			where: { id },
			include: transferInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	emitToWarehouse(result.sourceWarehouseId, "stock:updated", {
		warehouseId: result.sourceWarehouseId,
	});

	const destinationManagers = await getWarehouseManagerIds(
		result.destinationWarehouseId,
	);
	if (destinationManagers.length > 0) {
		await notifyUsers({
			userIds: destinationManagers,
			type: "TRANSFER",
			title: `Transfer ${result.transferNumber} in transit`,
			message: `Transfer ${result.transferNumber} from ${result.sourceWarehouse.name} is in transit to your warehouse.`,
			data: { transferId: result.id },
		}).catch(() => undefined);
	}

	return result;
};

const receiveTransfer = async (
	id: string,
	payload: ReceiveTransferInput,
	user: RequestUser,
) => {
	const preview = await prisma.transfer.findUnique({
		where: { id },
		select: { destinationWarehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}
	await assertWarehouseAccess(user, preview.destinationWarehouseId);

	const affectedProducts = new Set<string>();
	let destinationWarehouseId = preview.destinationWarehouseId;

	const result = await prisma.$transaction(async (tx) => {
		const transfer = await lockTransfer(tx, id);

		if (transfer.status !== TransferStatus.IN_TRANSIT) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Only in-transit transfers can be received",
			);
		}

		assertVersion(payload.version, transfer.version);
		destinationWarehouseId = transfer.destinationWarehouseId;

		const entries = payload.items ?? [];

		for (const item of transfer.items) {
			const entry =
				entries.find((row) => row.transferItemId === item.id) ??
				entries.find(
					(row) =>
						!row.transferItemId &&
						row.productId === item.productId &&
						(row.batchId ?? null) === (item.batchId ?? null),
				);

			if (payload.items && !entry) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Every transfer item must be included in the receive request",
				);
			}

			const receivedQuantity = entry?.receivedQuantity ?? item.quantity;
			const damagedQuantity = entry?.damagedQuantity ?? 0;
			const locationId = entry?.locationId ?? payload.defaultLocationId;

			if (receivedQuantity + damagedQuantity > item.quantity) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Received and damaged quantity cannot exceed the dispatched quantity",
				);
			}

			const hasDifference =
				receivedQuantity + damagedQuantity !== item.quantity;
			const differenceReason = entry?.differenceReason ?? null;

			if (hasDifference && !differenceReason) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"A difference reason is required when received quantities differ",
				);
			}

			if (receivedQuantity > 0 || damagedQuantity > 0) {
				if (!locationId) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						"A destination bin locationId is required to receive stock",
					);
				}

				const location = await tx.location.findUnique({
					where: { id: locationId },
				});
				if (!location) {
					throw new AppError(
						httpStatus.NOT_FOUND,
						"Destination location not found",
					);
				}
				if (location.warehouseId !== transfer.destinationWarehouseId) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						"Destination location must belong to the destination warehouse",
					);
				}

				await assertBinCapacity(
					tx,
					location,
					receivedQuantity + damagedQuantity,
				);

				if (receivedQuantity > 0) {
					await addStock(tx, {
						warehouseId: transfer.destinationWarehouseId,
						locationId,
						productId: item.productId,
						batchId: item.batchId,
						quantity: receivedQuantity,
						createdById: user.userId,
						movementType: "TRANSFER_IN",
						referenceType: "TRANSFER",
						referenceId: transfer.id,
						referenceNumber: transfer.transferNumber,
						note: differenceReason ?? undefined,
						skipCapacityCheck: true,
					});
				}

				if (damagedQuantity > 0) {
					const existing = await tx.inventory.findFirst({
						where: {
							warehouseId: transfer.destinationWarehouseId,
							locationId,
							productId: item.productId,
							batchId: item.batchId ?? null,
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
								warehouseId: transfer.destinationWarehouseId,
								locationId,
								productId: item.productId,
								batchId: item.batchId ?? null,
								quantityOnHand: 0,
								quantityDamaged: damagedQuantity,
							},
						});
					}
				}

				affectedProducts.add(item.productId);
			}

			await tx.transferItem.update({
				where: { id: item.id },
				data: {
					receivedQuantity,
					damagedQuantity,
					differenceReason,
				},
			});
		}

		await tx.transfer.update({
			where: { id },
			data: {
				status: TransferStatus.RECEIVED,
				receivedAt: new Date(),
				version: transfer.version + 1,
			},
		});

		return tx.transfer.findUnique({
			where: { id },
			include: transferInclude,
		});
	});

	if (!result) {
		throw new AppError(httpStatus.NOT_FOUND, "Transfer not found");
	}

	for (const productId of affectedProducts) {
		await refreshLowStockAlert(destinationWarehouseId, productId);
	}

	emitToWarehouse(destinationWarehouseId, "stock:updated", {
		warehouseId: destinationWarehouseId,
	});

	await notifyUsers({
		userIds: [result.requestedById],
		type: "TRANSFER",
		title: `Transfer ${result.transferNumber} received`,
		message: `Transfer ${result.transferNumber} has been received at ${result.destinationWarehouse.name}.`,
		data: { transferId: result.id },
	}).catch(() => undefined);

	return result;
};

export const transferService = {
	listTransfers,
	getTransferById,
	createTransfer,
	approveTransfer,
	rejectTransfer,
	cancelTransfer,
	dispatchTransfer,
	receiveTransfer,
};
