import httpStatus from "http-status";
import {
	PurchaseOrderStatus,
	SalesOrderStatus,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { availableQuantity } from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type { ListForecastsQuery } from "./forecast.validation.js";

const listForecasts = async (query: ListForecastsQuery) => {
	const now = new Date();
	const currentMonthStart = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth(),
		1,
	);
	const threeMonthsStart = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth() - 3,
		1,
	);
	const windowStart = new Date(threeMonthsStart);
	const windowEnd = new Date(currentMonthStart);

	if (query.warehouseId) {
		const warehouse = await prisma.warehouse.findUnique({
			where: { id: query.warehouseId },
			select: { id: true },
		});
		if (!warehouse) {
			throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
		}
	}

	const pairs = new Map<string, { productId: string; warehouseId: string }>();
	const addPair = (productId: string, warehouseId: string) => {
		pairs.set(`${warehouseId}:${productId}`, { productId, warehouseId });
	};

	if (query.warehouseId) {
		const products = await prisma.product.findMany({
			where: {
				isActive: true,
				...(query.productId ? { id: query.productId } : {}),
			},
			select: { id: true },
		});
		for (const product of products) {
			addPair(product.id, query.warehouseId);
		}
	} else {
		const [reorderLevels, inventories, recentSales, incomingItems] =
			await Promise.all([
				prisma.reorderLevel.findMany({
					where: query.productId ? { productId: query.productId } : {},
					select: { productId: true, warehouseId: true },
				}),
				prisma.inventory.findMany({
					where: query.productId ? { productId: query.productId } : {},
					select: { productId: true, warehouseId: true },
					distinct: ["productId", "warehouseId"],
				}),
				prisma.salesOrderItem.findMany({
					where: {
						...(query.productId ? { productId: query.productId } : {}),
						salesOrder: {
							status: {
								in: [SalesOrderStatus.DISPATCHED, SalesOrderStatus.DELIVERED],
							},
							createdAt: { gte: windowStart, lt: windowEnd },
						},
					},
					select: {
						productId: true,
						salesOrder: { select: { warehouseId: true } },
					},
				}),
				prisma.purchaseOrderItem.findMany({
					where: {
						...(query.productId ? { productId: query.productId } : {}),
						purchaseOrder: {
							status: {
								in: [
									PurchaseOrderStatus.APPROVED,
									PurchaseOrderStatus.SENT,
									PurchaseOrderStatus.PARTIALLY_RECEIVED,
								],
							},
						},
					},
					select: {
						productId: true,
						purchaseOrder: { select: { warehouseId: true } },
					},
				}),
			]);

		for (const row of reorderLevels) addPair(row.productId, row.warehouseId);
		for (const row of inventories) addPair(row.productId, row.warehouseId);
		for (const row of recentSales) {
			addPair(row.productId, row.salesOrder.warehouseId);
		}
		for (const row of incomingItems) {
			addPair(row.productId, row.purchaseOrder.warehouseId);
		}
	}

	if (pairs.size === 0) {
		const { page, limit } = getPagination(query);
		return { data: [], meta: buildMeta(page, limit, 0) };
	}

	const productIds = Array.from(
		new Set(Array.from(pairs.values()).map((p) => p.productId)),
	);
	const warehouseIds = Array.from(
		new Set(Array.from(pairs.values()).map((p) => p.warehouseId)),
	);

	const [
		products,
		warehouses,
		inventories,
		salesItems,
		incomingItems,
		reorderLevels,
	] = await Promise.all([
		prisma.product.findMany({
			where: { id: { in: productIds } },
			select: {
				id: true,
				sku: true,
				name: true,
				createdAt: true,
				isActive: true,
			},
		}),
		prisma.warehouse.findMany({
			where: { id: { in: warehouseIds } },
			select: { id: true, name: true, code: true },
		}),
		prisma.inventory.findMany({
			where: {
				productId: { in: productIds },
				warehouseId: { in: warehouseIds },
			},
			include: { batch: { select: { expiryDate: true } } },
		}),
		prisma.salesOrderItem.findMany({
			where: {
				productId: { in: productIds },
				salesOrder: {
					warehouseId: { in: warehouseIds },
					status: {
						in: [SalesOrderStatus.DISPATCHED, SalesOrderStatus.DELIVERED],
					},
					createdAt: { gte: windowStart, lt: windowEnd },
				},
			},
			select: {
				productId: true,
				quantity: true,
				salesOrder: { select: { warehouseId: true } },
			},
		}),
		prisma.purchaseOrderItem.findMany({
			where: {
				productId: { in: productIds },
				purchaseOrder: {
					warehouseId: { in: warehouseIds },
					status: {
						in: [
							PurchaseOrderStatus.APPROVED,
							PurchaseOrderStatus.SENT,
							PurchaseOrderStatus.PARTIALLY_RECEIVED,
						],
					},
				},
			},
			select: {
				productId: true,
				quantity: true,
				acceptedQuantity: true,
				purchaseOrder: { select: { warehouseId: true } },
			},
		}),
		prisma.reorderLevel.findMany({
			where: {
				productId: { in: productIds },
				warehouseId: { in: warehouseIds },
			},
			select: {
				productId: true,
				warehouseId: true,
				reorderLevel: true,
				safetyStock: true,
			},
		}),
	]);

	const productMap = new Map(products.map((product) => [product.id, product]));
	const warehouseMap = new Map(
		warehouses.map((warehouse) => [warehouse.id, warehouse]),
	);

	const availableMap = new Map<string, number>();
	for (const row of inventories) {
		const key = `${row.warehouseId}:${row.productId}`;
		const available = availableQuantity(row, row.batch?.expiryDate ?? null);
		availableMap.set(key, (availableMap.get(key) ?? 0) + available);
	}

	const salesMap = new Map<string, number>();
	for (const item of salesItems) {
		const key = `${item.salesOrder.warehouseId}:${item.productId}`;
		salesMap.set(key, (salesMap.get(key) ?? 0) + item.quantity);
	}

	const incomingMap = new Map<string, number>();
	for (const item of incomingItems) {
		const key = `${item.purchaseOrder.warehouseId}:${item.productId}`;
		const remaining = Math.max(0, item.quantity - item.acceptedQuantity);
		incomingMap.set(key, (incomingMap.get(key) ?? 0) + remaining);
	}

	const reorderMap = new Map(
		reorderLevels.map((level) => [
			`${level.warehouseId}:${level.productId}`,
			{ safetyStock: level.safetyStock, reorderLevel: level.reorderLevel },
		]),
	);

	let rows = Array.from(pairs.entries())
		.map(([key, pair]) => {
			const product = productMap.get(pair.productId);
			const warehouse = warehouseMap.get(pair.warehouseId);
			if (!product || !warehouse) return null;
			if (!product.isActive) return null;

			const totalSold = salesMap.get(key) ?? 0;
			const forecast = Number((totalSold / 3).toFixed(2));
			const available = availableMap.get(key) ?? 0;
			const incoming = incomingMap.get(key) ?? 0;
			const level = reorderMap.get(key);
			const safetyStock = level?.safetyStock ?? 0;
			const reorderLevel = level?.reorderLevel ?? 0;
			const notEnoughData = product.createdAt.getTime() > threeMonthsStart;
			const suggestedOrder = notEnoughData
				? null
				: Math.max(0, Math.ceil(forecast + safetyStock - available - incoming));

			return {
				productId: product.id,
				productSku: product.sku,
				productName: product.name,
				warehouseId: warehouse.id,
				warehouseName: warehouse.name,
				warehouseCode: warehouse.code,
				forecast,
				safetyStock,
				reorderLevel,
				available,
				incoming,
				suggestedOrder,
				notEnoughData,
				message: notEnoughData
					? "Not enough data: product has less than 3 complete months of history"
					: null,
				windowStart: windowStart.toISOString().slice(0, 10),
				windowEnd: new Date(currentMonthStart - 1).toISOString().slice(0, 10),
			};
		})
		.filter((row): row is NonNullable<typeof row> => row !== null);

	if (query.searchTerm) {
		const term = query.searchTerm.toLowerCase();
		rows = rows.filter(
			(row) =>
				row.productName.toLowerCase().includes(term) ||
				row.productSku.toLowerCase().includes(term) ||
				row.warehouseName.toLowerCase().includes(term),
		);
	}

	const sortBy = query.sortBy ?? "suggestedOrder";
	const direction = query.sortOrder ?? "desc";
	rows.sort((left, right) => {
		if (sortBy === "productName") {
			return direction === "asc"
				? left.productName.localeCompare(right.productName)
				: right.productName.localeCompare(left.productName);
		}
		const leftValue = left[sortBy];
		const rightValue = right[sortBy];
		if (leftValue === null && rightValue === null) return 0;
		if (leftValue === null) return 1;
		if (rightValue === null) return -1;
		return direction === "asc"
			? Number(leftValue) - Number(rightValue)
			: Number(rightValue) - Number(leftValue);
	});

	const { page, limit, skip } = getPagination(query);
	const paged = rows.slice(skip, skip + limit);

	return { data: paged, meta: buildMeta(page, limit, rows.length) };
};

export const forecastService = { listForecasts };
