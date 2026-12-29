CREATE TABLE `conversions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_id` integer NOT NULL,
	`path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime` integer NOT NULL,
	`format` text NOT NULL,
	`quality` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`progress` real DEFAULT 0 NOT NULL,
	`reason` text,
	`new_size` integer,
	`step_json` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `conversions_state_idx` ON `conversions` (`state`);--> statement-breakpoint
CREATE TABLE `encode_speeds` (
	`format` text NOT NULL,
	`quality` text NOT NULL,
	`resolution` integer NOT NULL,
	`pixels_per_second` real NOT NULL,
	`source` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`format`, `quality`, `resolution`)
);
