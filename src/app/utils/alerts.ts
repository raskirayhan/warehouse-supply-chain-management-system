import { NotificationType } from "../../generated/prisma/enums.js";
import { prisma } from "../lib/prisma.js";
import { redisClient } from "../lib/redis.js";
import { computeAvailableStock, isBatchExpired } from "./inventory.js";
import { getAlertRecipientIds, notifyUsers } from "./notifications.js";

export const refreshLowStockAlert = async (
	warehouseId: string,
	productId: string,
) => {
	const level = await prisma.reorderLevel.findUnique({
		where: {
			productId_warehouseId: { productId, warehouseId },
		},
		include: {
			product: { select: { name: true, sku: true } },
			warehouse: { select: { name: true } },
		},
	});

	if (!level) return;

	const available = await computeAvailableStock(prisma, warehouseId, productId);

	if (available < level.reorderLevel) {
		const result = await prisma.reorderLevel.updateMany({
			where: { id: level.id, lowStockAlertActive: false },
			data: { lowStockAlertActive: true },
		});

		if (result.count > 0) {
			const recipientIds = await getAlertRecipientIds(warehouseId);
			await notifyUsers({
				userIds: recipientIds,
				type: NotificationType.STOCK,
				title: `Low stock: ${level.product.name}`,
				message: `${level.product.name} (${level.product.sku}) at ${level.warehouse.name} is below its reorder level. Available: ${available}, reorder level: ${level.reorderLevel}.`,
				data: {
					warehouseId,
					productId,
					available,
					reorderLevel: level.reorderLevel,
				},
				email: true,
			}).catch((error) => console.error("Low-stock notify failed:", error));
		}
		return;
	}

	if (level.lowStockAlertActive) {
		await prisma.reorderLevel.updateMany({
			where: { id: level.id, lowStockAlertActive: true },
			data: { lowStockAlertActive: false },
		});
	}
};

/**
 * Scans batches expiring within the next 30 days (or already expired) that
 * still have stock on hand and raises an alert per batch/warehouse once per
 * 24 hours (deduped in Redis).
 */
export const runExpiryAlerts = async () => {
	const now = new Date();
	const threshold = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

	const inventories = await prisma.inventory.findMany({
		where: {
			quantityOnHand: { gt: 0 },
			batch: {
				expiryDate: { not: null, lte: threshold },
			},
		},
		include: {
			batch: { select: { id: true, batchNumber: true, expiryDate: true } },
			product: { select: { id: true, name: true, sku: true } },
			warehouse: { select: { id: true, name: true } },
		},
	});

	const grouped = new Map<
		string,
		{
			batchId: string;
			batchNumber: string;
			expiryDate: Date;
			productId: string;
			productName: string;
			productSku: string;
			warehouseId: string;
			warehouseName: string;
			quantity: number;
		}
	>();

	for (const row of inventories) {
		if (!row.batch?.expiryDate) continue;
		const key = `${row.batchId}:${row.warehouseId}`;
		const existing = grouped.get(key);
		const goodQty = Math.max(
			0,
			row.quantityOnHand - row.quantityReserved - row.quantityDamaged,
		);

		if (existing) {
			existing.quantity += goodQty;
		} else {
			grouped.set(key, {
				batchId: row.batch.id,
				batchNumber: row.batch.batchNumber,
				expiryDate: row.batch.expiryDate,
				productId: row.product.id,
				productName: row.product.name,
				productSku: row.product.sku,
				warehouseId: row.warehouse.id,
				warehouseName: row.warehouse.name,
				quantity: goodQty,
			});
		}
	}

	for (const item of grouped.values()) {
		if (item.quantity <= 0) continue;

		const dedupeKey = `alert:expiry:${item.batchId}:${item.warehouseId}`;
		const alreadySent = await redisClient.get(dedupeKey);
		if (alreadySent) continue;

		const daysToExpiry = Math.ceil(
			(item.expiryDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000),
		);
		const expired = isBatchExpired(item.expiryDate, now);
		const recipientIds = await getAlertRecipientIds(item.warehouseId);

		await notifyUsers({
			userIds: recipientIds,
			type: NotificationType.EXPIRY,
			title: expired
				? `Expired stock: ${item.productName}`
				: `Expiring soon: ${item.productName}`,
			message: expired
				? `Batch ${item.batchNumber} of ${item.productName} (${item.productSku}) at ${item.warehouseName} expired on ${item.expiryDate.toISOString().slice(0, 10)}. Quantity on hand: ${item.quantity}.`
				: `Batch ${item.batchNumber} of ${item.productName} (${item.productSku}) at ${item.warehouseName} expires in ${daysToExpiry} day(s) on ${item.expiryDate.toISOString().slice(0, 10)}. Quantity on hand: ${item.quantity}.`,
			data: {
				warehouseId: item.warehouseId,
				productId: item.productId,
				batchId: item.batchId,
				batchNumber: item.batchNumber,
				expiryDate: item.expiryDate.toISOString(),
				daysToExpiry,
				quantity: item.quantity,
			},
			email: true,
		}).catch((error) => console.error("Expiry notify failed:", error));

		await redisClient.set(dedupeKey, "1", { EX: 24 * 60 * 60 });
	}
};
