CREATE TABLE `auth_users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`role` text DEFAULT 'candidate' NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`email_verified_at` integer,
	`google_sub` text,
	`last_login_at` integer,
	`onboarded_at` integer,
	`image` text,
	`candidate_name` text DEFAULT '' NOT NULL,
	`candidate_phone` text DEFAULT '' NOT NULL,
	`candidate_photo` text DEFAULT '' NOT NULL,
	`company_name` text DEFAULT '' NOT NULL,
	`company_phone` text DEFAULT '' NOT NULL,
	`company_contact` text DEFAULT '' NOT NULL,
	`company_description` text,
	`company_logo` text DEFAULT '' NOT NULL,
	`subscribe` integer DEFAULT 0 NOT NULL,
	`subscribe_partners` integer DEFAULT 0 NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_users_email_unique` ON `auth_users` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `auth_users_google_sub_unique` ON `auth_users` (`google_sub`);--> statement-breakpoint
CREATE TABLE `categories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`slug` text,
	`last_mod` text,
	`description` text DEFAULT '' NOT NULL,
	`page_text` text DEFAULT '' NOT NULL,
	`meta_title` text DEFAULT '' NOT NULL,
	`icon` text DEFAULT 'fa-check-circle' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`coverage_state` text DEFAULT '' NOT NULL,
	`inspection_url` text DEFAULT '' NOT NULL,
	`crawled_at` integer,
	`bing_crawled_at` integer,
	`submitted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_slug_unique` ON `categories` (`slug`);--> statement-breakpoint
CREATE TABLE `contracts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`title` text NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `countries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	`code` text NOT NULL,
	`weight` integer DEFAULT 100 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `country_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`countries` text NOT NULL,
	`weight` integer DEFAULT 100 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `job_logos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`external_company_id` integer NOT NULL,
	`company_logo` text NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `job_removals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`category_id` integer DEFAULT 0 NOT NULL,
	`position` text DEFAULT '' NOT NULL,
	`expired_at` integer,
	`indexed` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer DEFAULT 1 NOT NULL,
	`category_id` integer NOT NULL,
	`country_id` integer NOT NULL,
	`country_groups` text DEFAULT '' NOT NULL,
	`url` text DEFAULT '' NOT NULL,
	`position` text NOT NULL,
	`company_name` text NOT NULL,
	`company_logo` text DEFAULT '' NOT NULL,
	`salary_min` real DEFAULT 0 NOT NULL,
	`salary_max` real DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`salary_period` text DEFAULT 'hour' NOT NULL,
	`published` integer NOT NULL,
	`expires` integer,
	`skills` text DEFAULT '' NOT NULL,
	`description` text NOT NULL,
	`apply_text` text NOT NULL,
	`contract_code` text DEFAULT 'full_time' NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`google_crawled` integer DEFAULT 0 NOT NULL,
	`google_crawled_at` integer,
	`bing_crawled` integer DEFAULT 0 NOT NULL,
	`bing_crawled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_status_published` ON `jobs` (`status`,`published`);--> statement-breakpoint
CREATE INDEX `jobs_category` ON `jobs` (`category_id`,`status`);--> statement-breakpoint
CREATE INDEX `jobs_user` ON `jobs` (`user_id`);--> statement-breakpoint
CREATE INDEX `jobs_expires` ON `jobs` (`expires`);--> statement-breakpoint
CREATE TABLE `login_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`next_path` text,
	`ip_hash` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
CREATE INDEX `login_tokens_email` ON `login_tokens` (`email`,`created_at`);--> statement-breakpoint
CREATE INDEX `login_tokens_ip` ON `login_tokens` (`ip_hash`,`created_at`);--> statement-breakpoint
CREATE TABLE `resumes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer DEFAULT 1 NOT NULL,
	`category_id` integer NOT NULL,
	`country_id` integer NOT NULL,
	`position` text NOT NULL,
	`salary_min` real DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`salary_period` text DEFAULT 'hour' NOT NULL,
	`description` text NOT NULL,
	`skills` text DEFAULT '' NOT NULL,
	`contract_code` text DEFAULT 'full_time' NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `resumes_user` ON `resumes` (`user_id`);--> statement-breakpoint
CREATE INDEX `resumes_status_updated` ON `resumes` (`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id_hash` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`);