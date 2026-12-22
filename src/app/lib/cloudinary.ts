import { v2 as cloudinary } from "cloudinary";
import httpStatus from "http-status";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

const isConfigured = () =>
	Boolean(
		config.cloudinary_cloud_name &&
			config.cloudinary_api_key &&
			config.cloudinary_api_secret,
	);

if (isConfigured()) {
	cloudinary.config({
		cloud_name: config.cloudinary_cloud_name,
		api_key: config.cloudinary_api_key,
		api_secret: config.cloudinary_api_secret,
		secure: true,
	});
}

export const uploadImageBuffer = async (
	buffer: Buffer,
	mimeType: string,
	folder = "stockflow/profiles",
): Promise<string> => {
	if (!isConfigured()) {
		throw new AppError(
			httpStatus.SERVICE_UNAVAILABLE,
			"Image upload service is not configured",
		);
	}

	const dataUri = `data:${mimeType};base64,${buffer.toString("base64")}`;

	const result = await cloudinary.uploader.upload(dataUri, {
		resource_type: "image",
		folder,
	});

	return result.secure_url;
};
