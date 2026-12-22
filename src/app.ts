import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
	type Application,
	type Request,
	type Response,
	Router,
} from "express";
import httpStatus from "http-status";
import config from "./app/config/index.js";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler.js";
import { notFound } from "./app/middleware/notFound.js";
import { AuthRoutes } from "./app/module/auth/auth.route.js";
import { CategoryRoutes } from "./app/module/category/category.route.js";
import { CompanyRoutes } from "./app/module/company/company.route.js";
import { CustomerRoutes } from "./app/module/customers/customer.route.js";
import { DashboardRoutes } from "./app/module/dashboard/dashboard.route.js";
import { ForecastRoutes } from "./app/module/forecasts/forecast.route.js";
import { GrnRoutes } from "./app/module/grns/grn.route.js";
import { InventoryRoutes } from "./app/module/inventory/inventory.route.js";
import { InvoiceRoutes } from "./app/module/invoices/invoice.route.js";
import { LocationRoutes } from "./app/module/location/location.route.js";
import { NotificationRoutes } from "./app/module/notifications/notification.route.js";
import { PaymentRoutes } from "./app/module/payments/payment.route.js";
import { ProductRoutes } from "./app/module/products/product.route.js";
import { PurchaseOrderRoutes } from "./app/module/purchase-orders/purchaseOrder.route.js";
import { ReportRoutes } from "./app/module/reports/report.route.js";
import { SalesOrderRoutes } from "./app/module/sales-orders/salesOrder.route.js";
import { ShipmentRoutes } from "./app/module/shipments/shipment.route.js";
import { SupplierRoutes } from "./app/module/suppliers/supplier.route.js";
import { TransferRoutes } from "./app/module/transfers/transfer.route.js";
import { UnitRoutes } from "./app/module/unit/unit.route.js";
import { UsersRoutes } from "./app/module/users/users.route.js";
import { WarehouseRoutes } from "./app/module/warehouse/warehouse.route.js";

const app: Application = express();

app.use(
	cors({
		origin: config.frontend_url || true,
		credentials: true,
	}),
);

app.use(express.urlencoded({ extended: true }));
app.use(
	express.json({
		verify: (req, _res, buf) => {
			(req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
		},
	}),
);
app.use(cookieParser());

const v1Router = Router();
v1Router.get("/", (_req: Request, res: Response) => {
	res.status(httpStatus.OK).json({
		success: true,
		version: "v1",
		service: "wear_house_backend",
	});
});
v1Router.use("/auth", AuthRoutes);
v1Router.use("/users", UsersRoutes);
v1Router.use("/company", CompanyRoutes);
v1Router.use("/warehouses", WarehouseRoutes);
v1Router.use("/locations", LocationRoutes);
v1Router.use("/categories", CategoryRoutes);
v1Router.use("/units", UnitRoutes);
v1Router.use("/products", ProductRoutes);
v1Router.use("/inventory", InventoryRoutes);
v1Router.use("/suppliers", SupplierRoutes);
v1Router.use("/purchase-orders", PurchaseOrderRoutes);
v1Router.use("/grns", GrnRoutes);
v1Router.use("/transfers", TransferRoutes);
v1Router.use("/customers", CustomerRoutes);
v1Router.use("/sales-orders", SalesOrderRoutes);
v1Router.use("/shipments", ShipmentRoutes);
v1Router.use("/invoices", InvoiceRoutes);
v1Router.use("/payments", PaymentRoutes);
v1Router.use("/notifications", NotificationRoutes);
v1Router.use("/dashboard", DashboardRoutes);
v1Router.use("/reports", ReportRoutes);
v1Router.use("/forecasts", ForecastRoutes);

app.use("/api/v1", v1Router);

app.get("/", (_req: Request, res: Response) => {
	res.status(httpStatus.OK).json({
		success: true,
		message: "Welcome to wear_house_backend",
	});
});

app.use(notFound);
app.use(globalErrorHandler);

export default app;
