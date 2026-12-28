CREATE TABLE `file_checksums` (
	`path` text PRIMARY KEY NOT NULL,
	`algorithm` text,
	`value` text,
	`size` integer DEFAULT 0 NOT NULL,
	`mtime` integer DEFAULT 0 NOT NULL,
	`inode` integer DEFAULT 0 NOT NULL,
	`first_at` integer,
	`checked_at` integer,
	`read_at` integer,
	`tried_at` integer,
	`untold` integer DEFAULT false NOT NULL,
	`gone_at` integer,
	`changed_at` integer,
	`state` text,
	`found_at` integer,
	`found_json` text,
	`partial_json` text
);
--> statement-breakpoint
CREATE INDEX `file_checksums_state_idx` ON `file_checksums` (`state`);--> statement-breakpoint
CREATE INDEX `file_checksums_tried_idx` ON `file_checksums` (`tried_at`);