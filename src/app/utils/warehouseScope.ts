import httpStatus from "http-status";
import { UserRole } from "../../generated/prisma/enums.js";
import { AppError } from "../errors/AppError.js";
import { prisma } from "../lib/prisma.js";
import type { RequestUser } from "../middleware/checkAuth.js";

export const warehouseScopedRoles: UserRole[] = [
	UserRole.WAREHOUSE_MANAGER,
	UserRole.WAREHOUSE_STAFF,
];

export const isWarehouseScoped = (role: UserRole) =>
	warehouseScopedRoles.includes(role);

export const getAssignedWarehouseIds = async (userId: string) => {
	const assignments = await prisma.userWarehouse.findMany({
		where: { userId },
		select: { warehouseId: true },
	});

	return assignments.map((assignment) => assignment.warehouseId);
};

export const assertWarehouseAccess = async (
	user: RequestUser,
	warehouseId: string,
) => {
	if (!isWarehouseScoped(user.role)) return;

	const assignment = await prisma.userWarehouse.findUnique({
		where: {
			userId_warehouseId: {
				userId: user.userId,
				warehouseId,
			},
		},
	});

	if (!assignment) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You do not have access to this warehouse",
		);
	}
};

/**
 * Returns the list of warehouse ids the user is limited to, or null when the
 * user can see every warehouse (Admin, Purchase Manager, Sales Officer).
 */
export const getWarehouseScopeIds = async (
	user: RequestUser,
): Promise<string[] | null> => {
	if (!isWarehouseScoped(user.role)) return null;
	return getAssignedWarehouseIds(user.userId);
};

export const assertWarehousesAccess = async (
	user: RequestUser,
	warehouseIds: string[],
) => {
	const scopeIds = await getWarehouseScopeIds(user);
	if (scopeIds === null) return;

	const allowed = new Set(scopeIds);
	for (const warehouseId of warehouseIds) {
		if (!allowed.has(warehouseId)) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this warehouse",
			);
		}
	}
};
