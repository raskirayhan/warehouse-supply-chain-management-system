import httpStatus from "http-status";
import {
	InvoiceStatus,
	PurchaseOrderStatus,
	SalesOrderStatus,
	ShipmentStatus,
	TransferStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";

const countByStatus = <T extends string>(
	rows: Array<{ status: T; _count: { _all: number } }>,
) => {
	const result: Partial<Record<T, number>> = {};
	for (const row of rows) {
		result[row.status] = row._count._all;
	}
	return result;
};

const getDashboard = async (user: RequestUser) => {
	const unreadNotifications = await prisma.notification.count({
		where: { userId: user.userId, isRead: false },
	});

	const base = { role: user.role, unreadNotifications };

	switch (user.role) {
		case UserRole.ADMIN: {
			const threshold = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
			const [
				products,
				warehouses,
				suppliers,
				customers,
				lowStock,
				grnsRequiringReview,
				openSalesOrders,
				openPurchaseOrders,
				unpaidInvoices,
				pendingTransfers,
				expiringSoon,
				recentPurchaseOrders,
				recentSalesOrders,
			] = await Promise.all([
				prisma.product.count({ where: { isActive: true } }),
				prisma.warehouse.count({ where: { isActive: true } }),
				prisma.supplier.count({ where: { isActive: true } }),
				prisma.customer.count({ where: { isActive: true } }),
				prisma.reorderLevel.count({ where: { lowStockAlertActive: true } }),
				prisma.gRN.count({
					where: {
						requiresReview: true,
						status: { not: "REVIEWED" },
					},
				}),
				prisma.salesOrder.count({
					where: {
						status: {
							in: [
								SalesOrderStatus.PENDING,
								SalesOrderStatus.CONFIRMED,
								SalesOrderStatus.PICKING,
								SalesOrderStatus.PACKED,
								SalesOrderStatus.DISPATCHED,
							],
						},
					},
				}),
				prisma.purchaseOrder.count({
					where: {
						status: {
							in: [
								PurchaseOrderStatus.DRAFT,
								PurchaseOrderStatus.APPROVED,
								PurchaseOrderStatus.SENT,
								PurchaseOrderStatus.PARTIALLY_RECEIVED,
							],
						},
					},
				}),
				prisma.invoice.count({
					where: {
						status: {
							in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID],
						},
					},
				}),
				prisma.transfer.count({
					where: {
						status: {
							in: [
								TransferStatus.REQUESTED,
								TransferStatus.APPROVED,
								TransferStatus.IN_TRANSIT,
							],
						},
					},
				}),
				prisma.inventory.count({
					where: {
						quantityOnHand: { gt: 0 },
						batch: { expiryDate: { not: null, lte: threshold } },
					},
				}),
				prisma.purchaseOrder.findMany({
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						poNumber: true,
						status: true,
						totalAmount: true,
						createdAt: true,
						supplier: { select: { id: true, companyName: true } },
					},
				}),
				prisma.salesOrder.findMany({
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						orderNumber: true,
						status: true,
						totalAmount: true,
						createdAt: true,
						customer: { select: { id: true, name: true } },
					},
				}),
			]);

			return {
				...base,
				stats: {
					products,
					warehouses,
					suppliers,
					customers,
					lowStock,
					grnsRequiringReview,
					openSalesOrders,
					openPurchaseOrders,
					unpaidInvoices,
					pendingTransfers,
					expiringSoon,
				},
				recentPurchaseOrders,
				recentSalesOrders,
			};
		}

		case UserRole.PURCHASE_MANAGER: {
			const [
				products,
				suppliers,
				poStatusRows,
				recentPurchaseOrders,
				lowStock,
			] = await Promise.all([
				prisma.product.count({ where: { isActive: true } }),
				prisma.supplier.count({ where: { isActive: true } }),
				prisma.purchaseOrder.groupBy({
					by: ["status"],
					_count: { _all: true },
				}),
				prisma.purchaseOrder.findMany({
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						poNumber: true,
						status: true,
						totalAmount: true,
						expectedDate: true,
						createdAt: true,
						supplier: { select: { id: true, companyName: true } },
					},
				}),
				prisma.reorderLevel.count({ where: { lowStockAlertActive: true } }),
			]);

			return {
				...base,
				stats: {
					products,
					suppliers,
					purchaseOrdersByStatus: countByStatus(poStatusRows),
					lowStock,
				},
				recentPurchaseOrders,
			};
		}

		case UserRole.WAREHOUSE_MANAGER:
		case UserRole.WAREHOUSE_STAFF: {
			const scopeIds = await getWarehouseScopeIds(user);
			if (!scopeIds || scopeIds.length === 0) {
				return {
					...base,
					stats: {
						inventoryRows: 0,
						quantityOnHand: 0,
						quantityReserved: 0,
						quantityDamaged: 0,
						lowStock: 0,
						grnsRequiringReview: 0,
						pendingTransfers: 0,
						openSalesOrders: 0,
						activeShipments: 0,
						expiringSoon: 0,
					},
				};
			}

			const threshold = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
			const warehouseFilter = { in: scopeIds };

			const [
				inventoryAggregate,
				inventoryRows,
				lowStock,
				grnsRequiringReview,
				pendingTransfers,
				orderStatusRows,
				shipmentStatusRows,
				expiringSoon,
			] = await Promise.all([
				prisma.inventory.aggregate({
					where: { warehouseId: warehouseFilter },
					_sum: {
						quantityOnHand: true,
						quantityReserved: true,
						quantityDamaged: true,
					},
				}),
				prisma.inventory.count({ where: { warehouseId: warehouseFilter } }),
				prisma.reorderLevel.count({
					where: {
						warehouseId: warehouseFilter,
						lowStockAlertActive: true,
					},
				}),
				prisma.gRN.count({
					where: {
						warehouseId: warehouseFilter,
						requiresReview: true,
						status: { not: "REVIEWED" },
					},
				}),
				prisma.transfer.count({
					where: {
						AND: [
							{
								OR: [
									{ sourceWarehouseId: warehouseFilter },
									{ destinationWarehouseId: warehouseFilter },
								],
							},
							{
								status: {
									in: [
										TransferStatus.REQUESTED,
										TransferStatus.APPROVED,
										TransferStatus.IN_TRANSIT,
									],
								},
							},
						],
					},
				}),
				prisma.salesOrder.groupBy({
					by: ["status"],
					where: {
						warehouseId: warehouseFilter,
						status: {
							in: [
								SalesOrderStatus.CONFIRMED,
								SalesOrderStatus.PICKING,
								SalesOrderStatus.PACKED,
								SalesOrderStatus.DISPATCHED,
							],
						},
					},
					_count: { _all: true },
				}),
				prisma.shipment.groupBy({
					by: ["status"],
					where: {
						salesOrder: { warehouseId: warehouseFilter },
						status: {
							in: [
								ShipmentStatus.PACKED,
								ShipmentStatus.DISPATCHED,
								ShipmentStatus.IN_TRANSIT,
								ShipmentStatus.OUT_FOR_DELIVERY,
								ShipmentStatus.FAILED,
							],
						},
					},
					_count: { _all: true },
				}),
				prisma.inventory.count({
					where: {
						warehouseId: warehouseFilter,
						quantityOnHand: { gt: 0 },
						batch: { expiryDate: { not: null, lte: threshold } },
					},
				}),
			]);

			const ordersByStatus = countByStatus(orderStatusRows);
			const shipmentsByStatus = countByStatus(shipmentStatusRows);

			return {
				...base,
				stats: {
					inventoryRows,
					quantityOnHand: inventoryAggregate._sum.quantityOnHand ?? 0,
					quantityReserved: inventoryAggregate._sum.quantityReserved ?? 0,
					quantityDamaged: inventoryAggregate._sum.quantityDamaged ?? 0,
					lowStock,
					grnsRequiringReview,
					pendingTransfers,
					openSalesOrders: Object.values(ordersByStatus).reduce(
						(sum, value) => sum + (value ?? 0),
						0,
					),
					activeShipments: Object.values(shipmentsByStatus).reduce(
						(sum, value) => sum + (value ?? 0),
						0,
					),
					expiringSoon,
					ordersByStatus,
					shipmentsByStatus,
				},
			};
		}

		case UserRole.SALES_OFFICER: {
			const [
				customers,
				orderStatusRows,
				invoiceStatusRows,
				recentSalesOrders,
				outstandingAggregate,
			] = await Promise.all([
				prisma.customer.count({ where: { isActive: true } }),
				prisma.salesOrder.groupBy({
					by: ["status"],
					_count: { _all: true },
				}),
				prisma.invoice.groupBy({
					by: ["status"],
					_count: { _all: true },
				}),
				prisma.salesOrder.findMany({
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						orderNumber: true,
						status: true,
						totalAmount: true,
						createdAt: true,
						customer: { select: { id: true, name: true } },
					},
				}),
				prisma.invoice.aggregate({
					where: {
						status: {
							in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID],
						},
					},
					_sum: { totalAmount: true, paidAmount: true },
				}),
			]);

			const totalOutstanding =
				Number(outstandingAggregate._sum.totalAmount ?? 0) -
				Number(outstandingAggregate._sum.paidAmount ?? 0);

			return {
				...base,
				stats: {
					customers,
					salesOrdersByStatus: countByStatus(orderStatusRows),
					invoicesByStatus: countByStatus(invoiceStatusRows),
					totalOutstanding: Number(totalOutstanding.toFixed(2)),
				},
				recentSalesOrders,
			};
		}

		case UserRole.DRIVER: {
			const [statusRows, activeShipments] = await Promise.all([
				prisma.shipment.groupBy({
					by: ["status"],
					where: { driverId: user.userId },
					_count: { _all: true },
				}),
				prisma.shipment.findMany({
					where: {
						driverId: user.userId,
						status: {
							in: [
								ShipmentStatus.DISPATCHED,
								ShipmentStatus.IN_TRANSIT,
								ShipmentStatus.OUT_FOR_DELIVERY,
								ShipmentStatus.FAILED,
							],
						},
					},
					orderBy: { updatedAt: "desc" },
					take: 5,
					select: {
						id: true,
						shipmentNumber: true,
						status: true,
						dispatchedAt: true,
						rescheduledFor: true,
						salesOrder: {
							select: {
								id: true,
								orderNumber: true,
								customer: {
									select: { name: true, phone: true, billingAddress: true },
								},
								warehouse: { select: { id: true, name: true } },
							},
						},
					},
				}),
			]);

			return {
				...base,
				stats: { shipmentsByStatus: countByStatus(statusRows) },
				activeShipments,
			};
		}

		case UserRole.SUPPLIER: {
			const supplier = await prisma.supplier.findUnique({
				where: { userId: user.userId },
				select: { id: true, companyName: true, averageRating: true },
			});
			if (!supplier) {
				return { ...base, stats: { purchaseOrdersByStatus: {} } };
			}

			const [statusRows, recentPurchaseOrders] = await Promise.all([
				prisma.purchaseOrder.groupBy({
					by: ["status"],
					where: { supplierId: supplier.id },
					_count: { _all: true },
				}),
				prisma.purchaseOrder.findMany({
					where: { supplierId: supplier.id },
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						poNumber: true,
						status: true,
						totalAmount: true,
						expectedDate: true,
						confirmedDeliveryDate: true,
						createdAt: true,
					},
				}),
			]);

			return {
				...base,
				supplier,
				stats: { purchaseOrdersByStatus: countByStatus(statusRows) },
				recentPurchaseOrders,
			};
		}

		case UserRole.CUSTOMER: {
			const customer = await prisma.customer.findUnique({
				where: { userId: user.userId },
				select: { id: true, name: true },
			});
			if (!customer) {
				throw new AppError(httpStatus.NOT_FOUND, "Customer profile not found");
			}

			const [
				orderStatusRows,
				invoiceStatusRows,
				recentSalesOrders,
				outstanding,
			] = await Promise.all([
				prisma.salesOrder.groupBy({
					by: ["status"],
					where: { customerId: customer.id },
					_count: { _all: true },
				}),
				prisma.invoice.groupBy({
					by: ["status"],
					where: { customerId: customer.id },
					_count: { _all: true },
				}),
				prisma.salesOrder.findMany({
					where: { customerId: customer.id },
					orderBy: { createdAt: "desc" },
					take: 5,
					select: {
						id: true,
						orderNumber: true,
						status: true,
						totalAmount: true,
						createdAt: true,
					},
				}),
				prisma.invoice.aggregate({
					where: {
						customerId: customer.id,
						status: {
							in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID],
						},
					},
					_sum: { totalAmount: true, paidAmount: true },
				}),
			]);

			const totalOutstanding =
				Number(outstanding._sum.totalAmount ?? 0) -
				Number(outstanding._sum.paidAmount ?? 0);

			return {
				...base,
				customer,
				stats: {
					salesOrdersByStatus: countByStatus(orderStatusRows),
					invoicesByStatus: countByStatus(invoiceStatusRows),
					totalOutstanding: Number(totalOutstanding.toFixed(2)),
				},
				recentSalesOrders,
			};
		}

		default:
			return base;
	}
};

export const dashboardService = { getDashboard };
