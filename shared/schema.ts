import { pgTable, text, serial, integer, real, boolean, timestamp, jsonb, date, time, index, uniqueIndex, json } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const examTypeSchema = z.enum(["theory", "mcq"]);
export type ExamType = z.infer<typeof examTypeSchema>;

// Tenant model
export const tenants = pgTable("tenants", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  subdomain: text("subdomain").notNull().unique(),
  // Token-based theme config: stores full ThemeTokenOverrides JSON for this tenant
  themeConfig: jsonb("theme_config"),
  logoUrl: text("logo_url"),
});

export const insertTenantSchema = createInsertSchema(tenants).pick({
  name: true,
  subdomain: true,
});

export type InsertTenant = z.infer<typeof insertTenantSchema>;
export type Tenant = typeof tenants.$inferSelect;

// User model with role and tenant
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
  plainPassword: text("plain_password"), // ADDED THIS LINE
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  email: text("email").notNull(),
  mobileNumber: text("mobile_number").notNull(),
  gender: text("gender"),
  dateOfBirth: text("date_of_birth").notNull(),
  profilePhoto: text("profile_photo"),
  educationLevel: text("education_level").notNull(),
  schoolCollege: text("school_college").notNull(),
  yearOfStudy: text("year_of_study").notNull(),
  role: text("role").notNull().default("student"),
  tenantId: integer("tenant_id").notNull(),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
  plainPassword: true, // ADDED THIS LINE
  firstName: true,
  lastName: true,
  email: true,
  mobileNumber: true,
  gender: true,
  dateOfBirth: true,
  profilePhoto: true,
  educationLevel: true,
  schoolCollege: true,
  yearOfStudy: true,
  role: true,
  tenantId: true,
}).extend({
  // Make profilePhoto field accept both string and null
  profilePhoto: z.string().nullable().optional(),
  plainPassword: z.string().optional(), // ADDED THIS LINE
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

// Course model
export const courses = pgTable("courses", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(), // Rich text field
  category: text("category").notNull(),
  difficulty: text("difficulty").notNull(),
  duration: integer("duration").notNull(),
  moduleCount: integer("module_count").default(0), // Number of modules
  lessonCount: integer("lesson_count").default(0), // Total lessons/videos
  thumbnail: text("thumbnail"), // Course thumbnail/cover image
  instructorId: integer("instructor_id"), // Instructor ID if already in system
  isEnrollmentRequired: boolean("is_enrollment_required").default(true), // Free or enrollment required
  tenantId: integer("tenant_id").notNull(),
  createdBy: integer("created_by").notNull(),
});

export const insertCourseSchema = createInsertSchema(courses).pick({
  title: true,
  description: true,
  category: true,
  difficulty: true,
  duration: true,
  moduleCount: true,
  lessonCount: true,
  thumbnail: true,
  instructorId: true,
  isEnrollmentRequired: true,
  tenantId: true,
  createdBy: true,
}).extend({
  // Make these fields optional or nullable
  moduleCount: z.number().optional(),
  lessonCount: z.number().optional(),
  thumbnail: z.string().nullable().optional(),
  instructorId: z.number().nullable().optional(),
});

export type InsertCourse = z.infer<typeof insertCourseSchema>;
export type Course = typeof courses.$inferSelect;

// Course modules
export const modules = pgTable("modules", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"), // Optional module description
  courseId: integer("course_id").notNull(),
  order: integer("order").notNull(),
});

export const insertModuleSchema = createInsertSchema(modules).pick({
  title: true,
  description: true,
  courseId: true,
  order: true,
}).extend({
  description: z.string().nullable().optional(),
});

export type InsertModule = z.infer<typeof insertModuleSchema>;
export type Module = typeof modules.$inferSelect;

// Course lessons
export const lessons = pgTable("lessons", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  content: text("content").notNull(), // Content/URL/file path
  contentType: text("content_type").notNull(), // video, text, pdf, quiz
  moduleId: integer("module_id").notNull(),
  order: integer("order").notNull(),
  duration: integer("duration"), // Duration in minutes (for video content)
  isRequired: boolean("is_required").default(true), // Whether this lesson is required to complete the course
  quizData: jsonb("quiz_data"), // For quiz-type lessons, stores questions and answers
});

export const insertLessonSchema = createInsertSchema(lessons).pick({
  title: true,
  content: true,
  contentType: true,
  moduleId: true,
  order: true,
  duration: true,
  isRequired: true,
  quizData: true,
}).extend({
  duration: z.number().nullable().optional(),
  quizData: z.any().nullable().optional(),
});

export type InsertLesson = z.infer<typeof insertLessonSchema>;
export type Lesson = typeof lessons.$inferSelect;

// Enrollment model
export const enrollments = pgTable(
  "enrollments",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").notNull(),
    courseId: integer("course_id").notNull(),
    enrolledAt: timestamp("enrolled_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
    progress: integer("progress").notNull().default(0),
    /** Set when access comes from a paid package with a time limit; null = no expiry (e.g. admin-assigned). */
    accessExpiresAt: timestamp("access_expires_at"),
  },
  (table) => ({
    userCourseUnique: uniqueIndex("enrollments_user_course_uidx").on(
      table.userId,
      table.courseId
    ),
  })
);

export const insertEnrollmentSchema = createInsertSchema(enrollments).pick({
  userId: true,
  courseId: true,
});

export type InsertEnrollment = z.infer<typeof insertEnrollmentSchema>;
export type Enrollment = typeof enrollments.$inferSelect;

// Exam model
export const exams = pgTable("exams", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  courseId: integer("course_id").notNull(),
  tenantId: integer("tenant_id").notNull(),
  createdBy: integer("created_by").notNull(),
  acceptingResponses: boolean("accepting_responses").default(true), // Toggle for accepting responses
  /** Exam time limit in minutes (used by student timer). */
  duration: integer("duration").notNull().default(60),
  /** Optional batch tag for admin targeting; student access is by course enrollment. */
  batchId: integer("batch_id"),
  /** theory = written answers; mcq = auto-graded multiple choice */
  examType: text("exam_type").notNull().default("theory"),
});

export const insertExamSchema = createInsertSchema(exams)
  .pick({
    title: true,
    description: true,
    courseId: true,
    tenantId: true,
    createdBy: true,
    acceptingResponses: true,
    duration: true,
    batchId: true,
    examType: true,
  })
  .extend({
    acceptingResponses: z.boolean().optional().default(true),
    duration: z.coerce.number().int().min(1).max(600).optional().default(60),
    batchId: z.number().int().positive().nullable().optional(),
    examType: examTypeSchema.optional().default("theory"),
  });

export type InsertExam = z.infer<typeof insertExamSchema>;
export type Exam = typeof exams.$inferSelect;

// Question model - Updated for text-based assignment questions with image support
export const questions = pgTable("questions", {
  id: serial("id").primaryKey(),
  examId: integer("exam_id").notNull(),
  text: text("text").notNull(), // Question text
  order: integer("order").notNull(),
  /** Optional model / expected answer from question-bank PDF (for instructor reference). */
  modelAnswer: text("model_answer"),
  /** Optional image / diagram URL attached to this question. */
  imageUrl: text("image_url"),
  /** MCQ choice labels (student sees these; correctOption is admin-only). */
  options: jsonb("options"),
  correctOption: integer("correct_option"),
});

export const insertQuestionSchema = createInsertSchema(questions).pick({
  examId: true,
  text: true,
  order: true,
  modelAnswer: true,
  imageUrl: true,
  options: true,
  correctOption: true,
}).extend({
  modelAnswer: z.string().nullable().optional(),
  imageUrl: z.string().nullable().optional(),
  options: z.array(z.string()).nullable().optional(),
  correctOption: z.number().int().min(0).nullable().optional(),
});

export type InsertQuestion = z.infer<typeof insertQuestionSchema>;
export type Question = typeof questions.$inferSelect;

// Exam attempt model - Updated for text-based answers
export const examAttempts = pgTable("exam_attempts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  examId: integer("exam_id").notNull(),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
  answers: jsonb("answers"), // User's text answers (JSON object with question ID as key and text answer as value)
  feedback: text("feedback"), // Instructor feedback on the answers
  reviewedAt: timestamp("reviewed_at"), // When the instructor reviewed the answers
  score: integer("score"),
  maxScore: integer("max_score"),
});

export const insertExamAttemptSchema = createInsertSchema(examAttempts).pick({
  userId: true,
  examId: true,
});

export type InsertExamAttempt = z.infer<typeof insertExamAttemptSchema>;
export type ExamAttempt = typeof examAttempts.$inferSelect;

// Activity log model for tracking student engagement
export const activityLogs = pgTable("activity_logs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  activityType: text("activity_type").notNull(), // course_view, lesson_complete, exam_start, etc.
  resourceId: integer("resource_id").notNull(), // ID of the resource being accessed
  resourceType: text("resource_type").notNull(), // course, lesson, exam
  timestamp: timestamp("timestamp").notNull().defaultNow(),
  tenantId: integer("tenant_id").notNull(),
});

export const insertActivityLogSchema = createInsertSchema(activityLogs).pick({
  userId: true,
  activityType: true,
  resourceId: true,
  resourceType: true,
  tenantId: true,
});

export type InsertActivityLog = z.infer<typeof insertActivityLogSchema>;
export type ActivityLog = typeof activityLogs.$inferSelect;

// Lesson Progress model for tracking completed lessons
export const lessonProgress = pgTable("lesson_progress", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  lessonId: integer("lesson_id").notNull(),
  moduleId: integer("module_id").notNull(),
  courseId: integer("course_id").notNull(),
  completed: boolean("completed").notNull().default(true),
  completedAt: timestamp("completed_at").notNull().defaultNow(),
});

export const insertLessonProgressSchema = createInsertSchema(lessonProgress).pick({
  userId: true,
  lessonId: true,
  moduleId: true,
  courseId: true,
  completed: true,
});

export type InsertLessonProgress = z.infer<typeof insertLessonProgressSchema>;
export type LessonProgress = typeof lessonProgress.$inferSelect;

// Batch model for grouping students and assigning courses
export const batches = pgTable("batches", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  batchCode: text("batch_code").notNull().unique(),
  /** Primary course (first selected) — kept for backward compatibility. */
  courseId: integer("course_id").notNull(),
  trainerId: integer("trainer_id").notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date"),
  batchTime: text("batch_time").notNull(),
  tenantId: integer("tenant_id").notNull(),
  createdBy: integer("created_by").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  description: text("description"),
  maxStudents: integer("max_students"),
  isActive: boolean("is_active").notNull().default(true),
});

export const insertBatchSchema = createInsertSchema(batches).pick({
  name: true,
  batchCode: true,
  courseId: true,
  trainerId: true,
  startDate: true,
  endDate: true,
  batchTime: true,
  tenantId: true,
  createdBy: true,
  description: true,
  maxStudents: true,
  isActive: true,
}).extend({
  description: z.string().nullable().optional(),
  maxStudents: z.number().nullable().optional(),
  startDate: z.string().transform((str) => new Date(str)),
  endDate: z
    .string()
    .nullable()
    .optional()
    .transform((str) => (str ? new Date(str) : null)),
  isActive: z.boolean().optional().default(true),
  /** All selected course ids (single or multiple). Primary courseId should be courseIds[0]. */
  courseIds: z.array(z.number().int().positive()).min(1).optional(),
});

export type InsertBatch = z.infer<typeof insertBatchSchema>;
export type Batch = typeof batches.$inferSelect;

/** Many-to-many: a batch can teach one or more courses. */
export const batchCourses = pgTable("batch_courses", {
  id: serial("id").primaryKey(),
  batchId: integer("batch_id").notNull(),
  courseId: integer("course_id").notNull(),
});

export const insertBatchCourseSchema = createInsertSchema(batchCourses).pick({
  batchId: true,
  courseId: true,
});

export type InsertBatchCourse = z.infer<typeof insertBatchCourseSchema>;
export type BatchCourse = typeof batchCourses.$inferSelect;

// BatchEnrollment model for connecting students to batches
export const batchEnrollments = pgTable(
  "batch_enrollments",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull(),
    userId: integer("user_id").notNull(),
    enrolledAt: timestamp("enrolled_at").notNull().defaultNow(),
    enrolledBy: integer("enrolled_by").notNull(),
    status: text("status").notNull().default("active"), // active, completed, dropped
  },
  (table) => ({
    batchUserUnique: uniqueIndex("batch_enrollments_batch_user_uidx").on(
      table.batchId,
      table.userId
    ),
  })
);

export const insertBatchEnrollmentSchema = createInsertSchema(batchEnrollments).pick({
  batchId: true,
  userId: true,
  enrolledBy: true,
  status: true,
});

export type InsertBatchEnrollment = z.infer<typeof insertBatchEnrollmentSchema>;
export type BatchEnrollment = typeof batchEnrollments.$inferSelect;

// Theme Templates model — stores named preset/custom themes per tenant
export const themeTemplates = pgTable("theme_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tag: text("tag"),                         // Short descriptor e.g. "Corporate & trustworthy"
  tokenOverrides: jsonb("token_overrides").notNull(), // ThemeTokenOverrides JSON
  isPreset: boolean("is_preset").notNull().default(false), // Built-in presets vs custom
  tenantId: integer("tenant_id"),            // null = global preset, set = tenant-custom
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertThemeTemplateSchema = createInsertSchema(themeTemplates).pick({
  name: true,
  tag: true,
  tokenOverrides: true,
  isPreset: true,
  tenantId: true,
  createdBy: true,
}).extend({
  tag: z.string().nullable().optional(),
  isPreset: z.boolean().optional(),
  tenantId: z.number().nullable().optional(),
  createdBy: z.number().nullable().optional(),
  tokenOverrides: z.record(z.unknown()),
});

export type InsertThemeTemplate = z.infer<typeof insertThemeTemplateSchema>;
export type ThemeTemplate = typeof themeTemplates.$inferSelect;

// ---------------------------------------------------------------------------
// Packages & payments (Razorpay)
// ---------------------------------------------------------------------------

export const packageTierSchema = z.enum(["basic", "pro", "premium"]);
export type PackageTier = z.infer<typeof packageTierSchema>;

/** A sellable package. Prices are stored in paise (₹1 = 100 paise), as Razorpay expects. */
export const packages = pgTable(
  "packages",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    name: text("name").notNull(),
    /** URL-safe id used by the landing page pop-up, e.g. "sql-fundamentals". */
    slug: text("slug").notNull(),
    description: text("description"),
    tier: text("tier"), // basic | pro | premium (optional)
    pricePaise: integer("price_paise").notNull(), // offer price charged
    originalPricePaise: integer("original_price_paise"), // crossed-out price
    currency: text("currency").notNull().default("INR"),
    /** How long access lasts after payment; null = lifetime. */
    accessDays: integer("access_days"),
    /** Total hours of live/recorded video in the package (shown to buyers). */
    videoHours: real("video_hours"),
    /** Length of the course programme in days, e.g. a 45-day course (shown to buyers). */
    courseDurationDays: integer("course_duration_days"),
    features: jsonb("features").$type<string[]>().notNull().default([]),
    isActive: boolean("is_active").notNull().default(true),
    publishStart: timestamp("publish_start"),
    publishEnd: timestamp("publish_end"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    tenantSlugUnique: uniqueIndex("packages_tenant_slug_uidx").on(table.tenantId, table.slug),
  })
);

export const insertPackageSchema = createInsertSchema(packages)
  .pick({
    tenantId: true,
    name: true,
    slug: true,
    description: true,
    tier: true,
    pricePaise: true,
    originalPricePaise: true,
    currency: true,
    accessDays: true,
    features: true,
    isActive: true,
    publishStart: true,
    publishEnd: true,
    sortOrder: true,
  })
  .extend({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and dashes"),
    tier: packageTierSchema.nullable().optional(),
    pricePaise: z.number().int().positive(),
    originalPricePaise: z.number().int().positive().nullable().optional(),
    accessDays: z.number().int().positive().nullable().optional(),
    features: z.array(z.string()).optional(),
    courseIds: z.array(z.number().int().positive()).min(1).optional(),
  });

export type InsertPackage = z.infer<typeof insertPackageSchema>;
export type Package = typeof packages.$inferSelect;

/** Many-to-many: a package unlocks one or more courses. */
export const packageCourses = pgTable(
  "package_courses",
  {
    id: serial("id").primaryKey(),
    packageId: integer("package_id").notNull(),
    courseId: integer("course_id").notNull(),
  },
  (table) => ({
    packageCourseUnique: uniqueIndex("package_courses_package_course_uidx").on(
      table.packageId,
      table.courseId
    ),
  })
);

export const insertPackageCourseSchema = createInsertSchema(packageCourses).pick({
  packageId: true,
  courseId: true,
});

export type InsertPackageCourse = z.infer<typeof insertPackageCourseSchema>;
export type PackageCourse = typeof packageCourses.$inferSelect;

export const orderStatusSchema = z.enum(["created", "paid", "failed", "refunded"]);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

/**
 * One row per checkout attempt. Name and amount are copied from the package at
 * purchase time, so later price changes don't rewrite history.
 */
export const orders = pgTable(
  "orders",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    userId: integer("user_id").notNull(),
    packageId: integer("package_id").notNull(),
    packageName: text("package_name").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    currency: text("currency").notNull().default("INR"),
    status: text("status").notNull().default("created"), // created | paid | failed | refunded
    razorpayOrderId: text("razorpay_order_id").notNull(),
    razorpayPaymentId: text("razorpay_payment_id"),
    paymentMethod: text("payment_method"), // upi, card, netbanking, wallet...
    failureReason: text("failure_reason"),
    accessExpiresAt: timestamp("access_expires_at"), // null = lifetime
    paidAt: timestamp("paid_at"),
    emailSentAt: timestamp("email_sent_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    razorpayOrderUnique: uniqueIndex("orders_razorpay_order_uidx").on(table.razorpayOrderId),
    razorpayPaymentUnique: uniqueIndex("orders_razorpay_payment_uidx").on(table.razorpayPaymentId),
    userIdx: index("orders_user_idx").on(table.userId),
    tenantStatusIdx: index("orders_tenant_status_idx").on(table.tenantId, table.status),
  })
);

export const insertOrderSchema = createInsertSchema(orders)
  .pick({
    tenantId: true,
    userId: true,
    packageId: true,
    packageName: true,
    amountPaise: true,
    currency: true,
    status: true,
    razorpayOrderId: true,
  })
  .extend({
    status: orderStatusSchema.optional(),
  });

export type InsertOrder = z.infer<typeof insertOrderSchema>;
export type Order = typeof orders.$inferSelect;

/**
 * One-time email sign-in links for checkout sign-up. Only a SHA-256 hash of the token is stored,
 * so a database leak can't be used to verify an email. A link works once and expires.
 */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: serial("id").primaryKey(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex("email_verifications_token_uidx").on(table.tokenHash),
    emailIdx: index("email_verifications_email_idx").on(table.email, table.createdAt),
  })
);

// Session table for connect-pg-simple (keeps Drizzle Kit from dropping or renaming it)
export const session = pgTable("session", {
  sid: text("sid").primaryKey(),
  sess: json("sess").notNull(),
  expire: timestamp("expire", { precision: 6 }).notNull(),
}, (table) => {
  return {
    expireIdx: index("idx_session_expire").on(table.expire),
  };
});