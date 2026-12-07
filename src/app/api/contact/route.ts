import { NextResponse } from "next/server";
import { normalizeInquiry, validateInquiry } from "@/lib/inquiry";
import { deliverInquiry } from "@/lib/inquiry-email";

/**
 * POST /api/contact — validates a project inquiry (honeypot, minimum fill
 * time, rate limit, field rules) and emails it to the company inbox via
 * deliverInquiry() (Gmail/SMTP or Resend; see src/lib/inquiry-email.ts).
 *
 * If delivery isn't configured or fails, it responds with an error and the
 * form offers prefilled email/WhatsApp alternatives. It never pretends a
 * message was sent.
 */

export const runtime = "nodejs";

const MIN_FILL_MS = 3000; // humans take longer than this to complete the form
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10 * 60 * 1000;

// Best-effort per-instance rate limiting. For multi-instance deployments,
// back this with a shared store (e.g. Upstash Redis) or a platform WAF rule.
const hits = new Map<string, number[]>();

function rateLimited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > RATE_LIMIT;
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid request." }, { status: 400 });
  }

  // Spam protection 1: honeypot field must stay empty.
  if (typeof body.fax === "string" && body.fax.trim() !== "") {
    return NextResponse.json({ ok: false, message: "Your message could not be sent." }, { status: 400 });
  }
  // Spam protection 2: reject instant submissions.
  const startedAt = Number(body.startedAt);
  if (!Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MS) {
    return NextResponse.json({ ok: false, message: "That was a little quick. Please review your details and try again." }, { status: 400 });
  }
  // Spam protection 3: rate limiting.
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (rateLimited(ip)) {
    return NextResponse.json({ ok: false, message: "Too many submissions. Please try again later." }, { status: 429 });
  }

  const data = normalizeInquiry(body);
  const errors = validateInquiry(data);
  if (Object.keys(errors).length) {
    return NextResponse.json({ ok: false, message: "Please correct the highlighted fields.", errors }, { status: 422 });
  }

  const result = await deliverInquiry(data);
  if (!result.ok && result.reason === "not_configured") {
    console.error("[contact] Email delivery is not configured. Set CONTACT_TO_EMAIL plus SMTP_USER/SMTP_PASS (or RESEND_API_KEY/CONTACT_FROM_EMAIL).");
    return NextResponse.json(
      { ok: false, code: "not_configured", message: "Our form can't deliver messages right now. Please send your inquiry with one of the options below; your details are already filled in." },
      { status: 503 },
    );
  }
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, message: `We couldn't send your message right now. Please use one of the options below; your details are already filled in.` },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}

export function GET() {
  return NextResponse.json({ ok: false, message: "Method not allowed." }, { status: 405, headers: { Allow: "POST" } });
}
