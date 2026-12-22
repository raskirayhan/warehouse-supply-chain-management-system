import "dotenv/config";

const env = process.env.NODE_ENV || "development";

const requireProductionSecret = (name: string, fallback: string) => {
	const value = process.env[name];
	if (env === "production" && !value) {
		throw new Error(`${name} must be set when NODE_ENV=production`);
	}
	return value || fallback;
};

const config = {
	env,
	port: Number(process.env.PORT) || 5000,
	frontend_url: process.env.FRONTEND_URL || "http://localhost:3000",
	database_url: process.env.DATABASE_URL || "",
	bcrypt_salt_rounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 10,
	jwt_access_secret: requireProductionSecret(
		"JWT_ACCESS_SECRET",
		"dev-access-secret-change-me",
	),
	jwt_refresh_secret: requireProductionSecret(
		"JWT_REFRESH_SECRET",
		"dev-refresh-secret-change-me",
	),
	jwt_access_expires_in: process.env.JWT_ACCESS_EXPIRES_IN || "15m",
	jwt_refresh_expires_in: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
	redis_user: process.env.REDIS_USER || "default",
	redis_password: process.env.REDIS_PASSWORD || "",
	redis_host: process.env.REDIS_HOST || "localhost",
	redis_port: process.env.REDIS_PORT || "6379",
	smtp_host: process.env.SMTP_HOST || "",
	smtp_port: Number(process.env.SMTP_PORT) || 587,
	smtp_secure: process.env.SMTP_SECURE === "true",
	smtp_user: process.env.SMTP_USER || "",
	smtp_password: process.env.SMTP_PASSWORD || "",
	email_from: process.env.EMAIL_FROM || "no-reply@stockflow.local",
	cloudinary_cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "",
	cloudinary_api_key: process.env.CLOUDINARY_API_KEY || "",
	cloudinary_api_secret: process.env.CLOUDINARY_API_SECRET || "",
	stripe_secret_key: process.env.STRIPE_SECRET_KEY || "",
	stripe_publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || "",
	stripe_webhook_secret: process.env.STRIPE_WEBHOOK_SECRET || "",
	stripe_currency: (process.env.STRIPE_CURRENCY || "usd").toLowerCase(),
};

export default config;
