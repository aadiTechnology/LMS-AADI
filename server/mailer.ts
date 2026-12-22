/**
 * Sends the emails the LMS needs (right now: the checkout sign-in link).
 *
 * Settings come from environment variables, never from code:
 *   SMTP_HOST, SMTP_PORT (587 or 465), SMTP_USER, SMTP_PASSWORD, SMTP_FROM ("Aadi Technology <no-reply@aaditechnology.com>")
 * These are the same names the Aadi Identity service uses, so the same Brevo SMTP values can be copied across.
 * Any SMTP provider works (Brevo, Resend SMTP, Google Workspace, ...).
 *
 * In development with no SMTP_HOST set, the email is printed to the server console instead of being sent,
 * so the flow can be tested without a mail account. In production a missing SMTP_HOST is an error.
 */
import nodemailer, { type Transporter } from "nodemailer";

export class MailNotConfiguredError extends Error {}

let transport: Transporter | null = null;

function getTransport() {
  const host = process.env.SMTP_HOST;
  if (!host) return null;
  if (!transport) {
    const port = Number(process.env.SMTP_PORT || 587);
    transport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      // On 587 the connection must upgrade to TLS in production, so the SMTP key is never sent in plain text.
      requireTLS: port !== 465 && process.env.NODE_ENV === "production",
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD || process.env.SMTP_PASS || "" } : undefined,
    });
  }
  return transport;
}

export type Mail = { to: string; subject: string; text: string; html: string };

export async function sendMail(mail: Mail) {
  const t = getTransport();
  if (!t) {
    if (process.env.NODE_ENV === "production") throw new MailNotConfiguredError("Email is not set up");
    console.log(`\n[mail:dev] To: ${mail.to}\n[mail:dev] Subject: ${mail.subject}\n[mail:dev] ${mail.text}\n`);
    return;
  }
  await t.sendMail({ from: process.env.SMTP_FROM || process.env.MAIL_FROM || "no-reply@aaditechnology.com", ...mail });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function verificationEmail(link: string, packageName: string | null, minutes: number): Omit<Mail, "to"> {
  const what = packageName ? ` for ${packageName}` : "";
  const text =
    `Verify your email to continue your enrolment${what} with Aadi Technology.\n\n` +
    `Open this link: ${link}\n\n` +
    `The link works once and expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.`;
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:auto;color:#1f2937">` +
    `<h2 style="color:#0f766e;margin-bottom:8px">Verify your email</h2>` +
    `<p>Continue your enrolment${esc(what)} with Aadi Technology.</p>` +
    `<p style="margin:24px 0"><a href="${esc(link)}" style="background:#0f766e;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:bold">Verify email &amp; continue</a></p>` +
    `<p style="font-size:13px;color:#6b7280">The link works once and expires in ${minutes} minutes. If the button doesn't work, copy this address into your browser:<br>${esc(link)}</p>` +
    `<p style="font-size:13px;color:#6b7280">If you didn't ask for this, you can ignore this email.</p></div>`;
  return { subject: "Verify your email to continue", text, html };
}
