import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	GRNStatus,
	PurchaseOrderStatus,
	UserRole,
	UserStatus,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToWarehouse } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import { addStock } from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { generateDocNumber } from "../../utils/sequence.js";
import { isDateOnlyInPast } from "../../utils/validation.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	CreateGrnInput,
	ListGrnsQuery,
	PutawayEntryInput,
	PutawayInput,
	ReviewGrnInput,
} from "./grn.validation.js";

const grnInclude = {
	purchaseOrder: {
		select: {
			id: true,
			poNumber: true,
			status: true,
			supplierId: true,
			warehouseId: true,
			supplier: { select: { id: true, companyName: true } },
		},
	},
	warehouse: { select: { id: true, name: true, code: true } },
	createdBy: { select: { id: true, name: true, email: true } },
	reviewedBy: { select: { id: true, name: true, email: true } },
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
			batch: {
				select: {
					id: true,
					batchNumber: true,
					expiryDate: true,
					manufactureDate: true,
				},
			},
			location: { select: { id: true, code: true, type: true } },
			putawayBy: { select: { id: true, name: true, email: true } },
			purchaseOrderItem: {
				select: {
					id: true,
					productId: true,
					quantity: true,
					acceptedQuantity: true,
				},
			},
		},
	},
} satisfies Prisma.GRNInclude;

const normalizePutawayEntries = (
	payload: PutawayInput,
): PutawayEntryInput[] => {
	if (Array.isArray(payload)) return payload;
	if ("entries" in payload) return payload.entries;
	return payload.items;
};

const assertGrnScope = async (
	grn: { warehouseId: string },
	user: RequestUser,
) => {
	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		await assertWarehouseAccess(user, grn.warehouseId);
	}
};

const getGrnById = async (id: string, user: RequestUser) => {
	const grn = await prisma.gRN.findUnique({
		where: { id },
		include: grnInclude,
	});

	if (!grn) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}

	await assertGrnScope(grn, user);
	return grn;
};

const listGrns = async (query: ListGrnsQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.GRNWhereInput = {};

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const scopeIds = await getWarehouseScopeIds(user);
		if (!scopeIds || scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouseId = { in: scopeIds };
	}

	if (query.purchaseOrderId) where.purchaseOrderId = query.purchaseOrderId;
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
			{ grnNumber: { contains: query.searchTerm, mode: "insensitive" } },
			{
				purchaseOrder: {
					poNumber: {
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
	} as Prisma.GRNOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.gRN.count({ where }),
		prisma.gRN.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: grnInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createGrn = async (payload: CreateGrnInput, user: RequestUser) => {
	const poPreview = await prisma.purchaseOrder.findUnique({
		where: { id: payload.purchaseOrderId },
		select: { warehouseId: true },
	});

	if (!poPreview) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	await assertWarehouseAccess(user, poPreview.warehouseId);

	const products = await prisma.product.findMany({
		where: { id: { in: payload.items.map((item) => item.productId) } },
		select: {
			id: true,
			name: true,
			trackBatches: true,
		},
	});
	const productMap = new Map(products.map((product) => [product.id, product]));

	const result = await prisma.$transaction(async (tx) => {
		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "PurchaseOrder" WHERE id = ${payload.purchaseOrderId} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
		}

		const po = await tx.purchaseOrder.findUnique({
			where: { id: payload.purchaseOrderId },
			include: { items: true },
		});
		if (!po) {
			throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
		}

		if (
			po.status !== PurchaseOrderStatus.SENT &&
			po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"GRN requires a SENT or PARTIALLY_RECEIVED purchase order",
			);
		}

		const poItemByProduct = new Map(
			po.items.map((item) => [item.productId, item]),
		);

		let requiresReview = false;
		const preparedItems: Array<{
			purchaseOrderItemId: string;
			productId: string;
			acceptedQuantity: number;
			damagedQuantity: number;
			shortQuantity: number;
			batchId: string | null;
			batchNumber: string | null;
			expiryDate: Date | null;
		}> = [];

		const acceptedByPoItem = new Map<string, number>();

		for (const item of payload.items) {
			const product = productMap.get(item.productId);
			if (!product) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"One or more products do not exist",
				);
			}

			const poItem = poItemByProduct.get(item.productId);
			if (!poItem) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Product "${product.name}" is not part of this purchase order`,
				);
			}

			let accepted = item.acceptedQuantity ?? 0;
			let damaged = item.damagedQuantity ?? 0;
			const short = item.shortQuantity ?? 0;

			if (accepted + damaged + short <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Each GRN item must record a quantity for "${product.name}"`,
				);
			}

			const remaining =
				poItem.quantity -
				poItem.acceptedQuantity -
				(acceptedByPoItem.get(poItem.id) ?? 0);

			if (accepted + damaged + short > remaining) {
				throw new AppError(
					httpStatus.CONFLICT,
					`Received quantity for "${product.name}" cannot exceed the remaining ordered quantity (${remaining})`,
				);
			}

			let batchId: string | null = null;
			let batchNumber: string | null = null;
			let expiryDate: Date | null = item.expiryDate ?? null;

			if (product.trackBatches) {
				if (!item.batchNumber || !item.expiryDate) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						`Batch number and expiry date are required for "${product.name}"`,
					);
				}

				batchNumber = item.batchNumber;
				expiryDate = item.expiryDate;

				if (isDateOnlyInPast(expiryDate)) {
					// Expired goods arriving at receiving are recorded as damaged.
					damaged += accepted;
					accepted = 0;
				}

				const existingBatch = await tx.batch.findUnique({
					where: {
						productId_batchNumber: {
							productId: product.id,
							batchNumber: item.batchNumber,
						},
					},
				});

				if (existingBatch) {
					const existingExpiry = existingBatch.expiryDate;
					if (
						existingExpiry &&
						existingExpiry.toISOString().slice(0, 10) !==
							expiryDate.toISOString().slice(0, 10)
					) {
						throw new AppError(
							httpStatus.CONFLICT,
							`Batch "${item.batchNumber}" for "${product.name}" already exists with a different expiry date`,
						);
					}

					const updatedBatch = await tx.batch.update({
						where: { id: existingBatch.id },
						data: {
							expiryDate: existingExpiry ?? expiryDate,
							manufactureDate:
								existingBatch.manufactureDate ?? item.manufactureDate ?? null,
						},
					});
					batchId = updatedBatch.id;
				} else {
					const createdBatch = await tx.batch.create({
						data: {
							productId: product.id,
							batchNumber: item.batchNumber,
							manufactureDate: item.manufactureDate ?? null,
							expiryDate,
						},
					});
					batchId = createdBatch.id;
				}
			} else if (item.batchNumber || item.expiryDate || item.manufactureDate) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Batch details are not allowed for non-batch product "${product.name}"`,
				);
			}

			if (damaged > 0 || short > 0) requiresReview = true;

			acceptedByPoItem.set(
				poItem.id,
				(acceptedByPoItem.get(poItem.id) ?? 0) + accepted,
			);

			preparedItems.push({
				purchaseOrderItemId: poItem.id,
				productId: product.id,
				acceptedQuantity: accepted,
				damagedQuantity: damaged,
				shortQuantity: short,
				batchId,
				batchNumber,
				expiryDate,
			});
		}

		const grn = await tx.gRN.create({
			data: {
				grnNumber: generateDocNumber("GRN"),
				purchaseOrderId: po.id,
				warehouseId: po.warehouseId,
				status: requiresReview ? GRNStatus.SUBMITTED : GRNStatus.REVIEWED,
				requiresReview,
				photos: payload.photos ?? [],
				createdById: user.userId,
				items: {
					create: preparedItems.map((item) => ({
						purchaseOrderItemId: item.purchaseOrderItemId,
						productId: item.productId,
						acceptedQuantity: item.acceptedQuantity,
						damagedQuantity: item.damagedQuantity,
						shortQuantity: item.shortQuantity,
						batchId: item.batchId,
						batchNumber: item.batchNumber,
						expiryDate: item.expiryDate,
					})),
				},
			},
			include: grnInclude,
		});

		for (const [poItemId, accepted] of acceptedByPoItem.entries()) {
			if (accepted <= 0) continue;
			await tx.purchaseOrderItem.update({
				where: { id: poItemId },
				data: { acceptedQuantity: { increment: accepted } },
			});
		}

		const refreshedItems = await tx.purchaseOrderItem.findMany({
			where: { purchaseOrderId: po.id },
		});
		const allReceived = refreshedItems.every(
			(item) => item.acceptedQuantity >= item.quantity,
		);

		await tx.purchaseOrder.update({
			where: { id: po.id },
			data: {
				status: allReceived
					? PurchaseOrderStatus.RECEIVED
					: PurchaseOrderStatus.PARTIALLY_RECEIVED,
				version: po.version + 1,
			},
		});

		return grn;
	});

	if (result.requiresReview) {
		const managers = await prisma.user.findMany({
			where: {
				role: UserRole.WAREHOUSE_MANAGER,
				status: UserStatus.ACTIVE,
				warehouses: { some: { warehouseId: result.warehouseId } },
			},
			select: { id: true },
		});

		if (managers.length > 0) {
			const { notifyUsers } = await import("../../utils/notifications.js");
			await notifyUsers({
				userIds: managers.map((manager) => manager.id),
				type: "PURCHASE",
				title: `GRN ${result.grnNumber} requires review`,
				message: `GRN ${result.grnNumber} for ${result.purchaseOrder.poNumber} recorded damaged or short items and requires Warehouse Manager review.`,
				data: { grnId: result.id, purchaseOrderId: result.purchaseOrderId },
			}).catch(() => undefined);
		}
	}

	return result;
};

const reviewGrn = async (
	id: string,
	payload: ReviewGrnInput,
	user: RequestUser,
) => {
	const existing = await prisma.gRN.findUnique({ where: { id } });
	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}

	await assertWarehouseAccess(user, existing.warehouseId);

	if (existing.status === GRNStatus.REVIEWED) {
		throw new AppError(httpStatus.CONFLICT, "GRN has already been reviewed");
	}

	if (!existing.requiresReview) {
		throw new AppError(httpStatus.CONFLICT, "GRN does not require review");
	}

	const updated = await prisma.gRN.update({
		where: { id },
		data: {
			status: GRNStatus.REVIEWED,
			reviewNote: payload.reviewNote,
			reviewedById: user.userId,
			reviewedAt: new Date(),
			...(payload.photos ? { photos: { push: payload.photos } } : {}),
		},
		include: grnInclude,
	});

	return updated;
};

const putawayGrn = async (
	id: string,
	payload: PutawayInput,
	user: RequestUser,
) => {
	const entries = normalizePutawayEntries(payload);

	const preview = await prisma.gRN.findUnique({
		where: { id },
		select: { warehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}
	await assertWarehouseAccess(user, preview.warehouseId);

	const affectedProducts = new Set<string>();
	let warehouseId = preview.warehouseId;

	const result = await prisma.$transaction(async (tx) => {
		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "GRN" WHERE id = ${id} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
		}

		const grn = await tx.gRN.findUnique({
			where: { id },
			include: { items: true },
		});
		if (!grn) {
			throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
		}

		warehouseId = grn.warehouseId;

		const grouped = new Map<string, PutawayEntryInput[]>();
		for (const entry of entries) {
			const list = grouped.get(entry.grnItemId) ?? [];
			list.push(entry);
			grouped.set(entry.grnItemId, list);
		}

		const now = new Date();

		for (const [grnItemId, allocations] of grouped.entries()) {
			const item = grn.items.find((row) => row.id === grnItemId);
			if (!item) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"GRN item not found in this GRN",
				);
			}

			if (item.putawayAt || item.locationId) {
				throw new AppError(
					httpStatus.CONFLICT,
					"One or more GRN items have already been put away",
				);
			}

			if (item.acceptedQuantity <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"GRN item has no accepted quantity to put away",
				);
			}

			const allocationTotal = allocations.reduce(
				(sum, entry) => sum + entry.quantity,
				0,
			);

			if (allocationTotal !== item.acceptedQuantity) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Putaway quantity (${allocationTotal}) must equal the accepted quantity (${item.acceptedQuantity})`,
				);
			}

			for (let index = 0; index < allocations.length; index += 1) {
				const allocation = allocations[index];
				if (!allocation) continue;

				if (index === 0) {
					await tx.gRNItem.update({
						where: { id: item.id },
						data: {
							acceptedQuantity: allocation.quantity,
							locationId: allocation.locationId,
							putawayById: user.userId,
							putawayAt: now,
						},
					});
				} else {
					await tx.gRNItem.create({
						data: {
							grnId: grn.id,
							purchaseOrderItemId: item.purchaseOrderItemId,
							productId: item.productId,
							acceptedQuantity: allocation.quantity,
							damagedQuantity: 0,
							shortQuantity: 0,
							batchId: item.batchId,
							batchNumber: item.batchNumber,
							expiryDate: item.expiryDate,
							locationId: allocation.locationId,
							putawayById: user.userId,
							putawayAt: now,
						},
					});
				}

				await addStock(tx, {
					warehouseId: grn.warehouseId,
					locationId: allocation.locationId,
					productId: item.productId,
					batchId: item.batchId,
					quantity: allocation.quantity,
					createdById: user.userId,
					movementType: "RECEIPT",
					referenceType: "GRN",
					referenceId: grn.id,
					referenceNumber: grn.grnNumber,
				});

				affectedProducts.add(item.productId);
			}
		}

		return tx.gRN.findUnique({
			where: { id },
			include: grnInclude,
		});
	});

	for (const productId of affectedProducts) {
		await refreshLowStockAlert(warehouseId, productId);
	}

	emitToWarehouse(warehouseId, "stock:updated", { warehouseId });

	return result;
};

export const grnService = {
	listGrns,
	getGrnById,
	createGrn,
	reviewGrn,
	putawayGrn,
};
