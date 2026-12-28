CREATE TABLE `library_keeps` (
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`external_id` text NOT NULL,
	`season` integer NOT NULL,
	`title` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`provider`, `kind`, `external_id`, `season`)
);
--> statement-breakpoint
ALTER TABLE `operations` ADD `restore_json` text;--> statement-breakpoint
CREATE INDEX `operations_action_idx` ON `operations` (`action`);