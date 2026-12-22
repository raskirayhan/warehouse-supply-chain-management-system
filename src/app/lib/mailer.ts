import nodemailer from "nodemailer";
import config from "../config/index.js";

type MailOptions = {
	to: string;
	subject: string;
	text: string;
	html?: string;
	attachments?: Array<{
		filename: string;
		content: Buffer;
		contentType?: string;
	}>;
};

let transporter: nodemailer.Transporter | null = null;

const getTransporter = () => {
	if (!config.smtp_host) return null;
	if (transporter) return transporter;

	transporter = nodemailer.createTransport({
		host: config.smtp_host,
		port: config.smtp_port,
		secure: config.smtp_secure,
		auth: config.smtp_user
			? {
					user: config.smtp_user,
					pass: config.smtp_password,
				}
			: undefined,
	});

	return transporter;
};

export const sendEmail = async (options: MailOptions) => {
	const mailTransporter = getTransporter();

	if (!mailTransporter) {
		console.log(
			`[mailer:dev] To: ${options.to} | Subject: ${options.subject}\n${options.text}`,
		);
		return;
	}

	try {
		await mailTransporter.sendMail({
			from: config.email_from,
			to: options.to,
			subject: options.subject,
			text: options.text,
			html: options.html,
			attachments: options.attachments,
		});
	} catch (error) {
		console.error("Failed to send email:", error);
	}
};
