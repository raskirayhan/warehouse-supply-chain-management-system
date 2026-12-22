import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	MovementType,
	PurchaseOrderStatus,
	SalesOrderStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { generateExcelBuffer } from "../../lib/excel.js";
import {
	drawPdfTable,
	generatePdfBuffer,
	type PdfColumn,
} from "../../lib/pdf.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import {
	availableQuantity,
	isBatchExpired,
	startOfTodayUtc,
} from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	DeadStockReportQuery,
	ExpiryReportQuery,
	ExportReportQuery,
	MovementsReportQuery,
	PurchasesReportQuery,
	ReportType,
	SalesReportQuery,
	StockReportQuery,
	SuppliersReportQuery,
} from "./report.validation.js";

type Row = Record<string, unknown>;
type ExportColumn = {
	header: string;
	key: string;
	weight: number;
	excelWidth?: number;
	align?: "left" | "right" | "center";
};

type ReportQuery = {
	page?: number;
	limit?: number;
};

const dateOnly = (date: Date | null | undefined) =>
	date ? date.toISOString().slice(0, 10) : "";

const isoOrEmpty = (date: Date | null | undefined) =>
	date ? date.toISOString() : "";

const paginateRows = (rows: Row[], query: ReportQuery, allRows: boolean) => {
	if (allRows) {
		return {
			data: rows,
			meta: buildMeta(1, Math.max(1, rows.length), rows.length),
		};
	}
	const { page, limit, skip } = getPagination(query);
	return {
		data: rows.slice(skip, skip + limit),
		meta: buildMeta(page, limit, rows.length),
	};
};

const assertReportAccess = (type: ReportType, user: RequestUser) => {
	const warehouseReports: ReportType[] = [
		"stock",
		"movements",
		"dead-stock",
		"expiry",
	];
	const purchaseReports: ReportType[] = ["purchases", "suppliers"];

	if (warehouseReports.includes(type)) {
		if (
			user.role !== UserRole.ADMIN &&
			user.role !== UserRole.WAREHOUSE_MANAGER
		) {
			throw new AppError(httpStatus.FORBIDDEN, "Forbidden");
		}
		return;
	}
	if (purchaseReports.includes(type)) {
		if (
			user.role !== UserRole.ADMIN &&
			user.role !== UserRole.PURCHASE_MANAGER
		) {
			throw new AppError(httpStatus.FORBIDDEN, "Forbidden");
		}
		return;
	}
	if (user.role !== UserRole.ADMIN) {
		throw new AppError(httpStatus.FORBIDDEN, "Forbidden");
	}
};

const resolveWarehouseFilter = async (
	user: RequestUser,
	warehouseId: string | undefined,
): Promise<{ filter?: string | { in: string[] }; impossible: boolean }> => {
	const scopeIds = await getWarehouseScopeIds(user);
	if (warehouseId) {
		await assertWarehouseAccess(user, warehouseId);
		return { filter: warehouseId, impossible: false };
	}
	if (scopeIds !== null) {
		if (scopeIds.length === 0) return { impossible: true };
		return { filter: { in: scopeIds }, impossible: false };
	}
	return { impossible: false };
};

const emptyReport = (allRows: boolean, query: ReportQuery) => ({
	data: [] as Row[],
	meta: allRows
		? buildMeta(1, 1, 0)
		: buildMeta(query.page ?? 1, query.limit ?? 10, 0),
});

const stockReport = async (
	query: StockReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("stock", user);
	const warehouseFilter = await resolveWarehouseFilter(user, query.warehouseId);
	if (warehouseFilter.impossible) return emptyReport(allRows, query);

	const where: Prisma.InventoryWhereInput = {};
	if (warehouseFilter.filter) where.warehouseId = warehouseFilter.filter;
	if (query.productId) where.productId = query.productId;
	if (query.categoryId) where.product = { categoryId: query.categoryId };
	if (query.includeExpired === false) {
		where.OR = [
			{ batchId: null },
			{ batch: { expiryDate: null } },
			{ batch: { expiryDate: { gte: startOfTodayUtc() } } },
		];
	}
	if (query.searchTerm) {
		where.AND = [
			{
				OR: [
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
						product: {
							barcode: { contains: query.searchTerm, mode: "insensitive" },
						},
					},
					{
						warehouse: {
							name: { contains: query.searchTerm, mode: "insensitive" },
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
				],
			},
		];
	}

	const rows = await prisma.inventory.findMany({
		where,
		include: {
			product: {
				include: { category: { select: { name: true } } },
			},
			warehouse: { select: { id: true, name: true } },
			location: { select: { code: true } },
			batch: { select: { batchNumber: true, expiryDate: true } },
		},
		orderBy: [{ warehouse: { name: "asc" } }, { product: { name: "asc" } }],
	});

	const mapped: Row[] = rows.map((row) => ({
		warehouseId: row.warehouse.id,
		warehouse: row.warehouse.name,
		productId: row.productId,
		productSku: row.product.sku,
		productName: row.product.name,
		category: row.product.category?.name ?? "",
		locationCode: row.location.code,
		batchNumber: row.batch?.batchNumber ?? "",
		expiryDate: dateOnly(row.batch?.expiryDate),
		quantityOnHand: row.quantityOnHand,
		quantityReserved: row.quantityReserved,
		quantityDamaged: row.quantityDamaged,
		available: availableQuantity(row, row.batch?.expiryDate ?? null),
		isExpired: isBatchExpired(row.batch?.expiryDate ?? null),
	}));

	const sorted = query.sortOrder === "asc" ? mapped : [...mapped].reverse();
	void sorted;
	return paginateRows(mapped, query, allRows);
};

const movementsReport = async (
	query: MovementsReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("movements", user);
	const warehouseFilter = await resolveWarehouseFilter(user, query.warehouseId);
	if (warehouseFilter.impossible) return emptyReport(allRows, query);

	const where: Prisma.StockMovementWhereInput = {};
	if (warehouseFilter.filter) where.warehouseId = warehouseFilter.filter;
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
			{
				product: {
					sku: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const { page, limit, skip } = getPagination(query);
	const orderBy = { createdAt: query.sortOrder ?? "desc" } as const;

	const [total, rows] = await Promise.all([
		prisma.stockMovement.count({ where }),
		prisma.stockMovement.findMany({
			where,
			skip: allRows ? 0 : skip,
			take: allRows ? 5000 : limit,
			orderBy,
			include: {
				product: { select: { name: true, sku: true } },
				warehouse: { select: { name: true } },
				location: { select: { code: true } },
				batch: { select: { batchNumber: true } },
				createdBy: { select: { name: true } },
			},
		}),
	]);

	const mapped: Row[] = rows.map((row) => ({
		createdAt: isoOrEmpty(row.createdAt),
		type: row.type,
		warehouse: row.warehouse.name,
		productSku: row.product.sku,
		productName: row.product.name,
		quantity: row.quantity,
		batchNumber: row.batch?.batchNumber ?? "",
		locationCode: row.location.code,
		referenceType: row.referenceType ?? "",
		referenceNumber: row.referenceNumber ?? "",
		reason: row.reason ?? "",
		note: row.note ?? "",
		createdBy: row.createdBy.name,
	}));

	return allRows
		? {
				data: mapped,
				meta: buildMeta(1, Math.max(1, mapped.length), mapped.length),
			}
		: { data: mapped, meta: buildMeta(page, limit, total) };
};

const deadStockReport = async (
	query: DeadStockReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("dead-stock", user);
	const warehouseFilter = await resolveWarehouseFilter(user, query.warehouseId);
	if (warehouseFilter.impossible) return emptyReport(allRows, query);

	const days = query.days ?? 90;
	const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

	const salesWhere: Prisma.SalesOrderItemWhereInput = {
		salesOrder: {
			status: {
				in: [SalesOrderStatus.DISPATCHED, SalesOrderStatus.DELIVERED],
			},
			...(warehouseFilter.filter
				? { warehouseId: warehouseFilter.filter }
				: {}),
		},
	};
	const salesItems = await prisma.salesOrderItem.findMany({
		where: salesWhere,
		select: {
			productId: true,
			salesOrder: { select: { warehouseId: true, createdAt: true } },
		},
	});

	const lastSaleMap = new Map<string, Date>();
	const soldRecently = new Set<string>();
	for (const item of salesItems) {
		const key = `${item.salesOrder.warehouseId}:${item.productId}`;
		const createdAt = item.salesOrder.createdAt;
		const current = lastSaleMap.get(key);
		if (!current || createdAt > current) lastSaleMap.set(key, createdAt);
		if (createdAt >= cutoff) soldRecently.add(key);
	}

	const inventoryWhere: Prisma.InventoryWhereInput = {};
	if (warehouseFilter.filter)
		inventoryWhere.warehouseId = warehouseFilter.filter;

	const inventoryRows = await prisma.inventory.findMany({
		where: inventoryWhere,
		include: {
			product: { select: { id: true, sku: true, name: true } },
			warehouse: { select: { id: true, name: true } },
			batch: { select: { expiryDate: true } },
		},
	});

	const grouped = new Map<
		string,
		{
			warehouseId: string;
			warehouse: string;
			productId: string;
			productSku: string;
			productName: string;
			quantityAvailable: number;
		}
	>();

	for (const row of inventoryRows) {
		const available = availableQuantity(row, row.batch?.expiryDate ?? null);
		if (available <= 0) continue;
		const key = `${row.warehouseId}:${row.productId}`;
		if (soldRecently.has(key)) continue;
		const existing = grouped.get(key);
		if (existing) {
			existing.quantityAvailable += available;
		} else {
			grouped.set(key, {
				warehouseId: row.warehouseId,
				warehouse: row.warehouse.name,
				productId: row.productId,
				productSku: row.product.sku,
				productName: row.product.name,
				quantityAvailable: available,
			});
		}
	}

	let rows: Row[] = Array.from(grouped.entries()).map(([key, item]) => {
		const lastSaleAt = lastSaleMap.get(key) ?? null;
		return {
			warehouseId: item.warehouseId,
			warehouse: item.warehouse,
			productId: item.productId,
			productSku: item.productSku,
			productName: item.productName,
			quantityAvailable: item.quantityAvailable,
			lastSaleAt: dateOnly(lastSaleAt),
			daysSinceLastSale: lastSaleAt
				? Math.floor(
						(Date.now() - lastSaleAt.getTime()) / (24 * 60 * 60 * 1000),
					)
				: null,
		};
	});

	if (query.searchTerm) {
		const term = query.searchTerm.toLowerCase();
		rows = rows.filter(
			(row) =>
				String(row.warehouse).toLowerCase().includes(term) ||
				String(row.productSku).toLowerCase().includes(term) ||
				String(row.productName).toLowerCase().includes(term),
		);
	}

	rows.sort((left, right) => {
		const leftDays = Number(left.daysSinceLastSale ?? Number.MAX_SAFE_INTEGER);
		const rightDays = Number(
			right.daysSinceLastSale ?? Number.MAX_SAFE_INTEGER,
		);
		return query.sortOrder === "asc"
			? leftDays - rightDays
			: rightDays - leftDays;
	});

	return paginateRows(rows, query, allRows);
};

const expiryReport = async (
	query: ExpiryReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("expiry", user);
	const warehouseFilter = await resolveWarehouseFilter(user, query.warehouseId);
	if (warehouseFilter.impossible) return emptyReport(allRows, query);

	const days = query.days ?? 30;
	const now = new Date();
	const threshold = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

	const where: Prisma.InventoryWhereInput = {
		batch: { expiryDate: { not: null, lte: threshold } },
		OR: [{ quantityOnHand: { gt: 0 } }, { quantityDamaged: { gt: 0 } }],
	};
	if (warehouseFilter.filter) where.warehouseId = warehouseFilter.filter;
	if (query.productId) where.productId = query.productId;
	if (query.searchTerm) {
		where.AND = [
			{
				OR: [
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
						batch: {
							batchNumber: {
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
				],
			},
		];
	}

	const inventoryRows = await prisma.inventory.findMany({
		where,
		include: {
			product: { select: { id: true, sku: true, name: true } },
			warehouse: { select: { id: true, name: true } },
			location: { select: { code: true } },
			batch: { select: { batchNumber: true, expiryDate: true } },
		},
	});

	const today = startOfTodayUtc(now);
	const rows: Row[] = inventoryRows.map((row) => {
		const expiryDate = row.batch?.expiryDate ?? null;
		const daysToExpiry = expiryDate
			? Math.ceil(
					(startOfTodayUtc(expiryDate).getTime() - today.getTime()) /
						(24 * 60 * 60 * 1000),
				)
			: null;
		const expired = isBatchExpired(expiryDate, now);
		return {
			warehouseId: row.warehouse.id,
			warehouse: row.warehouse.name,
			productId: row.product.id,
			productSku: row.product.sku,
			productName: row.product.name,
			locationCode: row.location.code,
			batchNumber: row.batch?.batchNumber ?? "",
			expiryDate: dateOnly(expiryDate),
			quantityOnHand: row.quantityOnHand,
			quantityReserved: row.quantityReserved,
			quantityDamaged: row.quantityDamaged,
			available: availableQuantity(row, expiryDate),
			daysToExpiry,
			status: expired ? "EXPIRED" : "EXPIRING_SOON",
		};
	});

	rows.sort((left, right) => {
		const leftDays = Number(left.daysToExpiry ?? 0);
		const rightDays = Number(right.daysToExpiry ?? 0);
		return query.sortOrder === "desc"
			? rightDays - leftDays
			: leftDays - rightDays;
	});

	return paginateRows(rows, query, allRows);
};

const purchasesReport = async (
	query: PurchasesReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("purchases", user);
	const { page, limit, skip } = getPagination(query);

	const where: Prisma.PurchaseOrderWhereInput = {};
	if (query.warehouseId) where.warehouseId = query.warehouseId;
	if (query.supplierId) where.supplierId = query.supplierId;
	if (query.status) where.status = query.status;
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

	const [total, rows] = await Promise.all([
		prisma.purchaseOrder.count({ where }),
		prisma.purchaseOrder.findMany({
			where,
			skip: allRows ? 0 : skip,
			take: allRows ? 5000 : limit,
			orderBy: { createdAt: query.sortOrder ?? "desc" },
			include: {
				supplier: { select: { companyName: true } },
				warehouse: { select: { name: true } },
				approvedBy: { select: { name: true } },
				_count: { select: { items: true } },
			},
		}),
	]);

	const mapped: Row[] = rows.map((row) => ({
		poNumber: row.poNumber,
		supplier: row.supplier.companyName,
		warehouse: row.warehouse.name,
		status: row.status,
		totalAmount: Number(row.totalAmount),
		itemCount: row._count.items,
		expectedDate: dateOnly(row.expectedDate),
		confirmedDeliveryDate: dateOnly(row.confirmedDeliveryDate),
		createdAt: dateOnly(row.createdAt),
		approvedBy: row.approvedBy?.name ?? "",
		supplierRating: row.supplierRating ?? "",
	}));

	return allRows
		? {
				data: mapped,
				meta: buildMeta(1, Math.max(1, mapped.length), mapped.length),
			}
		: { data: mapped, meta: buildMeta(page, limit, total) };
};

const suppliersReport = async (
	query: SuppliersReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("suppliers", user);

	const poFilter: Prisma.PurchaseOrderWhereInput = {};
	if (query.from || query.to) {
		poFilter.createdAt = {
			...(query.from ? { gte: query.from } : {}),
			...(query.to ? { lte: query.to } : {}),
		};
	}

	const where: Prisma.SupplierWhereInput = {};
	if (query.supplierId) where.id = query.supplierId;
	if (query.searchTerm) {
		where.OR = [
			{
				companyName: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
			{
				contactPerson: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
			{
				user: {
					email: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
			},
		];
	}

	const suppliers = await prisma.supplier.findMany({
		where,
		include: {
			user: { select: { email: true } },
			purchaseOrders: {
				where: poFilter,
				select: {
					status: true,
					totalAmount: true,
					supplierRating: true,
					createdAt: true,
					confirmedDeliveryDate: true,
					grns: {
						orderBy: { createdAt: "asc" },
						take: 1,
						select: { createdAt: true },
					},
				},
			},
		},
	});

	let rows: Row[] = suppliers.map((supplier) => {
		const orders = supplier.purchaseOrders;
		let totalPurchaseValue = 0;
		let receivedOrders = 0;
		let cancelledOrders = 0;
		let ratedOrders = 0;
		let onTimeDeliveries = 0;
		let lateDeliveries = 0;
		let lastOrderAt: Date | null = null;

		for (const order of orders) {
			if (
				order.status === PurchaseOrderStatus.RECEIVED ||
				order.status === PurchaseOrderStatus.CLOSED
			) {
				receivedOrders += 1;
			}
			if (order.status === PurchaseOrderStatus.CANCELLED) {
				cancelledOrders += 1;
			}
			if (order.status !== PurchaseOrderStatus.CANCELLED) {
				totalPurchaseValue += Number(order.totalAmount);
			}
			if (order.supplierRating !== null) ratedOrders += 1;
			if (!lastOrderAt || order.createdAt > lastOrderAt) {
				lastOrderAt = order.createdAt;
			}
			if (order.confirmedDeliveryDate && order.grns.length > 0) {
				const firstGrnAt = order.grns[0]?.createdAt;
				if (firstGrnAt) {
					const deadline = new Date(
						Date.UTC(
							order.confirmedDeliveryDate.getUTCFullYear(),
							order.confirmedDeliveryDate.getUTCMonth(),
							order.confirmedDeliveryDate.getUTCDate() + 1,
						),
					);
					if (firstGrnAt.getTime() <= deadline.getTime()) {
						onTimeDeliveries += 1;
					} else {
						lateDeliveries += 1;
					}
				}
			}
		}

		return {
			supplierId: supplier.id,
			companyName: supplier.companyName,
			contactPerson: supplier.contactPerson ?? "",
			email: supplier.user.email,
			phone: supplier.phone ?? "",
			isActive: supplier.isActive,
			totalOrders: orders.length,
			receivedOrders,
			cancelledOrders,
			totalPurchaseValue: Number(totalPurchaseValue.toFixed(2)),
			ratedOrders,
			averageRating: Number(Number(supplier.averageRating).toFixed(2)),
			onTimeDeliveries,
			lateDeliveries,
			lastOrderAt: dateOnly(lastOrderAt),
		};
	});

	if (query.sortOrder === "asc") {
		rows = [...rows].sort((a, b) =>
			String(a.companyName).localeCompare(String(b.companyName)),
		);
	} else {
		rows = [...rows].sort((a, b) =>
			String(b.companyName).localeCompare(String(a.companyName)),
		);
	}

	return paginateRows(rows, query, allRows);
};

const salesReport = async (
	query: SalesReportQuery,
	user: RequestUser,
	allRows = false,
) => {
	assertReportAccess("sales", user);
	const { page, limit, skip } = getPagination(query);

	const where: Prisma.SalesOrderWhereInput = {};
	if (query.warehouseId) where.warehouseId = query.warehouseId;
	if (query.customerId) where.customerId = query.customerId;
	if (query.status) where.status = query.status;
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

	const [total, rows] = await Promise.all([
		prisma.salesOrder.count({ where }),
		prisma.salesOrder.findMany({
			where,
			skip: allRows ? 0 : skip,
			take: allRows ? 5000 : limit,
			orderBy: { createdAt: query.sortOrder ?? "desc" },
			include: {
				customer: { select: { name: true } },
				warehouse: { select: { name: true } },
				_count: { select: { items: true } },
			},
		}),
	]);

	const mapped: Row[] = rows.map((row) => ({
		orderNumber: row.orderNumber,
		customer: row.customer.name,
		warehouse: row.warehouse.name,
		status: row.status,
		totalAmount: Number(row.totalAmount),
		itemCount: row._count.items,
		createdAt: dateOnly(row.createdAt),
		dispatchedAt: dateOnly(row.dispatchedAt),
		deliveredAt: dateOnly(row.deliveredAt),
	}));

	return allRows
		? {
				data: mapped,
				meta: buildMeta(1, Math.max(1, mapped.length), mapped.length),
			}
		: { data: mapped, meta: buildMeta(page, limit, total) };
};

const exportColumns: Record<ReportType, ExportColumn[]> = {
	stock: [
		{ header: "Warehouse", key: "warehouse", weight: 2, excelWidth: 18 },
		{ header: "SKU", key: "productSku", weight: 2, excelWidth: 16 },
		{ header: "Product", key: "productName", weight: 3, excelWidth: 26 },
		{ header: "Location", key: "locationCode", weight: 1.5, excelWidth: 14 },
		{ header: "Batch", key: "batchNumber", weight: 1.5, excelWidth: 14 },
		{ header: "Expiry", key: "expiryDate", weight: 1.5, excelWidth: 13 },
		{
			header: "On Hand",
			key: "quantityOnHand",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{
			header: "Reserved",
			key: "quantityReserved",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{
			header: "Damaged",
			key: "quantityDamaged",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{
			header: "Available",
			key: "available",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
	],
	movements: [
		{ header: "Date", key: "createdAt", weight: 2.5, excelWidth: 22 },
		{ header: "Type", key: "type", weight: 1.7, excelWidth: 16 },
		{ header: "Warehouse", key: "warehouse", weight: 2, excelWidth: 18 },
		{ header: "SKU", key: "productSku", weight: 1.6, excelWidth: 14 },
		{ header: "Product", key: "productName", weight: 2.5, excelWidth: 24 },
		{
			header: "Qty",
			key: "quantity",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
		{ header: "Reference", key: "referenceNumber", weight: 2, excelWidth: 18 },
		{ header: "Reason", key: "reason", weight: 2, excelWidth: 20 },
	],
	"dead-stock": [
		{ header: "Warehouse", key: "warehouse", weight: 2.5, excelWidth: 20 },
		{ header: "SKU", key: "productSku", weight: 2, excelWidth: 16 },
		{ header: "Product", key: "productName", weight: 4, excelWidth: 30 },
		{
			header: "Available",
			key: "quantityAvailable",
			weight: 1.5,
			excelWidth: 12,
			align: "right",
		},
		{ header: "Last Sale", key: "lastSaleAt", weight: 2, excelWidth: 14 },
		{
			header: "Days Since Sale",
			key: "daysSinceLastSale",
			weight: 2,
			excelWidth: 16,
			align: "right",
		},
	],
	expiry: [
		{ header: "Warehouse", key: "warehouse", weight: 2.2, excelWidth: 18 },
		{ header: "SKU", key: "productSku", weight: 1.6, excelWidth: 14 },
		{ header: "Product", key: "productName", weight: 3, excelWidth: 26 },
		{ header: "Batch", key: "batchNumber", weight: 1.6, excelWidth: 14 },
		{ header: "Expiry", key: "expiryDate", weight: 1.6, excelWidth: 13 },
		{
			header: "On Hand",
			key: "quantityOnHand",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{
			header: "Available",
			key: "available",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{
			header: "Days Left",
			key: "daysToExpiry",
			weight: 1.2,
			excelWidth: 11,
			align: "right",
		},
		{ header: "Status", key: "status", weight: 1.6, excelWidth: 15 },
	],
	purchases: [
		{ header: "PO Number", key: "poNumber", weight: 2, excelWidth: 20 },
		{ header: "Supplier", key: "supplier", weight: 2.5, excelWidth: 24 },
		{ header: "Warehouse", key: "warehouse", weight: 2, excelWidth: 18 },
		{ header: "Status", key: "status", weight: 1.8, excelWidth: 18 },
		{
			header: "Total",
			key: "totalAmount",
			weight: 1.5,
			excelWidth: 13,
			align: "right",
		},
		{ header: "Expected", key: "expectedDate", weight: 1.5, excelWidth: 13 },
		{ header: "Created", key: "createdAt", weight: 1.5, excelWidth: 13 },
		{
			header: "Rating",
			key: "supplierRating",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
	],
	suppliers: [
		{ header: "Supplier", key: "companyName", weight: 3, excelWidth: 26 },
		{ header: "Contact", key: "contactPerson", weight: 2, excelWidth: 18 },
		{ header: "Email", key: "email", weight: 3, excelWidth: 26 },
		{
			header: "Orders",
			key: "totalOrders",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
		{
			header: "Received",
			key: "receivedOrders",
			weight: 1.2,
			excelWidth: 10,
			align: "right",
		},
		{
			header: "Cancelled",
			key: "cancelledOrders",
			weight: 1.2,
			excelWidth: 10,
			align: "right",
		},
		{
			header: "Value",
			key: "totalPurchaseValue",
			weight: 1.5,
			excelWidth: 14,
			align: "right",
		},
		{
			header: "Rating",
			key: "averageRating",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
		{
			header: "On Time",
			key: "onTimeDeliveries",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
		{
			header: "Late",
			key: "lateDeliveries",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
	],
	sales: [
		{ header: "Order", key: "orderNumber", weight: 2, excelWidth: 20 },
		{ header: "Customer", key: "customer", weight: 2.5, excelWidth: 24 },
		{ header: "Warehouse", key: "warehouse", weight: 2, excelWidth: 18 },
		{ header: "Status", key: "status", weight: 1.8, excelWidth: 16 },
		{
			header: "Total",
			key: "totalAmount",
			weight: 1.5,
			excelWidth: 13,
			align: "right",
		},
		{
			header: "Items",
			key: "itemCount",
			weight: 1,
			excelWidth: 9,
			align: "right",
		},
		{ header: "Created", key: "createdAt", weight: 1.5, excelWidth: 13 },
		{ header: "Delivered", key: "deliveredAt", weight: 1.5, excelWidth: 13 },
	],
};

const fetchReportRows = async (
	type: ReportType,
	query: ExportReportQuery,
	user: RequestUser,
): Promise<Row[]> => {
	switch (type) {
		case "stock": {
			const result = await stockReport(query, user, true);
			return result.data;
		}
		case "movements": {
			const result = await movementsReport(query, user, true);
			return result.data;
		}
		case "dead-stock": {
			const result = await deadStockReport(query, user, true);
			return result.data;
		}
		case "expiry": {
			const result = await expiryReport(query, user, true);
			return result.data;
		}
		case "purchases": {
			if (
				query.status &&
				!Object.values(PurchaseOrderStatus).includes(
					query.status as PurchaseOrderStatus,
				)
			) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Invalid status for purchases report",
				);
			}
			const result = await purchasesReport(
				query as unknown as PurchasesReportQuery,
				user,
				true,
			);
			return result.data;
		}
		case "suppliers": {
			const result = await suppliersReport(
				query as unknown as SuppliersReportQuery,
				user,
				true,
			);
			return result.data;
		}
		case "sales": {
			if (
				query.status &&
				!Object.values(SalesOrderStatus).includes(
					query.status as SalesOrderStatus,
				)
			) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Invalid status for sales report",
				);
			}
			const result = await salesReport(
				query as unknown as SalesReportQuery,
				user,
				true,
			);
			return result.data;
		}
	}
};

const exportReport = async (
	type: ReportType,
	query: ExportReportQuery,
	user: RequestUser,
) => {
	if (query.type && !Object.values(MovementType).includes(query.type)) {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid movement type filter");
	}

	const rows = await fetchReportRows(type, query, user);
	const columns = exportColumns[type];
	const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

	if (query.format === "pdf") {
		const totalWidth = 515;
		const weightSum = columns.reduce((sum, column) => sum + column.weight, 0);
		const pdfColumns: PdfColumn[] = columns.map((column) => ({
			header: column.header,
			key: column.key,
			width: Math.max(35, Math.floor((totalWidth * column.weight) / weightSum)),
			align: column.align,
		}));

		const buffer = await generatePdfBuffer((doc) => {
			doc
				.font("Helvetica-Bold")
				.fontSize(16)
				.text(`${type.replace("-", " ").toUpperCase()} REPORT`);
			doc
				.font("Helvetica")
				.fontSize(9)
				.text(`Generated: ${new Date().toISOString().slice(0, 10)}`);
			doc.moveDown();
			if (rows.length === 0) {
				doc.fontSize(10).text("No data found for the selected filters.");
				return;
			}
			drawPdfTable(doc, pdfColumns, rows, {
				fontSize: columns.length > 8 ? 7 : 8,
			});
		});

		return {
			fileName: `${type}-report-${stamp}.pdf`,
			contentType: "application/pdf",
			buffer,
		};
	}

	const buffer = await generateExcelBuffer(
		type.replace("-", " ").toUpperCase(),
		columns.map((column) => ({
			header: column.header,
			key: column.key,
			width: column.excelWidth ?? 16,
		})),
		rows,
	);

	return {
		fileName: `${type}-report-${stamp}.xlsx`,
		contentType:
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		buffer,
	};
};

export const reportService = {
	stockReport,
	movementsReport,
	deadStockReport,
	expiryReport,
	purchasesReport,
	suppliersReport,
	salesReport,
	exportReport,
};
