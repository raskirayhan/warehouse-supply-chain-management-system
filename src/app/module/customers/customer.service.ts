import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client.js";
import { UserRole, UserStatus } from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { createInvitation } from "../../lib/invitation.js";
import { prisma } from "../../lib/prisma.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateCustomerInput,
	ListCustomersQuery,
	UpdateCustomerInput,
} from "./customer.validation.js";

const customerInclude = {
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
	_count: { select: { salesOrders: true, invoices: true } },
} satisfies Prisma.CustomerInclude;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const devInvitationFields = (invitation: { token: string; link: string }) =>
	config.env !== "production"
		? { inviteToken: invitation.token, inviteLink: invitation.link }
		: {};

const toJsonAddresses = (addresses: string[] | null | undefined) =>
	addresses === undefined || addresses === null
		? undefined
		: (addresses as Prisma.InputJsonValue);

const listCustomers = async (query: ListCustomersQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.CustomerWhereInput = {};

	if (query.isActive !== undefined) where.isActive = query.isActive;

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{
				contactPerson: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
			{ phone: { contains: query.searchTerm, mode: "insensitive" } },
			{
				user: {
					email: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.CustomerOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.customer.count({ where }),
		prisma.customer.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: customerInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const getCustomerById = async (id: string) => {
	const customer = await prisma.customer.findUnique({
		where: { id },
		include: customerInclude,
	});
	if (!customer) {
		throw new AppError(httpStatus.NOT_FOUND, "Customer not found");
	}

	const recentSalesOrders = await prisma.salesOrder.findMany({
		where: { customerId: id },
		orderBy: { createdAt: "desc" },
		take: 10,
		select: {
			id: true,
			orderNumber: true,
			status: true,
			totalAmount: true,
			createdAt: true,
		},
	});

	return { ...customer, recentSalesOrders };
};

const createCustomer = async (payload: CreateCustomerInput) => {
	const email = normalizeEmail(payload.email);
	const existingEmail = await prisma.user.findUnique({ where: { email } });
	if (existingEmail) {
		throw new AppError(
			httpStatus.CONFLICT,
			`A user with email "${email}" already exists`,
		);
	}

	const displayName = payload.contactPerson ?? payload.name;

	const created = await prisma.user.create({
		data: {
			name: displayName,
			email,
			role: UserRole.CUSTOMER,
			status: UserStatus.INVITED,
			phone: payload.phone ?? null,
			customer: {
				create: {
					name: payload.name,
					contactPerson: payload.contactPerson ?? null,
					phone: payload.phone ?? null,
					billingAddress: payload.billingAddress ?? null,
					deliveryAddresses: payload.deliveryAddresses ?? undefined,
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

	const customer = await prisma.customer.findUnique({
		where: { userId: created.id },
		include: customerInclude,
	});

	return {
		customer,
		...devInvitationFields(invitation),
	};
};

const updateCustomer = async (id: string, payload: UpdateCustomerInput) => {
	const existing = await prisma.customer.findUnique({
		where: { id },
		include: { user: true },
	});

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Customer not found");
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
		if (email !== undefined) userData.email = email;
		if (payload.phone !== undefined) userData.phone = payload.phone;
		if (payload.contactPerson !== undefined) {
			userData.name = payload.contactPerson ?? payload.name ?? existing.name;
		} else if (payload.name !== undefined) {
			userData.name = payload.name;
		}

		if (Object.keys(userData).length > 0) {
			await tx.user.update({
				where: { id: existing.userId },
				data: userData,
			});
		}

		const addresses = toJsonAddresses(payload.deliveryAddresses);

		await tx.customer.update({
			where: { id },
			data: {
				name: payload.name,
				contactPerson: payload.contactPerson,
				phone: payload.phone,
				billingAddress: payload.billingAddress,
				...(addresses !== undefined
					? { deliveryAddresses: addresses }
					: payload.deliveryAddresses === null
						? { deliveryAddresses: Prisma.DbNull }
						: {}),
				isActive: payload.isActive,
			},
		});
	});

	return getCustomerById(id);
};

export const customerService = {
	listCustomers,
	getCustomerById,
	createCustomer,
	updateCustomer,
};
