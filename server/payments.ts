/**
 * Package checkout with Razorpay.
 *
 * Flow: student opens /checkout/:slug → signs up or logs in → POST /api/checkout/orders
 * (server creates a Razorpay order at the package's DB price) → Razorpay Checkout pop-up →
 * POST /api/checkout/orders/verify (signature + payment checked server-side) → order paid,
 * courses unlocked → success page with the WhatsApp group link.
 *
 * Keys come from .env (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET). Never trust prices or
 * "success" from the browser.
 */
import type { Express, Request, Response, NextFunction } from "express";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { z } from "zod";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { db } from "./db";
import { hashPassword } from "./auth";
import { storage } from "./storage";
import { MailNotConfiguredError, sendMail, verificationEmail } from "./mailer";
import { courses, emailVerifications, enrollments, orders, packageCourses, packages, users, type Package } from "@shared/schema";

const RZP_API = "https://api.razorpay.com/v1";
const CHECKOUT_TENANT_ID = Number(process.env.CHECKOUT_TENANT_ID || 1);

function razorpayKeys() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new HttpError(503, "Payments are not set up yet. Please try again later.");
  return { keyId, keySecret };
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function razorpay<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const { keyId, keySecret } = razorpayKeys();
  const res = await fetch(`${RZP_API}${path}`, {
    method,
    headers: {
      Authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    console.error(`Razorpay ${method} ${path} failed:`, res.status, json?.error?.description || json);
    throw new HttpError(502, "Could not reach the payment gateway. Please try again.");
  }
  return json as T;
}

function isOnSale(p: Package, now = new Date()) {
  return p.isActive && (!p.publishStart || p.publishStart <= now) && (!p.publishEnd || p.publishEnd > now);
}

async function getPackageBySlug(slug: string) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(and(eq(packages.tenantId, CHECKOUT_TENANT_ID), eq(packages.slug, slug)));
  return pkg;
}

async function getPackageCourses(packageId: number) {
  return db
    .select({ id: courses.id, title: courses.title })
    .from(packageCourses)
    .innerJoin(courses, eq(courses.id, packageCourses.courseId))
    .where(eq(packageCourses.packageId, packageId))
    .orderBy(asc(courses.id));
}

function publicPackage(p: Package, courseList: { id: number; title: string }[]) {
  return {
    slug: p.slug,
    name: p.name,
    description: p.description,
    tier: p.tier,
    price: p.pricePaise / 100,
    originalPrice: p.originalPricePaise ? p.originalPricePaise / 100 : null,
    currency: p.currency,
    accessDays: p.accessDays,
    videoHours: p.videoHours,
    courseDurationDays: p.courseDurationDays,
    features: p.features,
    courses: courseList.map((c) => c.title),
    onSale: isOnSale(p),
  };
}

function requireUser(req: Request) {
  if (!req.isAuthenticated() || !req.user) throw new HttpError(401, "Please log in to continue.");
  return req.user;
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((err) => {
      if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid input" });
      next(err);
    });

const signupSchema = z.object({
  firstName: z.string().trim().min(1, "Enter your first name").max(60),
  lastName: z.string().trim().min(1, "Enter your last name").max(60),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  mobileNumber: z
    .string()
    .trim()
    .regex(/^(\+?91)?[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number"),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
});

// --- Email sign-in links (checkout sign-up) ---------------------------------------------------------
const LINK_MINUTES = 30;
const LINK_MAX_PER_EMAIL = 3; // per 15 minutes
const LINK_MAX_PER_IP = 10; // per 15 minutes
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const ipHits = new Map<string, number[]>();

/** Small in-memory limiter per IP (resets on restart; the per-email limit in the database is the strict one). */
function tooManyFromIp(ip: string) {
  const now = Date.now();
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < 15 * 60_000);
  recent.push(now);
  ipHits.set(ip, recent);
  return recent.length > LINK_MAX_PER_IP;
}

/** Address used inside emails. Fixed by APP_BASE_URL in production so a forged Host header can't redirect the link. */
function appBaseUrl(req: Request) {
  const configured = process.env.APP_BASE_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") throw new HttpError(503, "Email sign-up isn't set up yet. Please try again later.");
  return `${req.protocol}://${req.get("host")}`;
}

const emailLinkSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(200),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Invalid package.").max(80),
});

// Same choices as the main LMS registration form (client/src/pages/auth-page.tsx).
const GENDERS = ["Male", "Female", "Other", "Prefer not to say"] as const;
const EDUCATION_LEVELS = ["10th", "12th", "Diploma", "Graduate", "Postgraduate"] as const;
const YEARS_OF_STUDY = ["1st Year", "2nd Year", "3rd Year", "4th Year", "Final Year", "Completed"] as const;

const registerSchema = signupSchema
  .omit({ email: true })
  .extend({
    token: z.string().min(20, "This link isn't valid.").max(200),
    gender: z.enum(GENDERS, { errorMap: () => ({ message: "Select your gender" }) }),
    dateOfBirth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter your date of birth")
      .refine((d) => !Number.isNaN(Date.parse(d)) && d >= "1900-01-01" && d <= new Date().toISOString().slice(0, 10), "Enter a valid date of birth"),
    educationLevel: z.enum(EDUCATION_LEVELS, { errorMap: () => ({ message: "Select your education level" }) }),
    schoolCollege: z.string().trim().min(1, "Enter your school or college name").max(150),
    yearOfStudy: z.enum(YEARS_OF_STUDY, { errorMap: () => ({ message: "Select your year of study" }) }),
  });

const LINK_INVALID = "This link has expired or was already used. Please request a new one.";

function requireAdmin(req: Request) {
  const user = requireUser(req);
  if (user.role !== "admin" && user.role !== "superadmin") throw new HttpError(403, "Admin access required.");
  return user;
}

const optionalDate = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid date" });
      return z.NEVER;
    }
    return d;
  });

/** Admin form input. Prices are in rupees here and stored in paise. */
const DESCRIPTION_MAX_WORDS = 250;
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const adminPackageSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name").max(120),
    slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Link name: lowercase letters, numbers and dashes only"),
    description: z
      .string()
      .trim()
      .max(3000)
      .refine((d) => wordCount(d) <= DESCRIPTION_MAX_WORDS, `Description can be at most ${DESCRIPTION_MAX_WORDS} words`)
      .nullable()
      .optional(),
    price: z.number({ required_error: "Enter the price" }).positive("Price must be more than 0").max(10_000_000),
    originalPrice: z.number({ required_error: "Enter the original price" }).positive("Original price must be more than 0").max(10_000_000),
    videoHours: z.number({ required_error: "Enter the hours of videos" }).positive("Hours of videos must be more than 0").max(10_000),
    courseDurationDays: z
      .number({ required_error: "Enter the course duration" })
      .int("Course duration must be whole days")
      .positive("Course duration must be 1 day or more")
      .max(3650),
    accessDays: z.number().int().positive("Access days must be 1 or more").max(3650).nullable().optional(),
    features: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
    courseId: z.number({ required_error: "Pick a course" }).int().positive("Pick a course"),
    isActive: z.boolean().default(true),
    publishStart: optionalDate,
    publishEnd: optionalDate,
    sortOrder: z.number().int().min(0).max(1000).default(0),
  })
  .refine((p) => p.originalPrice > p.price, { message: "Original price must be higher than the price", path: ["originalPrice"] })
  .refine((p) => !p.publishStart || !p.publishEnd || p.publishEnd > p.publishStart, { message: "Sale end must be after sale start", path: ["publishEnd"] });

async function savePackage(tenantId: number, body: unknown, id?: number) {
  const data = adminPackageSchema.parse(body);
  const valid = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.tenantId, tenantId), eq(courses.id, data.courseId)));
  if (valid.length === 0) throw new HttpError(400, "That course doesn't exist.");

  const [clash] = await db
    .select({ id: packages.id })
    .from(packages)
    .where(and(eq(packages.tenantId, tenantId), eq(packages.slug, data.slug), id ? ne(packages.id, id) : undefined));
  if (clash) throw new HttpError(409, "Another package already uses this link name.");

  const values = {
    name: data.name,
    slug: data.slug,
    description: data.description || null,
    pricePaise: Math.round(data.price * 100),
    originalPricePaise: Math.round(data.originalPrice * 100),
    accessDays: data.accessDays ?? null,
    videoHours: data.videoHours,
    courseDurationDays: data.courseDurationDays,
    features: data.features,
    isActive: data.isActive,
    publishStart: data.publishStart,
    publishEnd: data.publishEnd,
    sortOrder: data.sortOrder,
    updatedAt: new Date(),
  };

  return db.transaction(async (tx) => {
    let pkgId = id;
    if (pkgId) {
      const [row] = await tx
        .update(packages)
        .set(values)
        .where(and(eq(packages.id, pkgId), eq(packages.tenantId, tenantId)))
        .returning({ id: packages.id });
      if (!row) throw new HttpError(404, "Package not found.");
      await tx.delete(packageCourses).where(eq(packageCourses.packageId, pkgId));
    } else {
      const [row] = await tx.insert(packages).values({ ...values, tenantId }).returning({ id: packages.id });
      pkgId = row.id;
    }
    await tx.insert(packageCourses).values({ packageId: pkgId!, courseId: data.courseId });
    return pkgId;
  });
}

const verifySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

type RzpOrder = { id: string; amount: number; currency: string; status: string };
type RzpPayment = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  amount_refunded?: number;
  refund_status?: string | null;
  error_description?: string | null;
};

/**
 * Takes access away after a full refund. A course stays open only if another paid order still covers it;
 * progress is kept (the enrollment is expired, not deleted), so buying again restores everything.
 */
async function refundOrder(order: typeof orders.$inferSelect) {
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(orders)
      .set({ status: "refunded", updatedAt: new Date() })
      .where(and(eq(orders.id, order.id), eq(orders.status, "paid")))
      .returning({ id: orders.id });
    if (!done) return false; // already refunded, or never paid

    const links = await tx.select({ courseId: packageCourses.courseId }).from(packageCourses).where(eq(packageCourses.packageId, order.packageId));
    for (const { courseId } of links) {
      // Other paid orders by this buyer that include the same course.
      const [cover] = await tx
        .select({
          lifetime: sql<boolean>`bool_or(${orders.accessExpiresAt} is null)`,
          latest: sql<Date | null>`max(${orders.accessExpiresAt})`,
        })
        .from(orders)
        .innerJoin(packageCourses, eq(packageCourses.packageId, orders.packageId))
        .where(and(eq(orders.userId, order.userId), eq(orders.status, "paid"), eq(packageCourses.courseId, courseId)));
      const stillCovered = cover?.lifetime || (cover?.latest && new Date(cover.latest) > new Date());
      await tx
        .update(enrollments)
        .set({ accessExpiresAt: stillCovered ? (cover!.lifetime ? null : new Date(cover!.latest!)) : sql`now()` })
        .where(and(eq(enrollments.userId, order.userId), eq(enrollments.courseId, courseId)));
    }
    return true;
  });
}

/** Handles one signed Razorpay webhook event. Every branch is safe to repeat: Razorpay retries until it gets a 2xx. */
async function handleWebhookEvent(event: string, payload: any): Promise<string> {
  const payment: RzpPayment | undefined = payload?.payment?.entity;
  if (!payment?.order_id) return "ignored: no payment";
  const [order] = await db.select().from(orders).where(eq(orders.razorpayOrderId, payment.order_id));
  if (!order) return "ignored: order not from this LMS";
  if (payment.amount !== order.amountPaise || payment.currency !== order.currency) {
    console.error(`Razorpay webhook ${event}: amount mismatch on order ${order.id}`);
    return "ignored: amount mismatch";
  }

  switch (event) {
    case "payment.authorized": {
      // Only reached when the buyer left before /verify ran and auto-capture is off.
      if (order.status === "paid") return "already paid";
      let p = payment;
      try {
        p = await razorpay<RzpPayment>("POST", `/payments/${encodeURIComponent(payment.id)}/capture`, { amount: order.amountPaise, currency: order.currency });
      } catch {
        p = await razorpay<RzpPayment>("GET", `/payments/${encodeURIComponent(payment.id)}`); // may already be captured
      }
      if (p.status !== "captured") return `not captured (${p.status})`;
      return (await fulfilOrder(order.id, p)) ? "paid" : "already paid";
    }
    case "payment.captured":
    case "order.paid":
      return (await fulfilOrder(order.id, payment)) ? "paid" : "already paid";
    case "payment.failed":
      await db
        .update(orders)
        .set({ status: "failed", failureReason: payment.error_description || "Payment failed", updatedAt: new Date() })
        .where(and(eq(orders.id, order.id), inArray(orders.status, ["created", "failed"])));
      return "failed";
    case "refund.processed": {
      const fullyRefunded = payment.refund_status === "full" || (payment.amount_refunded ?? 0) >= payment.amount;
      if (!fullyRefunded) return "partial refund: access kept";
      return (await refundOrder(order)) ? "refunded" : "already refunded";
    }
    default:
      return "ignored: event not used";
  }
}

/** Marks the order paid and unlocks its courses. Safe to call twice: only the first call does the work. */
async function fulfilOrder(orderId: number, payment: RzpPayment) {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .update(orders)
      .set({ status: "paid", razorpayPaymentId: payment.id, paymentMethod: payment.method ?? null, failureReason: null, paidAt: new Date(), updatedAt: new Date() })
      .where(and(eq(orders.id, orderId), ne(orders.status, "paid")))
      .returning();
    if (!order) return false; // already fulfilled

    // The buyer's earlier unpaid attempts (cancelled / failed / abandoned) for this same package are removed,
    // so the Transactions list shows only the one completed purchase. Paid and refunded orders are never touched.
    await tx
      .delete(orders)
      .where(
        and(
          eq(orders.userId, order.userId),
          eq(orders.packageId, order.packageId),
          ne(orders.id, order.id),
          inArray(orders.status, ["created", "failed"]),
        ),
      );

    const [pkg] = await tx.select().from(packages).where(eq(packages.id, order.packageId));
    const expiresAt = pkg?.accessDays ? new Date(Date.now() + pkg.accessDays * 86_400_000) : null;
    if (expiresAt) {
      await tx.update(orders).set({ accessExpiresAt: expiresAt }).where(eq(orders.id, order.id));
    }
    const links = await tx.select({ courseId: packageCourses.courseId }).from(packageCourses).where(eq(packageCourses.packageId, order.packageId));
    if (links.length) {
      // Existing enrollment (progress kept): lifetime access stays lifetime; otherwise the later expiry wins.
      await tx
        .insert(enrollments)
        .values(links.map((l) => ({ userId: order.userId, courseId: l.courseId, accessExpiresAt: expiresAt })))
        .onConflictDoUpdate({
          target: [enrollments.userId, enrollments.courseId],
          set: {
            accessExpiresAt: sql`case
              when ${enrollments.accessExpiresAt} is null or excluded.access_expires_at is null then null
              else greatest(${enrollments.accessExpiresAt}, excluded.access_expires_at) end`,
          },
        });
    }
    return true;
  });
}

/**
 * Lets the landing page (another domain, e.g. on Hostinger) read the public package list for its pop-up.
 * Only origins listed in CHECKOUT_ALLOWED_ORIGINS, only these read-only routes, and never with cookies.
 */
const allowedOrigins = new Set(
  (process.env.CHECKOUT_ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);
function allowLandingPage(req: Request, res: Response, next: () => void) {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET");
  }
  next();
}

export function registerPaymentRoutes(app: Express) {
  app.use("/api/checkout/packages", allowLandingPage); // also covers /:slug

  /** Public: packages for the landing page pop-up. */
  app.get(
    "/api/checkout/packages",
    wrap(async (_req, res) => {
      const rows = await db.select().from(packages).where(eq(packages.tenantId, CHECKOUT_TENANT_ID)).orderBy(asc(packages.sortOrder), asc(packages.id));
      const onSale = rows.filter((p) => isOnSale(p));
      const result = await Promise.all(onSale.map(async (p) => publicPackage(p, await getPackageCourses(p.id))));
      res.json(result);
    }),
  );

  /** Public: one package for the checkout page. */
  app.get(
    "/api/checkout/packages/:slug",
    wrap(async (req, res) => {
      const pkg = await getPackageBySlug(req.params.slug);
      if (!pkg) throw new HttpError(404, "This package doesn't exist.");
      res.json(publicPackage(pkg, await getPackageCourses(pkg.id)));
    }),
  );

  const emailTaken = async (email: string) => {
    const [row] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.tenantId, CHECKOUT_TENANT_ID), or(eq(users.username, email), sql`lower(${users.email}) = ${email}`)))
      .limit(1);
    return !!row;
  };

  /** Step 1 of sign-up: emails a one-time link that proves the buyer owns the address. */
  app.post(
    "/api/checkout/email-link",
    wrap(async (req, res) => {
      if (req.isAuthenticated()) throw new HttpError(400, "You're already logged in.");
      const { email, slug } = emailLinkSchema.parse(req.body);
      if (tooManyFromIp(req.ip ?? "unknown")) throw new HttpError(429, "Too many requests. Please try again in a few minutes.");
      if (await emailTaken(email)) throw new HttpError(409, "An account with this email already exists. Please log in instead.");

      const since = new Date(Date.now() - 15 * 60_000);
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(emailVerifications)
        .where(and(eq(emailVerifications.email, email), gte(emailVerifications.createdAt, since)));
      if (n >= LINK_MAX_PER_EMAIL) throw new HttpError(429, "A link was already sent. Please check your inbox and spam folder, or try again in a few minutes.");

      const base = appBaseUrl(req);
      const pkg = await getPackageBySlug(slug);
      if (!pkg) throw new HttpError(404, "This package doesn't exist.");
      const token = randomBytes(32).toString("base64url");
      const now = new Date();
      await db.insert(emailVerifications).values({
        email,
        tokenHash: hashToken(token),
        createdAt: now,
        expiresAt: new Date(now.getTime() + LINK_MINUTES * 60_000),
      });
      const link = `${base}/checkout/${slug}?verify=${token}`;
      try {
        await sendMail({ to: email, ...verificationEmail(link, pkg?.name ?? null, LINK_MINUTES) });
      } catch (err) {
        if (err instanceof MailNotConfiguredError) throw new HttpError(503, "Email sign-up isn't set up yet. Please try again later.");
        console.error("Could not send verification email:", err instanceof Error ? err.message : err);
        throw new HttpError(502, "We couldn't send the email. Please try again in a moment.");
      }
      res.json({ sent: true });
    }),
  );

  /** Step 2: the page asks whether the link in the URL is still valid. Does NOT use it up. */
  app.get(
    "/api/checkout/email-link/:token",
    wrap(async (req, res) => {
      const [row] = await db
        .select({ email: emailVerifications.email })
        .from(emailVerifications)
        .where(
          and(
            eq(emailVerifications.tokenHash, hashToken(req.params.token)),
            isNull(emailVerifications.usedAt),
            gt(emailVerifications.expiresAt, new Date()),
          ),
        );
      if (!row) throw new HttpError(410, LINK_INVALID);
      res.json({ email: row.email });
    }),
  );

  /** Step 3: creates the student account. The email comes from the link, never from the browser. */
  app.post(
    "/api/checkout/register",
    wrap(async (req, res) => {
      if (req.isAuthenticated()) throw new HttpError(400, "You're already logged in.");
      const body = registerSchema.parse(req.body);
      const [used] = await db
        .update(emailVerifications)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(emailVerifications.tokenHash, hashToken(body.token)),
            isNull(emailVerifications.usedAt),
            gt(emailVerifications.expiresAt, new Date()),
          ),
        )
        .returning({ email: emailVerifications.email });
      if (!used) throw new HttpError(410, LINK_INVALID);
      const data = { ...body, email: used.email };
      if (await emailTaken(data.email)) {
        throw new HttpError(409, "An account with this email already exists. Please log in instead.");
      }
      const user = await storage.createUser({
        username: data.email,
        password: await hashPassword(data.password),
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        mobileNumber: data.mobileNumber.replace(/^(\+?91)/, ""),
        gender: data.gender,
        dateOfBirth: data.dateOfBirth,
        educationLevel: data.educationLevel,
        schoolCollege: data.schoolCollege,
        yearOfStudy: data.yearOfStudy,
        role: "student",
        tenantId: CHECKOUT_TENANT_ID,
      });
      const { password: _p, plainPassword: _pp, ...safeUser } = user;
      await new Promise<void>((resolve, reject) => req.login(user, (err) => (err ? reject(err) : resolve())));
      res.status(201).json(safeUser);
    }),
  );

  /** Creates a Razorpay order at the package's current price. */
  app.post(
    "/api/checkout/orders",
    wrap(async (req, res) => {
      const user = requireUser(req);
      const { slug, userId: shownUserId } = z.object({ slug: z.string().min(1), userId: z.number().int().optional() }).parse(req.body);
      // Packages are bought by students only (the page already says so; this stops it being bypassed).
      if (user.role !== "student") throw new HttpError(403, "Packages can only be bought with a student account. Please log out and sign in as the student.");
      // The page tells us which account it is showing. If the login changed meanwhile (another tab, another
      // person on the same browser), refuse rather than record the payment against a different account.
      if (shownUserId !== undefined && shownUserId !== user.id) {
        throw new HttpError(409, "Your login changed in another tab. Please refresh this page and check the account shown before paying.");
      }
      const pkg = await getPackageBySlug(slug);
      if (!pkg || !isOnSale(pkg)) throw new HttpError(404, "This package isn't available right now.");
      if (user.tenantId !== pkg.tenantId) throw new HttpError(403, "This account can't buy this package.");

      const [active] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.userId, user.id),
            eq(orders.packageId, pkg.id),
            eq(orders.status, "paid"),
            sql`(${orders.accessExpiresAt} is null or ${orders.accessExpiresAt} > now())`,
          ),
        );
      if (active) throw new HttpError(409, "You already have access to this package.");

      const rzpOrder = await razorpay<RzpOrder>("POST", "/orders", {
        amount: pkg.pricePaise,
        currency: pkg.currency,
        receipt: `p${pkg.id}-u${user.id}-${Date.now()}`.slice(0, 40),
        notes: { package: pkg.slug, user_id: String(user.id) },
      });

      const [order] = await db
        .insert(orders)
        .values({
          tenantId: pkg.tenantId,
          userId: user.id,
          packageId: pkg.id,
          packageName: pkg.name,
          amountPaise: pkg.pricePaise,
          currency: pkg.currency,
          razorpayOrderId: rzpOrder.id,
        })
        .returning();

      res.status(201).json({
        orderId: order.id,
        razorpayOrderId: rzpOrder.id,
        keyId: razorpayKeys().keyId,
        amount: order.amountPaise,
        currency: order.currency,
        packageName: pkg.name,
        // Razorpay only accepts the prefilled number with its country code.
        prefill: {
          name: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          contact: /^[6-9]\d{9}$/.test(user.mobileNumber ?? "") ? `+91${user.mobileNumber}` : user.mobileNumber,
        },
      });
    }),
  );

  /** Confirms a payment: checks Razorpay's signature, then the payment itself, then unlocks the courses. */
  app.post(
    "/api/checkout/orders/verify",
    wrap(async (req, res) => {
      const user = requireUser(req);
      const body = verifySchema.parse(req.body);
      const [order] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.razorpayOrderId, body.razorpay_order_id), eq(orders.userId, user.id)));
      if (!order) throw new HttpError(404, "Order not found.");
      if (order.status === "paid") return res.json({ orderId: order.id, status: "paid" });

      const expected = createHmac("sha256", razorpayKeys().keySecret)
        .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
        .digest("hex");
      const given = Buffer.from(body.razorpay_signature);
      if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected))) {
        throw new HttpError(400, "We couldn't confirm this payment. If money was deducted, contact us.");
      }

      let payment = await razorpay<RzpPayment>("GET", `/payments/${encodeURIComponent(body.razorpay_payment_id)}`);
      if (payment.order_id !== order.razorpayOrderId || payment.amount !== order.amountPaise || payment.currency !== order.currency) {
        throw new HttpError(400, "Payment details don't match this order. Please contact us.");
      }
      if (payment.status === "authorized") {
        payment = await razorpay<RzpPayment>("POST", `/payments/${encodeURIComponent(payment.id)}/capture`, {
          amount: order.amountPaise,
          currency: order.currency,
        });
      }
      if (payment.status !== "captured") {
        throw new HttpError(400, "Payment isn't complete yet. If money was deducted, contact us.");
      }

      await fulfilOrder(order.id, payment);
      res.json({ orderId: order.id, status: "paid" });
    }),
  );

  /**
   * Razorpay → LMS server-to-server events. Covers a buyer closing the tab right after paying, and refunds
   * made in the Razorpay dashboard. Set it up in Dashboard → Settings → Webhooks with RAZORPAY_WEBHOOK_SECRET.
   */
  app.post("/api/payments/razorpay-webhook", async (req, res) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return res.status(503).json({ message: "Webhook not configured" });
    const raw: Buffer | undefined = (req as any).rawBody;
    const given = Buffer.from(String(req.headers["x-razorpay-signature"] || ""));
    const expected = Buffer.from(createHmac("sha256", secret).update(raw ?? "").digest("hex"));
    if (!raw || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return res.status(400).json({ message: "Invalid signature" });
    }
    try {
      const result = await handleWebhookEvent(String(req.body?.event || ""), req.body?.payload);
      console.log(`Razorpay webhook ${req.body?.event}: ${result}`);
      res.json({ ok: true, result });
    } catch (err) {
      console.error("Razorpay webhook failed:", err);
      res.status(500).json({ message: "Retry later" }); // Razorpay retries on non-2xx
    }
  });

  /** Records a failed attempt (shown to admins later). A retry on the same order can still succeed. */
  app.post(
    "/api/checkout/orders/failed",
    wrap(async (req, res) => {
      const user = requireUser(req);
      const body = z
        .object({ razorpay_order_id: z.string().min(1), reason: z.string().max(300).optional(), razorpay_payment_id: z.string().optional() })
        .parse(req.body);
      await db
        .update(orders)
        .set({ status: "failed", failureReason: body.reason ?? "Payment failed", updatedAt: new Date() })
        .where(and(eq(orders.razorpayOrderId, body.razorpay_order_id), eq(orders.userId, user.id), inArray(orders.status, ["created", "failed"])));
      res.json({ ok: true });
    }),
  );

  // ---------------------------------------------------------------- Admin

  /** All packages of the admin's tenant, with their courses and sales figures. */
  app.get(
    "/api/admin/packages",
    wrap(async (req, res) => {
      const admin = requireAdmin(req);
      const rows = await db.select().from(packages).where(eq(packages.tenantId, admin.tenantId)).orderBy(asc(packages.sortOrder), asc(packages.id));
      const links = rows.length
        ? await db.select().from(packageCourses).where(inArray(packageCourses.packageId, rows.map((p) => p.id)))
        : [];
      const sales = await db
        .select({
          packageId: orders.packageId,
          count: sql<number>`cast(count(*) as int)`,
          revenue: sql<number>`cast(coalesce(sum(${orders.amountPaise}), 0) as int)`,
        })
        .from(orders)
        .where(and(eq(orders.tenantId, admin.tenantId), eq(orders.status, "paid")))
        .groupBy(orders.packageId);
      res.json(
        rows.map((p) => {
          const s = sales.find((x) => x.packageId === p.id);
          return {
            id: p.id,
            name: p.name,
            slug: p.slug,
            description: p.description,
            price: p.pricePaise / 100,
            originalPrice: p.originalPricePaise ? p.originalPricePaise / 100 : null,
            accessDays: p.accessDays,
            videoHours: p.videoHours,
            courseDurationDays: p.courseDurationDays,
            features: p.features,
            isActive: p.isActive,
            publishStart: p.publishStart,
            publishEnd: p.publishEnd,
            sortOrder: p.sortOrder,
            onSale: isOnSale(p),
            courseId: links.find((l) => l.packageId === p.id)?.courseId ?? null,
            paidOrders: s?.count ?? 0,
            revenue: (s?.revenue ?? 0) / 100,
          };
        }),
      );
    }),
  );

  app.post(
    "/api/admin/packages",
    wrap(async (req, res) => {
      const admin = requireAdmin(req);
      res.status(201).json({ id: await savePackage(admin.tenantId, req.body) });
    }),
  );

  app.put(
    "/api/admin/packages/:id",
    wrap(async (req, res) => {
      const admin = requireAdmin(req);
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) throw new HttpError(400, "Invalid package.");
      res.json({ id: await savePackage(admin.tenantId, req.body, id) });
    }),
  );

  /** Orders of the admin's tenant, newest first, with the buyer's name and contact. */
  app.get(
    "/api/admin/orders",
    wrap(async (req, res) => {
      const admin = requireAdmin(req);
      const rows = await db
        .select({
          id: orders.id,
          status: orders.status,
          packageName: orders.packageName,
          amountPaise: orders.amountPaise,
          paymentMethod: orders.paymentMethod,
          razorpayPaymentId: orders.razorpayPaymentId,
          failureReason: orders.failureReason,
          accessExpiresAt: orders.accessExpiresAt,
          paidAt: orders.paidAt,
          createdAt: orders.createdAt,
          buyerId: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          mobileNumber: users.mobileNumber,
        })
        .from(orders)
        .innerJoin(users, eq(users.id, orders.userId))
        .where(eq(orders.tenantId, admin.tenantId))
        .orderBy(desc(orders.createdAt))
        .limit(1000);

      // Buyers who finished the checkout sign-up but never clicked Pay have no order. List them too, so the
      // admin can follow up. A used email link marks a checkout sign-up (and gives the date they registered).
      const signups = await db
        .select({
          buyerId: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          mobileNumber: users.mobileNumber,
          registeredAt: emailVerifications.usedAt,
        })
        .from(emailVerifications)
        .innerJoin(users, eq(users.username, emailVerifications.email))
        .where(
          and(
            eq(users.tenantId, admin.tenantId),
            eq(users.role, "student"),
            isNotNull(emailVerifications.usedAt),
            notExists(db.select({ id: orders.id }).from(orders).where(eq(orders.userId, users.id))),
          ),
        )
        .orderBy(desc(emailVerifications.usedAt))
        .limit(1000);
      const unpaid = Array.from(new Map(signups.map((s) => [s.buyerId, s])).values()).map(({ registeredAt, ...u }) => ({
        ...u,
        id: -u.buyerId, // not an order; negative so it never clashes with an order id
        status: "registered",
        packageName: "",
        amount: 0,
        paymentMethod: null,
        razorpayPaymentId: null,
        failureReason: null,
        accessExpiresAt: null,
        paidAt: null,
        createdAt: registeredAt!,
      }));

      const paidRows = rows.map(({ amountPaise, ...o }) => ({ ...o, amount: amountPaise / 100 }));
      res.json([...paidRows, ...unpaid].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)));
    }),
  );

  /**
   * The student's time-limited courses: when access ends, whether it already ended, and which package
   * renews it (the one they bought, if still on sale, else any package on sale with that course).
   * Courses with lifetime access are left out: there is nothing to show or renew.
   */
  app.get(
    "/api/checkout/my-access",
    wrap(async (req, res) => {
      const user = requireUser(req);
      const rows = await db
        .select({
          courseId: enrollments.courseId,
          courseTitle: courses.title,
          accessExpiresAt: enrollments.accessExpiresAt,
          expired: sql<boolean>`${enrollments.accessExpiresAt} <= now()`,
        })
        .from(enrollments)
        .innerJoin(courses, eq(courses.id, enrollments.courseId))
        .where(and(eq(enrollments.userId, user.id), sql`${enrollments.accessExpiresAt} is not null`));
      if (!rows.length) return res.json([]);

      const courseIds = rows.map((r) => r.courseId);
      const offers = await db
        .select({ pkg: packages, courseId: packageCourses.courseId })
        .from(packageCourses)
        .innerJoin(packages, eq(packages.id, packageCourses.packageId))
        .where(and(eq(packages.tenantId, user.tenantId), inArray(packageCourses.courseId, courseIds)));
      const bought = await db
        .select({ packageId: orders.packageId })
        .from(orders)
        .where(and(eq(orders.userId, user.id), inArray(orders.status, ["paid", "refunded"])))
        .orderBy(desc(orders.id));

      res.json(
        rows.map((r) => {
          const onSale = offers.filter((o) => o.courseId === r.courseId && isOnSale(o.pkg));
          const preferred = onSale.find((o) => bought.some((b) => b.packageId === o.pkg.id)) ?? onSale[0];
          return { ...r, renewSlug: preferred?.pkg.slug ?? null };
        }),
      );
    }),
  );

  /** Order details for the success page. The WhatsApp link is only given for paid orders. */
  app.get(
    "/api/checkout/orders/:id",
    wrap(async (req, res) => {
      const user = requireUser(req);
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) throw new HttpError(400, "Invalid order.");
      const [order] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.userId, user.id)));
      if (!order) throw new HttpError(404, "Order not found.");
      const paid = order.status === "paid";
      res.json({
        id: order.id,
        status: order.status,
        packageName: order.packageName,
        amount: order.amountPaise / 100,
        currency: order.currency,
        paymentId: order.razorpayPaymentId,
        paidAt: order.paidAt,
        accessExpiresAt: order.accessExpiresAt,
        courses: paid ? await getPackageCourses(order.packageId) : [],
        whatsappLink: paid ? process.env.WHATSAPP_GROUP_LINK || null : null,
      });
    }),
  );
}
