import httpStatus from "http-status";
import type { Prisma } from "../../generated/prisma/client.js";
import type { MovementType } from "../../generated/prisma/enums.js";
import { AppError } from "../errors/AppError.js";
import type { prisma } from "../lib/prisma.js";

export const startOfTodayUtc = (now: Date = new Date()) =>
	new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export const isBatchExpired = (
	expiryDate: Date | null | undefined,
	now: Date = new Date(),
) => {
	if (!expiryDate) return false;
	return startOfTodayUtc(expiryDate).getTime() < startOfTodayUtc(now).getTime();
};

export const availableQuantity = (
	row: {
		quantityOnHand: number;
		quantityReserved: number;
		quantityDamaged: number;
	},
	expiryDate?: Date | null,
) => {
	if (isBatchExpired(expiryDate)) return 0;
	return Math.max(
		0,
		row.quantityOnHand - row.quantityReserved - row.quantityDamaged,
	);
};

type LockedInventoryRow = {
	id: string;
	quantityOnHand: number;
	quantityReserved: number;
	quantityDamaged: number;
	batchId: string | null;
	locationId: string;
	createdAt: Date;
};

export const lockInventoryRows = async (
	tx: Prisma.TransactionClient,
	options: {
		warehouseId: string;
		productId: string;
		batchId?: string | null;
	},
): Promise<LockedInventoryRow[]> => {
	if (options.batchId === undefined) {
		return tx.$queryRaw<LockedInventoryRow[]>`
			SELECT id, "quantityOnHand", "quantityReserved", "quantityDamaged", "batchId", "locationId", "createdAt"
			FROM "Inventory"
			WHERE "warehouseId" = ${options.warehouseId} AND "productId" = ${options.productId}
			FOR UPDATE
		`;
	}

	if (options.batchId === null) {
		return tx.$queryRaw<LockedInventoryRow[]>`
			SELECT id, "quantityOnHand", "quantityReserved", "quantityDamaged", "batchId", "locationId", "createdAt"
			FROM "Inventory"
			WHERE "warehouseId" = ${options.warehouseId} AND "productId" = ${options.productId}
				AND "batchId" IS NULL
			FOR UPDATE
		`;
	}

	return tx.$queryRaw<LockedInventoryRow[]>`
		SELECT id, "quantityOnHand", "quantityReserved", "quantityDamaged", "batchId", "locationId", "createdAt"
		FROM "Inventory"
		WHERE "warehouseId" = ${options.warehouseId} AND "productId" = ${options.productId}
			AND "batchId" = ${options.batchId}
		FOR UPDATE
	`;
};

export type ReserveStockInput = {
	warehouseId: string;
	productId: string;
	quantity: number;
	salesOrderItemId?: string;
	transferItemId?: string;
	batchId?: string | null;
	productLabel?: string;
};

export type ReservationAllocation = {
	reservationId: string;
	inventoryId: string;
	quantity: number;
	batchId: string | null;
	locationId: string;
};

/**
 * Reserves stock all-or-nothing inside the caller's transaction using row locks
 * and FEFO ordering (earliest expiry first, non-batch stock last). Throws 409
 * when available stock cannot cover the full requested quantity.
 */
export const reserveStock = async (
	tx: Prisma.TransactionClient,
	input: ReserveStockInput,
): Promise<ReservationAllocation[]> => {
	if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Reservation quantity must be greater than zero",
		);
	}

	const rows = await lockInventoryRows(tx, {
		warehouseId: input.warehouseId,
		productId: input.productId,
		batchId: input.batchId,
	});

	if (rows.length === 0) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Insufficient stock${input.productLabel ? ` for ${input.productLabel}` : ""}`,
		);
	}

	const batchIds = Array.from(
		new Set(rows.map((row) => row.batchId).filter(Boolean)),
	) as string[];

	const batches =
		batchIds.length > 0
			? await tx.batch.findMany({
					where: { id: { in: batchIds } },
					select: { id: true, expiryDate: true },
				})
			: [];

	const expiryMap = new Map<string, Date | null>();
	for (const batch of batches) {
		expiryMap.set(batch.id, batch.expiryDate);
	}

	const ordered = [...rows].sort((left, right) => {
		const leftExpiry = left.batchId ? expiryMap.get(left.batchId) : null;
		const rightExpiry = right.batchId ? expiryMap.get(right.batchId) : null;

		if (leftExpiry && rightExpiry) {
			return leftExpiry.getTime() - rightExpiry.getTime();
		}
		if (leftExpiry && !rightExpiry) return -1;
		if (!leftExpiry && rightExpiry) return 1;
		return left.createdAt.getTime() - right.createdAt.getTime();
	});

	let remaining = input.quantity;
	const allocations: ReservationAllocation[] = [];

	for (const row of ordered) {
		if (remaining <= 0) break;

		const expiryDate = row.batchId ? expiryMap.get(row.batchId) : null;
		const available = availableQuantity(row, expiryDate);
		if (available <= 0) continue;

		const take = Math.min(available, remaining);

		await tx.inventory.update({
			where: { id: row.id },
			data: { quantityReserved: { increment: take } },
		});

		const reservation = await tx.stockReservation.create({
			data: {
				inventoryId: row.id,
				quantity: take,
				salesOrderItemId: input.salesOrderItemId ?? null,
				transferItemId: input.transferItemId ?? null,
			},
		});

		allocations.push({
			reservationId: reservation.id,
			inventoryId: row.id,
			quantity: take,
			batchId: row.batchId,
			locationId: row.locationId,
		});

		remaining -= take;
	}

	if (remaining > 0) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Insufficient stock${input.productLabel ? ` for ${input.productLabel}` : ""}`,
		);
	}

	return allocations;
};

type ReservationWithInventory = Prisma.StockReservationGetPayload<{
	include: { inventory: true };
}>;

export const releaseReservations = async (
	tx: Prisma.TransactionClient,
	where: Prisma.StockReservationWhereInput,
): Promise<number> => {
	const reservations = await tx.stockReservation.findMany({
		where: { ...where, status: "ACTIVE" },
		include: { inventory: true },
	});

	for (const reservation of reservations) {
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

	return reservations.length;
};

export type ConsumeContext = {
	type: MovementType;
	referenceType: string;
	referenceId: string;
	referenceNumber: string;
	createdById: string;
	note?: string;
	reason?: string;
};

/**
 * Fulfils ACTIVE reservations: deducts on-hand and reserved stock, writes a
 * StockMovement per allocation and marks the reservation FULFILLED.
 */
export const consumeReservations = async (
	tx: Prisma.TransactionClient,
	reservations: ReservationWithInventory[],
	context: ConsumeContext,
) => {
	const consumed: Array<{
		inventoryId: string;
		batchId: string | null;
		locationId: string;
		quantity: number;
	}> = [];

	for (const reservation of reservations) {
		if (reservation.status !== "ACTIVE") continue;

		const updated = await tx.$queryRaw<Array<{ id: string }>>`
			UPDATE "Inventory"
			SET "quantityOnHand" = "quantityOnHand" - ${reservation.quantity},
				"quantityReserved" = GREATEST(0, "quantityReserved" - ${reservation.quantity}),
				"updatedAt" = NOW()
			WHERE id = ${reservation.inventoryId}
				AND "quantityOnHand" >= ${reservation.quantity}
			RETURNING id
		`;

		if (updated.length === 0) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Reserved stock is no longer available to fulfil",
			);
		}

		await tx.stockReservation.update({
			where: { id: reservation.id },
			data: { status: "FULFILLED", fulfilledAt: new Date() },
		});

		await tx.stockMovement.create({
			data: {
				type: context.type,
				productId: reservation.inventory.productId,
				batchId: reservation.inventory.batchId,
				warehouseId: reservation.inventory.warehouseId,
				locationId: reservation.inventory.locationId,
				quantity: reservation.quantity,
				referenceType: context.referenceType,
				referenceId: context.referenceId,
				referenceNumber: context.referenceNumber,
				note: context.note,
				reason: context.reason,
				createdById: context.createdById,
			},
		});

		consumed.push({
			inventoryId: reservation.inventoryId,
			batchId: reservation.inventory.batchId,
			locationId: reservation.inventory.locationId,
			quantity: reservation.quantity,
		});
	}

	return consumed;
};

export const assertBinCapacity = async (
	tx: Prisma.TransactionClient,
	location: {
		id: string;
		warehouseId: string;
		type: string;
		capacity: number | null;
		isActive: boolean;
	},
	additionalQuantity: number,
) => {
	if (!location.isActive) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Selected bin location is inactive",
		);
	}

	if (location.type !== "BIN") {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Stock must be stored in a BIN location",
		);
	}

	if (location.capacity === null || location.capacity === undefined) return;

	const aggregate = await tx.inventory.aggregate({
		where: { locationId: location.id },
		_sum: { quantityOnHand: true, quantityDamaged: true },
	});

	const current =
		(aggregate._sum.quantityOnHand ?? 0) +
		(aggregate._sum.quantityDamaged ?? 0);

	if (current + additionalQuantity > location.capacity) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Bin capacity exceeded. Available capacity: ${Math.max(0, location.capacity - current)}`,
		);
	}
};

export type AddStockInput = {
	warehouseId: string;
	locationId: string;
	productId: string;
	batchId?: string | null;
	quantity: number;
	createdById: string;
	movementType: MovementType;
	referenceType?: string;
	referenceId?: string;
	referenceNumber?: string;
	reason?: string;
	note?: string;
	skipCapacityCheck?: boolean;
};

export const addStock = async (
	tx: Prisma.TransactionClient,
	input: AddStockInput,
) => {
	if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Stock quantity must be greater than zero",
		);
	}

	const location = await tx.location.findUnique({
		where: { id: input.locationId },
	});

	if (!location) {
		throw new AppError(httpStatus.NOT_FOUND, "Location not found");
	}

	if (location.warehouseId !== input.warehouseId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Location does not belong to the selected warehouse",
		);
	}

	if (!input.skipCapacityCheck) {
		await assertBinCapacity(tx, location, input.quantity);
	}

	const batchId = input.batchId ?? null;

	const existing = await tx.inventory.findFirst({
		where: {
			warehouseId: input.warehouseId,
			locationId: input.locationId,
			productId: input.productId,
			batchId,
		},
	});

	let inventory: Awaited<ReturnType<typeof tx.inventory.create>>;
	if (existing) {
		inventory = await tx.inventory.update({
			where: { id: existing.id },
			data: { quantityOnHand: { increment: input.quantity } },
		});
	} else {
		inventory = await tx.inventory.create({
			data: {
				warehouseId: input.warehouseId,
				locationId: input.locationId,
				productId: input.productId,
				batchId,
				quantityOnHand: input.quantity,
			},
		});
	}

	await tx.stockMovement.create({
		data: {
			type: input.movementType,
			productId: input.productId,
			batchId,
			warehouseId: input.warehouseId,
			locationId: input.locationId,
			quantity: input.quantity,
			referenceType: input.referenceType,
			referenceId: input.referenceId,
			referenceNumber: input.referenceNumber,
			reason: input.reason,
			note: input.note,
			createdById: input.createdById,
		},
	});

	return inventory;
};

export const computeAvailableStock = async (
	db: Prisma.TransactionClient | typeof prisma,
	warehouseId: string,
	productId: string,
) => {
	const rows = await (db as Prisma.TransactionClient).inventory.findMany({
		where: { warehouseId, productId },
		include: { batch: { select: { expiryDate: true } } },
	});

	return rows.reduce(
		(total, row) =>
			total + availableQuantity(row, row.batch?.expiryDate ?? null),
		0,
	);
};
