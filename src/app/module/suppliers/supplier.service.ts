import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole, UserStatus } from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { createInvitation } from "../../lib/invitation.js";
import { prisma } from "../../lib/prisma.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateSupplierInput,
	ListSuppliersQuery,
	SetSupplierProductsInput,
	SupplierProductInput,
	UpdateSupplierInput,
} from "./supplier.validation.js";

const supplierInclude = {
	user: {
		select: {
			id: true,
			name: true,
			email: true,
			phone: true,
			profileImage: true,
			role: true,
			status: true,
		},
	},
	products: {
		include: {
			product: {
				select: {
					id: true,
					name: true,
					sku: true,
					categoryId: true,
					unitId: true,
					isActive: true,
				},
			},
		},
	},
	_count: { select: { purchaseOrders: true, products: true } },
} satisfies Prisma.SupplierInclude;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const devInvitationFields = (invitation: { token: string; link: string }) =>
	config.env !== "production"
		? { inviteToken: invitation.token, inviteLink: invitation.link }
		: {};

const listSuppliers = async (query: ListSuppliersQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.SupplierWhereInput = {};

	if (query.isActive !== undefined) where.isActive = query.isActive;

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
			{ phone: { contains: query.searchTerm, mode: "insensitive" } },
			{
				user: {
					name: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
			{
				user: {
					email: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.SupplierOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.supplier.count({ where }),
		prisma.supplier.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: supplierInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const getSupplierById = async (id: string) => {
	const supplier = await prisma.supplier.findUnique({
		where: { id },
		include: supplierInclude,
	});

	if (!supplier) {
		throw new AppError(httpStatus.NOT_FOUND, "Supplier not found");
	}

	const recentPurchaseOrders = await prisma.purchaseOrder.findMany({
		where: { supplierId: id },
		orderBy: { createdAt: "desc" },
		take: 10,
		select: {
			id: true,
			poNumber: true,
			status: true,
			totalAmount: true,
			expectedDate: true,
			confirmedDeliveryDate: true,
			supplierRating: true,
			createdAt: true,
		},
	});

	return { ...supplier, recentPurchaseOrders };
};

const createSupplier = async (payload: CreateSupplierInput) => {
	const email = normalizeEmail(payload.email);
	const existingEmail = await prisma.user.findUnique({ where: { email } });

	if (existingEmail) {
		throw new AppError(
			httpStatus.CONFLICT,
			`A user with email "${email}" already exists`,
		);
	}

	const displayName =
		payload.name ?? payload.contactPerson ?? payload.companyName;

	const created = await prisma.user.create({
		data: {
			name: displayName,
			email,
			role: UserRole.SUPPLIER,
			status: UserStatus.INVITED,
			phone: payload.phone ?? null,
			supplier: {
				create: {
					companyName: payload.companyName,
					contactPerson: payload.contactPerson ?? displayName,
					phone: payload.phone ?? null,
					address: payload.address ?? null,
					paymentTerms: payload.paymentTerms ?? null,
				},
			},
		},
		select: { id: true, name: true, email: true },
	});

	const invitation = await createInvitation({
		id: created.id,
		name: created.name,
		email: created.email,
	});

	const supplier = await prisma.supplier.findUnique({
		where: { userId: created.id },
		include: supplierInclude,
	});

	return {
		supplier,
		...devInvitationFields(invitation),
	};
};

const updateSupplier = async (id: string, payload: UpdateSupplierInput) => {
	const existing = await prisma.supplier.findUnique({
		where: { id },
		include: { user: true },
	});

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Supplier not found");
	}

	const email = payload.email ? normalizeEmail(payload.email) : undefined;
	if (email && email !== existing.user.email) {
		const duplicate = await prisma.user.findUnique({ where: { email } });
		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`A user with email "${email}" already exists`,
			);
		}
	}

	await prisma.$transaction(async (tx) => {
		const userData: Prisma.UserUpdateInput = {};
		if (payload.name !== undefined) userData.name = payload.name;
		if (email !== undefined) userData.email = email;
		if (payload.phone !== undefined) userData.phone = payload.phone;

		if (Object.keys(userData).length > 0) {
			await tx.user.update({
				where: { id: existing.userId },
				data: userData,
			});
		}

		await tx.supplier.update({
			where: { id },
			data: {
				companyName: payload.companyName,
				contactPerson: payload.contactPerson,
				phone: payload.phone,
				address: payload.address,
				paymentTerms: payload.paymentTerms,
				isActive: payload.isActive,
			},
		});
	});

	return getSupplierById(id);
};

const normalizeProducts = (
	payload: SetSupplierProductsInput,
): SupplierProductInput[] => {
	if (Array.isArray(payload)) return payload;
	return payload.products;
};

const setSupplierProducts = async (
	supplierId: string,
	payload: SetSupplierProductsInput,
) => {
	const supplier = await prisma.supplier.findUnique({
		where: { id: supplierId },
		select: { id: true },
	});
	if (!supplier) {
		throw new AppError(httpStatus.NOT_FOUND, "Supplier not found");
	}

	const items = normalizeProducts(payload);
	const productIds = Array.from(new Set(items.map((item) => item.productId)));

	if (productIds.length > 0) {
		const count = await prisma.product.count({
			where: { id: { in: productIds } },
		});
		if (count !== productIds.length) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"One or more selected products do not exist",
			);
		}
	}

	await prisma.$transaction(async (tx) => {
		await tx.supplierProduct.deleteMany({
			where: {
				supplierId,
				...(productIds.length > 0 ? { productId: { notIn: productIds } } : {}),
			},
		});

		for (const item of items) {
			await tx.supplierProduct.upsert({
				where: {
					supplierId_productId: {
						supplierId,
						productId: item.productId,
					},
				},
				update: {
					unitPrice: item.unitPrice,
					leadTimeDays: item.leadTimeDays,
					isActive: item.isActive ?? true,
				},
				create: {
					supplierId,
					productId: item.productId,
					unitPrice: item.unitPrice,
					leadTimeDays: item.leadTimeDays,
					isActive: item.isActive ?? true,
				},
			});
		}
	});

	return prisma.supplierProduct.findMany({
		where: { supplierId },
		include: {
			product: { select: { id: true, name: true, sku: true } },
		},
	});
};

export const supplierService = {
	listSuppliers,
	getSupplierById,
	createSupplier,
	updateSupplier,
	setSupplierProducts,
};
