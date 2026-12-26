import "server-only";

import { createTransport } from "nodemailer";

export async function sendReceiptEmail(input: {
  to: string;
  publicCode: string;
  filename: string;
  pdf: Buffer;
}) {
  if (process.env.EMAIL_PROVIDER?.trim().toLowerCase() !== "smtp") {
    throw new Error("SMTP_EMAIL_NOT_CONFIGURED");
  }
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASSWORD;
  const port = Number(process.env.SMTP_PORT || 587);
  const from = process.env.EMAIL_FROM?.trim() || user;
  if (!host || !user || !password || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_EMAIL_NOT_CONFIGURED");
  }
  const transporter = createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE?.trim().toLowerCase() === "true" || port === 465,
    auth: { user, pass: password },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  await transporter.sendMail({
    from,
    to: input.to,
    ...(process.env.EMAIL_REPLY_TO?.trim() ? { replyTo: process.env.EMAIL_REPLY_TO.trim() } : {}),
    subject: `Your SaMi receipt · ${input.publicCode}`,
    text: `Thank you for using SaMi Errands. Your completed errand receipt for ${input.publicCode} is attached as a PDF.`,
    html: `<p>Thank you for using SaMi Errands.</p><p>Your completed errand receipt for <strong>${input.publicCode}</strong> is attached as a PDF.</p>`,
    attachments: [{
      filename: input.filename,
      content: input.pdf,
      contentType: "application/pdf",
    }],
  });
  transporter.close();
}
