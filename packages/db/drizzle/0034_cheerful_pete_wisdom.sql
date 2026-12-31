CREATE TABLE `heard_segments` (
	`size` integer NOT NULL,
	`mtime` integer NOT NULL,
	`intro_json` text,
	`credits_json` text,
	PRIMARY KEY(`size`, `mtime`)
);
--> statement-breakpoint
CREATE TABLE `introdb_segments` (
	`imdb_id` text NOT NULL,
	`season` integer NOT NULL,
	`episode` integer NOT NULL,
	`segment` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer
);
--> statement-breakpoint
CREATE INDEX `introdb_segments_imdb_idx` ON `introdb_segments` (`imdb_id`);