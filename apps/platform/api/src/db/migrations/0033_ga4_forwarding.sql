CREATE TABLE `ga4_forwarding` (
	`site_id` text PRIMARY KEY NOT NULL,
	`measurement_id` text NOT NULL,
	`api_secret` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
