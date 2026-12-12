CREATE TABLE `ga4_attempts` (
	`site_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`state_hash` text NOT NULL,
	`verifier_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`claimed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ga4_attempts_state_hash_unique` ON `ga4_attempts` (`state_hash`);--> statement-breakpoint
CREATE TABLE `ga4_connections` (
	`site_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`ciphertext` text,
	`refresh_lease_until` integer DEFAULT 0 NOT NULL,
	`property_id` text,
	`property_name` text,
	`selection_id` text,
	`linked_at` integer,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
