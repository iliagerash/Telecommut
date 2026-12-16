import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const authUsers = sqliteTable(
  "auth_users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull().default("candidate"),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
    emailVerifiedAt: integer("email_verified_at", { mode: "timestamp" }),
    googleSub: text("google_sub"),
    lastLoginAt: integer("last_login_at", { mode: "timestamp" }),
    /** Set when the welcome step (role choice) is done; null for a brand-new account. */
    onboardedAt: integer("onboarded_at", { mode: "timestamp" }),
    image: text("image"),
    candidateName: text("candidate_name").notNull().default(""),
    candidatePhone: text("candidate_phone").notNull().default(""),
    candidatePhoto: text("candidate_photo").notNull().default(""),
    companyName: text("company_name").notNull().default(""),
    companyPhone: text("company_phone").notNull().default(""),
    companyContact: text("company_contact").notNull().default(""),
    companyDescription: text("company_description"),
    companyLogo: text("company_logo").notNull().default(""),
    subscribe: integer("subscribe").notNull().default(0),
    subscribePartners: integer("subscribe_partners").notNull().default(0),
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    /** Set by an admin: sign-in is refused and the resumes are hidden (0004_banned.sql). */
    bannedAt: integer("banned_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    uniqueIndex("auth_users_email_unique").on(table.email),
    uniqueIndex("auth_users_google_sub_unique").on(table.googleSub),
  ],
);

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  slug: text("slug"),
  lastMod: text("last_mod"),
  description: text("description").notNull().default(""),
  pageText: text("page_text").notNull().default(""),
  metaTitle: text("meta_title").notNull().default(""),
  icon: text("icon").notNull().default("fa-check-circle"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  coverageState: text("coverage_state").notNull().default(""),
  inspectionUrl: text("inspection_url").notNull().default(""),
  crawledAt: integer("crawled_at", { mode: "timestamp" }),
  bingCrawledAt: integer("bing_crawled_at", { mode: "timestamp" }),
  submittedAt: integer("submitted_at", { mode: "timestamp" }),
}, (table) => [
  uniqueIndex("categories_slug_unique").on(table.slug),
]);

export const countries = sqliteTable("countries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  currency: text("currency").notNull(),
  code: text("code").notNull(),
  weight: integer("weight").notNull().default(100),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const countryGroups = sqliteTable("country_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  countries: text("countries").notNull(),
  weight: integer("weight").notNull().default(100),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
});

export const contracts = sqliteTable("contracts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  title: text("title").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
}, (table) => [
  // jobs.contract_code joins on it (migration 0005, D1_OPTIMIZATION_PLAN.md step 7 item 8).
  index("contracts_code").on(table.code),
]);

/** Counts cached until the job pages are next purged (lib/count-cache.ts; migration 0005). */
export const countCache = sqliteTable("count_cache", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const jobs = sqliteTable("jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().default(1),
  categoryId: integer("category_id").notNull(),
  countryId: integer("country_id").notNull(),
  countryGroups: text("country_groups").notNull().default(""),
  url: text("url").notNull().default(""),
  position: text("position").notNull(),
  companyName: text("company_name").notNull(),
  companyLogo: text("company_logo").notNull().default(""),
  salaryMin: real("salary_min").notNull().default(0),
  salaryMax: real("salary_max").notNull().default(0),
  currency: text("currency").notNull().default("USD"),
  salaryPeriod: text("salary_period").notNull().default("hour"),
  published: integer("published", { mode: "timestamp" }).notNull(),
  expires: integer("expires", { mode: "timestamp" }),
  skills: text("skills").notNull().default(""),
  description: text("description").notNull(),
  applyText: text("apply_text").notNull(),
  contractCode: text("contract_code").notNull().default("full_time"),
  status: integer("status").notNull().default(1),
  googleCrawled: integer("google_crawled").notNull().default(0),
  googleCrawledAt: integer("google_crawled_at", { mode: "timestamp" }),
  bingCrawled: integer("bing_crawled").notNull().default(0),
  bingCrawledAt: integer("bing_crawled_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
}, (table) => [
  index("jobs_status_published").on(table.status, table.published),
  index("jobs_category").on(table.categoryId, table.status),
  index("jobs_user").on(table.userId),
  index("jobs_expires").on(table.expires),
]);

export const resumes = sqliteTable("resumes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().default(1),
  categoryId: integer("category_id").notNull(),
  countryId: integer("country_id").notNull(),
  position: text("position").notNull(),
  salaryMin: real("salary_min").notNull().default(0),
  currency: text("currency").notNull().default("USD"),
  salaryPeriod: text("salary_period").notNull().default("hour"),
  description: text("description").notNull(),
  skills: text("skills").notNull().default(""),
  contractCode: text("contract_code").notNull().default("full_time"),
  status: integer("status").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
}, (table) => [
  index("resumes_user").on(table.userId),
  index("resumes_status_updated").on(table.status, table.updatedAt),
]);

export const jobRemovals = sqliteTable("job_removals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  categoryId: integer("category_id").notNull().default(0),
  position: text("position").notNull().default(""),
  expiredAt: integer("expired_at", { mode: "timestamp" }),
  indexed: integer("indexed").notNull().default(0),
});

export const jobLogos = sqliteTable("job_logos", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  externalCompanyId: integer("external_company_id").notNull(),
  companyLogo: text("company_logo").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
});

/** Cookie sessions: only the SHA-256 of the token is stored. */
export const sessions = sqliteTable(
  "sessions",
  {
    idHash: text("id_hash").primaryKey(),
    userId: integer("user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [index("sessions_user").on(table.userId)],
);

/** Magic links: valid 15 minutes, usable once; only the token's hash is stored. */
export const loginTokens = sqliteTable(
  "login_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    email: text("email").notNull(),
    nextPath: text("next_path"),
    ipHash: text("ip_hash"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp" }),
  },
  (table) => [index("login_tokens_email").on(table.email, table.createdAt), index("login_tokens_ip").on(table.ipHash, table.createdAt)],
);
