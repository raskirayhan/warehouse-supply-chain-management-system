import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";
import type {
	CreateProductInput,
	ListProductsQuery,
	ReorderItemInput,
	SetReorderLevelsInput,
	UpdateProductInput,
} from "./product.validation.js";

const productInclude = {
	category: { select: { id: true, name: true, isActive: true } },
	unit: { select: { id: true, name: true, abbreviation: true } },
	reorderLevels: {
		include: {
			warehouse: { select: { id: true, name: true, code: true } },
		},
	},
} satisfies Prisma.ProductInclude;

const sanitizeForRole = <T extends { costPrice?: unknown }>(
	product: T,
	role: UserRole,
) => {
	if (role !== UserRole.CUSTOMER) return product;
	const { costPrice: _costPrice, ...rest } = product;
	return rest as Omit<T, "costPrice">;
};

const ensureCategory = async (categoryId: string) => {
	const category = await prisma.category.findUnique({
		where: { id: categoryId },
		select: { id: true, isActive: true },
	});
	if (!category) {
		throw new AppError(httpStatus.BAD_REQUEST, "Category not found");
	}
};

const ensureUnit = async (unitId: string) => {
	const unit = await prisma.unit.findUnique({
		where: { id: unitId },
		select: { id: true, isActive: true },
	});
	if (!unit) {
		throw new AppError(httpStatus.BAD_REQUEST, "Unit not found");
	}
};

const listProducts = async (query: ListProductsQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.ProductWhereInput = {};

	if (user.role === UserRole.CUSTOMER) {
		where.isActive = true;
	} else if (query.isActive !== undefined) {
		where.isActive = query.isActive;
	}

	if (query.categoryId) where.categoryId = query.categoryId;

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{ sku: { contains: query.searchTerm, mode: "insensitive" } },
			{ barcode: { contains: query.searchTerm, mode: "insensitive" } },
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.ProductOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.product.count({ where }),
		prisma.product.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: productInclude,
		}),
	]);

	return {
		data: data.map((product) => sanitizeForRole(product, user.role)),
		meta: buildMeta(page, limit, total),
	};
};

const createProduct = async (
	payload: CreateProductInput,
	user: RequestUser,
) => {
	const existingSku = await prisma.product.findUnique({
		where: { sku: payload.sku },
	});
	if (existingSku) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Product with SKU "${payload.sku}" already exists`,
		);
	}

	if (payload.barcode) {
		const existingBarcode = await prisma.product.findUnique({
			where: { barcode: payload.barcode },
		});
		if (existingBarcode) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Product with barcode "${payload.barcode}" already exists`,
			);
		}
	}

	await ensureCategory(payload.categoryId);
	await ensureUnit(payload.unitId);

	const product = await prisma.product.create({
		data: {
			sku: payload.sku,
			barcode: payload.barcode ?? null,
			name: payload.name,
			description: payload.description ?? null,
			categoryId: payload.categoryId,
			unitId: payload.unitId,
			costPrice: payload.costPrice ?? null,
			salePrice: payload.salePrice,
			trackBatches: payload.trackBatches ?? false,
			imageUrl: payload.imageUrl ?? null,
			isActive: payload.isActive ?? true,
		},
		include: productInclude,
	});

	return sanitizeForRole(product, user.role);
};

const getProductById = async (id: string, user: RequestUser) => {
	const product = await prisma.product.findUnique({
		where: { id },
		include: productInclude,
	});

	if (!product || (user.role === UserRole.CUSTOMER && !product.isActive)) {
		throw new AppError(httpStatus.NOT_FOUND, "Product not found");
	}

	return sanitizeForRole(product, user.role);
};

const updateProduct = async (
	id: string,
	payload: UpdateProductInput,
	user: RequestUser,
) => {
	const existing = await prisma.product.findUnique({ where: { id } });
	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Product not found");
	}

	const [
		inventoryCount,
		movementCount,
		salesItemCount,
		purchaseItemCount,
		transferItemCount,
	] = await Promise.all([
		prisma.inventory.count({
			where: { productId: id, quantityOnHand: { gt: 0 } },
		}),
		prisma.stockMovement.count({ where: { productId: id } }),
		prisma.salesOrderItem.count({ where: { productId: id } }),
		prisma.purchaseOrderItem.count({ where: { productId: id } }),
		prisma.transferItem.count({ where: { productId: id } }),
	]);

	const stockExists =
		inventoryCount > 0 ||
		movementCount > 0 ||
		salesItemCount > 0 ||
		purchaseItemCount > 0 ||
		transferItemCount > 0;

	if (stockExists) {
		if (payload.sku !== undefined && payload.sku !== existing.sku) {
			throw new AppError(
				httpStatus.CONFLICT,
				"SKU cannot be changed once stock or documents exist for this product",
			);
		}
		if (
			payload.barcode !== undefined &&
			(payload.barcode ?? null) !== existing.barcode
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Barcode cannot be changed once stock or documents exist for this product",
			);
		}
		if (
			payload.trackBatches !== undefined &&
			payload.trackBatches !== existing.trackBatches
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Batch tracking cannot be changed once stock or documents exist for this product",
			);
		}
	}

	if (payload.sku && payload.sku !== existing.sku) {
		const duplicate = await prisma.product.findUnique({
			where: { sku: payload.sku },
		});
		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Product with SKU "${payload.sku}" already exists`,
			);
		}
	}

	if (payload.barcode && payload.barcode !== existing.barcode) {
		const duplicate = await prisma.product.findUnique({
			where: { barcode: payload.barcode },
		});
		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Product with barcode "${payload.barcode}" already exists`,
			);
		}
	}

	if (payload.categoryId) await ensureCategory(payload.categoryId);
	if (payload.unitId) await ensureUnit(payload.unitId);

	const data: Prisma.ProductUpdateInput = {};
	if (payload.sku !== undefined) data.sku = payload.sku;
	if (payload.barcode !== undefined) data.barcode = payload.barcode;
	if (payload.name !== undefined) data.name = payload.name;
	if (payload.description !== undefined) {
		data.description = payload.description;
	}
	if (payload.categoryId !== undefined) {
		data.category = { connect: { id: payload.categoryId } };
	}
	if (payload.unitId !== undefined) {
		data.unit = { connect: { id: payload.unitId } };
	}
	if (payload.costPrice !== undefined) data.costPrice = payload.costPrice;
	if (payload.salePrice !== undefined) data.salePrice = payload.salePrice;
	if (payload.trackBatches !== undefined) {
		data.trackBatches = payload.trackBatches;
	}
	if (payload.imageUrl !== undefined) data.imageUrl = payload.imageUrl;
	if (payload.isActive !== undefined) data.isActive = payload.isActive;

	const product = await prisma.product.update({
		where: { id },
		data,
		include: productInclude,
	});

	return sanitizeForRole(product, user.role);
};

const barcodeLookup = async (code: string, user: RequestUser) => {
	const product = await prisma.product.findUnique({
		where: { barcode: code },
		include: {
			...productInclude,
			inventories: {
				where: {
					...(await getWarehouseScopeIds(user).then((ids) =>
						ids === null ? {} : { warehouseId: { in: ids } },
					)),
				},
				include: {
					warehouse: { select: { id: true, name: true, code: true } },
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
	});

	if (!product) {
		throw new AppError(httpStatus.NOT_FOUND, "Product not found for barcode");
	}

	return sanitizeForRole(product, user.role);
};

const normalizeReorderItems = (
	payload: SetReorderLevelsInput,
): ReorderItemInput[] => {
	if (Array.isArray(payload)) return payload;
	if ("levels" in payload) return payload.levels;
	return [payload];
};

const setReorderLevels = async (
	productId: string,
	payload: SetReorderLevelsInput,
) => {
	const product = await prisma.product.findUnique({
		where: { id: productId },
		select: { id: true },
	});
	if (!product) {
		throw new AppError(httpStatus.NOT_FOUND, "Product not found");
	}

	const items = normalizeReorderItems(payload);
	const uniqueWarehouseIds = Array.from(
		new Set(items.map((item) => item.warehouseId)),
	);

	const warehouseCount = await prisma.warehouse.count({
		where: { id: { in: uniqueWarehouseIds } },
	});
	if (warehouseCount !== uniqueWarehouseIds.length) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"One or more selected warehouses do not exist",
		);
	}

	await prisma.$transaction(
		items.map((item) =>
			prisma.reorderLevel.upsert({
				where: {
					productId_warehouseId: {
						productId,
						warehouseId: item.warehouseId,
					},
				},
				update: {
					reorderLevel: item.reorderLevel,
					safetyStock: item.safetyStock ?? 0,
				},
				create: {
					productId,
					warehouseId: item.warehouseId,
					reorderLevel: item.reorderLevel,
					safetyStock: item.safetyStock ?? 0,
				},
			}),
		),
	);

	for (const item of items) {
		await refreshLowStockAlert(item.warehouseId, productId);
	}

	return prisma.reorderLevel.findMany({
		where: { productId },
		include: { warehouse: { select: { id: true, name: true, code: true } } },
	});
};

export const productService = {
	listProducts,
	createProduct,
	getProductById,
	updateProduct,
	barcodeLookup,
	setReorderLevels,
};
