CREATE TABLE `measurement_conversions` (
	`site_id` text NOT NULL,
	`revision` integer NOT NULL,
	`day` text NOT NULL,
	`event` text NOT NULL,
	`count` integer NOT NULL,
	PRIMARY KEY(`site_id`, `revision`, `day`, `event`),
	FOREIGN KEY (`site_id`,`revision`) REFERENCES `measurement_revisions`(`site_id`,`revision`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `measurement_conversions_by_day_idx` ON `measurement_conversions` (`day`);--> statement-breakpoint
CREATE TABLE `measurement_sessions` (
	`site_id` text NOT NULL,
	`revision` integer NOT NULL,
	`browser` text NOT NULL,
	`started_at` integer NOT NULL,
	`day` text NOT NULL,
	`last_activity` integer NOT NULL,
	`last_sample` integer DEFAULT 0 NOT NULL,
	`entrance` text NOT NULL,
	`source` text NOT NULL,
	`device` text NOT NULL,
	`family` text NOT NULL,
	`pageviews` integer NOT NULL,
	`is_returning` integer NOT NULL,
	`active_seconds` integer DEFAULT 0 NOT NULL,
	`converted` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`site_id`, `revision`, `browser`, `started_at`),
	FOREIGN KEY (`site_id`,`revision`) REFERENCES `measurement_revisions`(`site_id`,`revision`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `measurement_sessions_by_site_day_idx` ON `measurement_sessions` (`site_id`,`revision`,`day`);--> statement-breakpoint
CREATE INDEX `measurement_sessions_by_day_idx` ON `measurement_sessions` (`day`);