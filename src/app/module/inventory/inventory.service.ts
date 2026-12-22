import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToWarehouse } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import {
	assertBinCapacity,
	availableQuantity,
	isBatchExpired,
} from "../../utils/inventory.js";
import { notifyRole } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	AdjustmentInput,
	ListInventoryQuery,
	ListMovementsQuery,
} from "./inventory.validation.js";

const listInventory = async (query: ListInventoryQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.InventoryWhereInput = {};

	const scopeIds = await getWarehouseScopeIds(user);
	if (scopeIds !== null) {
		if (scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouseId = { in: scopeIds };
	}

	if (query.warehouseId) {
		if (scopeIds !== null && !scopeIds.includes(query.warehouseId)) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this warehouse",
			);
		}
		where.warehouseId = query.warehouseId;
	}
	if (query.productId) where.productId = query.productId;
	if (query.locationId) where.locationId = query.locationId;
	if (query.batchId) where.batchId = query.batchId;

	if (query.searchTerm) {
		where.OR = [
			{
				product: {
					name: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
			{
				product: {
					sku: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
			{
				location: {
					code: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
			{
				batch: {
					batchNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.InventoryOrderByWithRelationInput;

	const [total, rows] = await Promise.all([
		prisma.inventory.count({ where }),
		prisma.inventory.findMany({
			where,
			skip,
			take: limit,
			orderBy,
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
				warehouse: { select: { id: true, name: true, code: true } },
				location: {
					select: { id: true, code: true, type: true, capacity: true },
				},
				batch: {
					select: {
						id: true,
						batchNumber: true,
						expiryDate: true,
						manufactureDate: true,
					},
				},
			},
		}),
	]);

	const data = rows.map((row) => ({
		...row,
		available: availableQuantity(row, row.batch?.expiryDate ?? null),
		isExpired: isBatchExpired(row.batch?.expiryDate ?? null),
	}));

	return { data, meta: buildMeta(page, limit, total) };
};

const listMovements = async (query: ListMovementsQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.StockMovementWhereInput = {};

	const scopeIds = await getWarehouseScopeIds(user);
	if (scopeIds !== null) {
		if (scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouseId = { in: scopeIds };
	}

	if (query.warehouseId) {
		if (scopeIds !== null && !scopeIds.includes(query.warehouseId)) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this warehouse",
			);
		}
		where.warehouseId = query.warehouseId;
	}
	if (query.productId) where.productId = query.productId;
	if (query.type) where.type = query.type;

	if (query.from || query.to) {
		where.createdAt = {
			...(query.from ? { gte: query.from } : {}),
			...(query.to ? { lte: query.to } : {}),
		};
	}

	if (query.searchTerm) {
		where.OR = [
			{
				referenceNumber: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
			{ reason: { contains: query.searchTerm, mode: "insensitive" } },
			{ note: { contains: query.searchTerm, mode: "insensitive" } },
			{
				product: {
					name: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.StockMovementOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.stockMovement.count({ where }),
		prisma.stockMovement.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: {
				product: { select: { id: true, name: true, sku: true } },
				batch: { select: { id: true, batchNumber: true, expiryDate: true } },
				warehouse: { select: { id: true, name: true, code: true } },
				location: { select: { id: true, code: true, type: true } },
				createdBy: { select: { id: true, name: true, email: true } },
			},
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const adjustStock = async (payload: AdjustmentInput, user: RequestUser) => {
	await assertWarehouseAccess(user, payload.warehouseId);

	const [warehouse, location, product, batch] = await Promise.all([
		prisma.warehouse.findUnique({
			where: { id: payload.warehouseId },
			select: { id: true },
		}),
		prisma.location.findUnique({ where: { id: payload.locationId } }),
		prisma.product.findUnique({ where: { id: payload.productId } }),
		payload.batchId
			? prisma.batch.findUnique({ where: { id: payload.batchId } })
			: Promise.resolve(null),
	]);

	if (!warehouse) {
		throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}
	if (!location) {
		throw new AppError(httpStatus.NOT_FOUND, "Location not found");
	}
	if (location.warehouseId !== payload.warehouseId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Location does not belong to the selected warehouse",
		);
	}
	if (location.type !== "BIN") {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Stock adjustments can only target a BIN location",
		);
	}
	if (!product) {
		throw new AppError(httpStatus.NOT_FOUND, "Product not found");
	}

	if (product.trackBatches && !payload.batchId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Batch is required for a batch-tracked product",
		);
	}
	if (!product.trackBatches && payload.batchId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Batch cannot be set for a non-batch-tracked product",
		);
	}
	if (payload.batchId) {
		if (!batch || batch.productId !== product.id) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Batch not found for the selected product",
			);
		}
	}

	const batchId = payload.batchId ?? null;

	const result = await prisma.$transaction(async (tx) => {
		const existingRows = await tx.$queryRaw<
			Array<{
				id: string;
				quantityOnHand: number;
				quantityReserved: number;
				quantityDamaged: number;
			}>
		>`
			SELECT id, "quantityOnHand", "quantityReserved", "quantityDamaged"
			FROM "Inventory"
			WHERE "warehouseId" = ${payload.warehouseId}
				AND "locationId" = ${location.id}
				AND "productId" = ${payload.productId}
				AND (${batchId}::text IS NULL AND "batchId" IS NULL OR "batchId" = ${batchId})
			FOR UPDATE
		`;

		const existing = existingRows[0];
		const currentOnHand = existing?.quantityOnHand ?? 0;

		const targetOnHand =
			payload.newQuantity !== undefined
				? payload.newQuantity
				: currentOnHand + (payload.quantityChange ?? 0);

		if (targetOnHand < 0) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Stock quantity cannot become negative",
			);
		}

		const delta = targetOnHand - currentOnHand;
		if (delta === 0) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Adjustment results in no change to stock quantity",
			);
		}

		if (delta > 0) {
			await assertBinCapacity(tx, location, delta);
		}

		const adjustmentInclude = {
			product: { select: { id: true, name: true, sku: true } },
			location: { select: { id: true, code: true, type: true } },
			batch: { select: { id: true, batchNumber: true } },
		} satisfies Prisma.InventoryInclude;

		let inventory: Prisma.InventoryGetPayload<{
			include: typeof adjustmentInclude;
		}>;
		if (existing) {
			inventory = await tx.inventory.update({
				where: { id: existing.id },
				data: { quantityOnHand: targetOnHand },
				include: adjustmentInclude,
			});
		} else {
			inventory = await tx.inventory.create({
				data: {
					warehouseId: payload.warehouseId,
					locationId: location.id,
					productId: payload.productId,
					batchId,
					quantityOnHand: targetOnHand,
				},
				include: adjustmentInclude,
			});
		}

		await tx.stockMovement.create({
			data: {
				type: "ADJUSTMENT",
				productId: payload.productId,
				batchId,
				warehouseId: payload.warehouseId,
				locationId: location.id,
				quantity: Math.abs(delta),
				referenceType:
					delta > 0 ? "ADJUSTMENT_INCREASE" : "ADJUSTMENT_DECREASE",
				reason: payload.reason,
				note: payload.note,
				createdById: user.userId,
			},
		});

		const newReserved = existing?.quantityReserved ?? 0;
		let flaggedCount = 0;

		if (existing && targetOnHand < newReserved) {
			const flagResult = await tx.stockReservation.updateMany({
				where: { inventoryId: existing.id, status: "ACTIVE" },
				data: {
					flagged: true,
					flagReason: `Stock adjusted below reserved quantity: ${payload.reason}`,
				},
			});
			flaggedCount = flagResult.count;
		}

		return { inventory, delta, flaggedCount };
	});

	await refreshLowStockAlert(payload.warehouseId, payload.productId);

	if (result.flaggedCount > 0) {
		await notifyRole([UserRole.ADMIN, UserRole.SALES_OFFICER], {
			type: "STOCK",
			title: "Reservation flagged after stock adjustment",
			message: `${result.flaggedCount} reservation(s) for ${product.name} at ${warehouse ? "the warehouse" : ""} are now above available stock and were flagged.`,
			data: {
				warehouseId: payload.warehouseId,
				productId: payload.productId,
				flaggedReservations: result.flaggedCount,
			},
		}).catch((error) => console.error("Flag notification failed:", error));
	}

	emitToWarehouse(payload.warehouseId, "stock:updated", {
		warehouseId: payload.warehouseId,
		productId: payload.productId,
	});

	return result.inventory;
};

export const inventoryService = {
	listInventory,
	listMovements,
	adjustStock,
};
