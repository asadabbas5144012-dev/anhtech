import "server-only";
import nodemailer from "nodemailer";
import type { Inquiry } from "@/lib/inquiry";
import { siteConfig } from "@/config/site";

/**
 * Delivers a project inquiry to the company inbox.
 *
 * Providers, tried in this order (whichever is configured):
 *
 * 1. SMTP (e.g. a Gmail account with an App Password): no domain needed.
 *      SMTP_USER   the account that sends, e.g. yourname@gmail.com
 *      SMTP_PASS   its App Password (NOT the normal password)
 *      SMTP_HOST   default smtp.gmail.com
 *      SMTP_PORT   default 465 (SSL)
 *
 * 2. Resend (https://resend.com): best once you own a domain.
 *      RESEND_API_KEY, CONTACT_FROM_EMAIL
 *
 * Always required:
 *      CONTACT_TO_EMAIL  inbox(es) that receive inquiries (comma-separated)
 *
 * Every email sets Reply-To to the visitor, so pressing "Reply" answers them.
 */

export type DeliveryResult = { ok: true; provider: "smtp" | "resend" } | { ok: false; reason: "not_configured" | "failed" };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Strip line breaks so user input can never inject extra mail headers. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

function compose(d: Inquiry) {
  const received = new Date().toLocaleString("en-GB", {
    timeZone: "Asia/Karachi",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const rows: [string, string][] = [
    ["Name", d.name],
    ["Email", d.email],
    ["Service", d.service],
    ["Company", d.company],
    ["Phone / WhatsApp", d.phone],
    ["Country", d.country],
    ["Budget (USD equiv.)", d.budget],
    ["Preferred currency", d.currency],
    ["Timeline", d.timeline],
    ["Website", d.website],
  ].filter(([, v]) => Boolean(v)) as [string, string][];

  const subject = oneLine(`New inquiry: ${d.service} — ${d.name}`).slice(0, 180);
  const replyHref = `mailto:${encodeURIComponent(d.email)}?subject=${encodeURIComponent(`Re: your ${d.service} inquiry — ${siteConfig.name}`)}`;
  const phoneDigits = d.phone.replace(/\D/g, "");
  const waHref = phoneDigits.length >= 8 ? `https://wa.me/${phoneDigits}` : null;
  const siteHref = d.website ? (/^https?:\/\//i.test(d.website) ? d.website : `https://${d.website}`) : null;

  const text = [
    `New project inquiry from the ${siteConfig.name} website`,
    `Received: ${received} (PKT)`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "Project description:",
    d.message,
    "",
    `Reply to this email to answer ${d.name} directly.`,
  ].join("\n");

  const button = (href: string, label: string, primary = true) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 18px;border-radius:999px;font-weight:600;font-size:14px;text-decoration:none;${
      primary ? "background:#183D32;color:#ffffff" : "background:#C8F169;color:#171918"
    }">${esc(label)}</a>`;

  const html = `<!doctype html><html><body style="margin:0;background:#F0F2EB;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#171918">
  <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #E6E8E2;border-radius:16px;overflow:hidden">
    <div style="background:#183D32;padding:20px 24px;color:#ffffff">
      <div style="font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#C8F169;font-weight:700">New project inquiry</div>
      <div style="font-size:22px;font-weight:700;margin-top:6px">${esc(d.service)} — ${esc(d.name)}</div>
      <div style="font-size:13px;color:rgba(255,255,255,.7);margin-top:4px">Received ${esc(received)} (PKT)</div>
    </div>
    <div style="padding:24px">
      <div style="margin-bottom:16px">
        ${button(replyHref, `Reply to ${d.name.split(" ")[0]}`)}
        ${waHref ? button(waHref, "WhatsApp", false) : ""}
        ${siteHref ? button(siteHref, "View their website", false) : ""}
      </div>
      <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px">
        ${rows
          .map(
            ([k, v]) =>
              `<tr><td style="padding:9px 12px 9px 0;color:#686D68;vertical-align:top;width:38%;border-bottom:1px solid #F0F2EB">${esc(k)}</td><td style="padding:9px 0;font-weight:600;border-bottom:1px solid #F0F2EB">${esc(v)}</td></tr>`,
          )
          .join("")}
      </table>
      <div style="margin-top:22px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#686D68;font-weight:700">Project description</div>
      <div style="margin-top:8px;padding:16px;background:#F8F8F5;border-radius:12px;white-space:pre-wrap;line-height:1.6;font-size:14px">${esc(d.message)}</div>
      <p style="margin:22px 0 0;font-size:12px;color:#686D68">Sent from the contact form on the ${esc(siteConfig.name)} website. Replying to this email goes straight to ${esc(d.email)}.</p>
    </div>
  </div>
</body></html>`;

  return { subject, text, html };
}

export async function deliverInquiry(d: Inquiry): Promise<DeliveryResult> {
  const env = process.env;
  const to = (env.CONTACT_TO_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!to.length) return { ok: false, reason: "not_configured" };

  const { subject, text, html } = compose(d);
  const replyTo = { name: oneLine(d.name), address: d.email };

  // 1) SMTP (Gmail App Password, or any SMTP server)
  if (env.SMTP_USER && env.SMTP_PASS) {
    const port = Number(env.SMTP_PORT || 465);
    try {
      const transport = nodemailer.createTransport({
        host: env.SMTP_HOST || "smtp.gmail.com",
        port,
        secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS.replace(/\s+/g, "") },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      await transport.sendMail({
        from: { name: `${siteConfig.name} Website`, address: env.SMTP_USER },
        to,
        replyTo,
        subject,
        text,
        html,
      });
      return { ok: true, provider: "smtp" };
    } catch (err) {
      const code = (err as { code?: string }).code;
      console.error(
        "[contact] SMTP delivery failed",
        code === "EAUTH" ? "(authentication failed: check SMTP_USER and that SMTP_PASS is a Gmail App Password)" : "",
        err,
      );
      return { ok: false, reason: "failed" };
    }
  }

  // 2) Resend
  if (env.RESEND_API_KEY && env.CONTACT_FROM_EMAIL) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: env.CONTACT_FROM_EMAIL,
          to,
          reply_to: `${replyTo.name} <${replyTo.address}>`,
          subject,
          text,
          html,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        console.error("[contact] Resend error", res.status, await res.text().catch(() => ""));
        return { ok: false, reason: "failed" };
      }
      return { ok: true, provider: "resend" };
    } catch (err) {
      console.error("[contact] Resend delivery failed", err);
      return { ok: false, reason: "failed" };
    }
  }

  return { ok: false, reason: "not_configured" };
}
