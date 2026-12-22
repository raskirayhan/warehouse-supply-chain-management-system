import httpStatus from "http-status";
import Stripe from "stripe";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

let stripeClient: Stripe | null = null;

export const isStripeConfigured = () => Boolean(config.stripe_secret_key);

export const getStripe = () => {
	if (!config.stripe_secret_key) {
		throw new AppError(
			httpStatus.SERVICE_UNAVAILABLE,
			"Stripe payments are not configured. Set STRIPE_SECRET_KEY to enable online payments.",
		);
	}

	if (!stripeClient) {
		stripeClient = new Stripe(config.stripe_secret_key);
	}

	return stripeClient;
};

export const getStripeCurrency = () => config.stripe_currency;

export const toStripeAmount = (amount: number) =>
	Math.round(Number(amount) * 100);

export const fromStripeAmount = (amount: number) =>
	Math.round(Number(amount)) / 100;

export const constructStripeEvent = (rawBody: Buffer, signature: string) => {
	if (!config.stripe_webhook_secret) {
		throw new AppError(
			httpStatus.SERVICE_UNAVAILABLE,
			"Stripe webhooks are not configured. Set STRIPE_WEBHOOK_SECRET to enable webhook processing.",
		);
	}

	return getStripe().webhooks.constructEvent(
		rawBody,
		signature,
		config.stripe_webhook_secret,
	);
};
