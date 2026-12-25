CREATE TABLE `subtitle_wishes` (
	`job_item_id` integer NOT NULL,
	`language` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`reason` text,
	`tries` integer DEFAULT 0 NOT NULL,
	`next_at` integer,
	`saving_json` text,
	PRIMARY KEY(`job_item_id`, `language`),
	FOREIGN KEY (`job_item_id`) REFERENCES `job_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `subtitle_wishes_next_idx` ON `subtitle_wishes` (`next_at`);--> statement-breakpoint
ALTER TABLE `operations` ADD `digest` text;--> statement-breakpoint
ALTER TABLE `operations` ADD `along_json` text;