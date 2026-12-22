import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { drawPdfTable, generatePdfBuffer } from "../../lib/pdf.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type { ListInvoicesQuery } from "./invoice.validation.js";

const invoiceInclude = {
	customer: {
		select: {
			id: true,
			name: true,
			contactPerson: true,
			phone: true,
			billingAddress: true,
			userId: true,
			user: { select: { id: true, name: true, email: true } },
		},
	},
	salesOrder: {
		select: {
			id: true,
			orderNumber: true,
			status: true,
			notes: true,
			createdAt: true,
			warehouse: { select: { id: true, name: true, code: true } },
			items: {
				include: {
					product: {
						select: {
							id: true,
							name: true,
							sku: true,
							barcode: true,
							unit: { select: { name: true, abbreviation: true } },
						},
					},
				},
			},
		},
	},
	shipment: {
		select: {
			id: true,
			shipmentNumber: true,
			challanNumber: true,
			status: true,
			dispatchedAt: true,
			deliveredAt: true,
		},
	},
	payments: {
		orderBy: { paidAt: "desc" as const },
		include: {
			recordedBy: { select: { id: true, name: true, email: true } },
		},
	},
} satisfies Prisma.InvoiceInclude;

const scopeInvoiceWhere = async (
	user: RequestUser,
): Promise<Prisma.InvoiceWhereInput | null> => {
	if (user.role === UserRole.CUSTOMER) {
		const customer = await prisma.customer.findUnique({
			where: { userId: user.userId },
			select: { id: true },
		});
		if (!customer) return { id: { in: [] } };
		return { customerId: customer.id };
	}
	return null;
};

const listInvoices = async (query: ListInvoicesQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const andFilters: Prisma.InvoiceWhereInput[] = [];

	const scopeWhere = await scopeInvoiceWhere(user);
	if (scopeWhere) andFilters.push(scopeWhere);

	if (query.status) andFilters.push({ status: query.status });
	if (query.customerId) {
		if (user.role === UserRole.CUSTOMER) {
			const customer = await prisma.customer.findUnique({
				where: { userId: user.userId },
				select: { id: true },
			});
			if (customer?.id !== query.customerId) {
				throw new AppError(
					httpStatus.FORBIDDEN,
					"You do not have access to this customer",
				);
			}
		}
		andFilters.push({ customerId: query.customerId });
	}
	if (query.searchTerm) {
		andFilters.push({
			OR: [
				{
					invoiceNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					customer: {
						name: {
							contains: query.searchTerm,
							mode: "insensitive",
						},
					},
				},
				{
					salesOrder: {
						orderNumber: {
							contains: query.searchTerm,
							mode: "insensitive",
						},
					},
				},
			],
		});
	}

	const where: Prisma.InvoiceWhereInput =
		andFilters.length > 0 ? { AND: andFilters } : {};

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.InvoiceOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.invoice.count({ where }),
		prisma.invoice.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: invoiceInclude,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const getInvoiceById = async (id: string, user: RequestUser) => {
	const invoice = await prisma.invoice.findUnique({
		where: { id },
		include: invoiceInclude,
	});
	if (!invoice) {
		throw new AppError(httpStatus.NOT_FOUND, "Invoice not found");
	}

	if (user.role === UserRole.CUSTOMER) {
		if (invoice.customer.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this invoice",
			);
		}
	}

	return invoice;
};

const buildInvoicePdf = async (id: string, user: RequestUser) => {
	const invoice = await getInvoiceById(id, user);
	const company = await prisma.company.findFirst();

	const totalAmount = Number(invoice.totalAmount);
	const paidAmount = Number(invoice.paidAmount);
	const balance = Math.max(0, totalAmount - paidAmount);

	const buffer = await generatePdfBuffer((doc) => {
		doc
			.font("Helvetica-Bold")
			.fontSize(18)
			.text(company?.name ?? "StockFlow");
		doc
			.font("Helvetica")
			.fontSize(9)
			.text(company?.address ?? "");
		if (company?.phone || company?.email) {
			doc.text([company?.phone, company?.email].filter(Boolean).join(" | "));
		}
		doc.moveDown();

		doc
			.font("Helvetica-Bold")
			.fontSize(16)
			.text(invoice.status === "VOID" ? "INVOICE (VOID)" : "INVOICE");
		doc.font("Helvetica").fontSize(10);
		doc.text(`Invoice Number: ${invoice.invoiceNumber}`);
		doc.text(`Order Number: ${invoice.salesOrder.orderNumber}`);
		doc.text(`Status: ${invoice.status}`);
		doc.text(`Issued At: ${invoice.issuedAt.toISOString().slice(0, 10)}`);
		if (invoice.dueDate) {
			doc.text(`Due Date: ${invoice.dueDate.toISOString().slice(0, 10)}`);
		}
		if (invoice.shipment?.challanNumber) {
			doc.text(`Challan: ${invoice.shipment.challanNumber}`);
		}
		if (invoice.voidReason) {
			doc.text(`Void Reason: ${invoice.voidReason}`);
		}

		doc.moveDown();
		doc.font("Helvetica-Bold").text("Bill To");
		doc.font("Helvetica");
		doc.text(invoice.customer.name);
		if (invoice.customer.contactPerson) {
			doc.text(invoice.customer.contactPerson);
		}
		if (invoice.customer.phone) doc.text(invoice.customer.phone);
		if (invoice.customer.billingAddress) {
			doc.text(invoice.customer.billingAddress);
		}
		doc.text(invoice.customer.user.email);
		doc.moveDown();

		drawPdfTable(
			doc,
			[
				{ header: "Product", key: "product", width: 200 },
				{ header: "SKU", key: "sku", width: 90 },
				{ header: "Qty", key: "quantity", width: 60, align: "right" },
				{ header: "Unit Price", key: "unitPrice", width: 80, align: "right" },
				{ header: "Line Total", key: "lineTotal", width: 85, align: "right" },
			],
			invoice.salesOrder.items.map((item) => {
				const unitPrice = Number(item.unitPrice);
				return {
					product: item.product.name,
					sku: item.product.sku,
					quantity: item.quantity,
					unitPrice: unitPrice.toFixed(2),
					lineTotal: (unitPrice * item.quantity).toFixed(2),
				};
			}),
		);

		doc.font("Helvetica").fontSize(10);
		doc.text(`Subtotal: ${Number(invoice.subtotal).toFixed(2)}`, {
			align: "right",
		});
		doc.text(`Discount: ${Number(invoice.discountAmount).toFixed(2)}`, {
			align: "right",
		});
		doc.text(`Tax: ${Number(invoice.taxAmount).toFixed(2)}`, {
			align: "right",
		});
		doc
			.font("Helvetica-Bold")
			.text(`Total: ${totalAmount.toFixed(2)}`, { align: "right" });
		doc
			.font("Helvetica")
			.text(`Paid: ${paidAmount.toFixed(2)}`, { align: "right" });
		doc
			.font("Helvetica-Bold")
			.text(`Balance Due: ${balance.toFixed(2)}`, { align: "right" });

		if (invoice.payments.length > 0) {
			doc.moveDown();
			doc.font("Helvetica-Bold").fontSize(11).text("Payments");
			doc.font("Helvetica").fontSize(9);
			for (const payment of invoice.payments) {
				doc.text(
					`${payment.paidAt.toISOString().slice(0, 10)} - ${Number(payment.amount).toFixed(2)} via ${payment.method}${payment.reference ? ` (${payment.reference})` : ""}`,
				);
			}
		}
	});

	return {
		fileName: `${invoice.invoiceNumber}.pdf`,
		buffer,
	};
};

export const invoiceService = {
	listInvoices,
	getInvoiceById,
	buildInvoicePdf,
};
