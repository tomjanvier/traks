CREATE TABLE `measurement_browsers` (
	`site_id` text NOT NULL,
	`revision` integer NOT NULL,
	`day` text NOT NULL,
	`browser` text NOT NULL,
	PRIMARY KEY(`site_id`, `revision`, `day`, `browser`),
	FOREIGN KEY (`site_id`,`revision`) REFERENCES `measurement_revisions`(`site_id`,`revision`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `measurement_browsers_day_idx` ON `measurement_browsers` (`day`);--> statement-breakpoint
CREATE TABLE `measurement_revisions` (
	`site_id` text NOT NULL,
	`revision` integer NOT NULL,
	`mode` text NOT NULL,
	`rules` text NOT NULL,
	`changed_at` integer NOT NULL,
	PRIMARY KEY(`site_id`, `revision`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `measurement_views` (
	`site_id` text NOT NULL,
	`revision` integer NOT NULL,
	`day` text NOT NULL,
	`page` text NOT NULL,
	`views` integer NOT NULL,
	PRIMARY KEY(`site_id`, `revision`, `day`, `page`),
	FOREIGN KEY (`site_id`,`revision`) REFERENCES `measurement_revisions`(`site_id`,`revision`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `sites` ADD `measurement_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sites` ADD `legacy_measurement_until` integer;