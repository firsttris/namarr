CREATE TABLE `imdb_ratings` (
	`imdb_id` text PRIMARY KEY NOT NULL,
	`rating` real,
	`votes` integer
);
--> statement-breakpoint
CREATE TABLE `library_choices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`external_id` text NOT NULL,
	`season` integer NOT NULL,
	`choice` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_choices_unit_uidx` ON `library_choices` (`provider`,`kind`,`external_id`,`season`);--> statement-breakpoint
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
ALTER TABLE `library_titles` ADD `genres_json` text;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `overview` text;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `info_at` integer;--> statement-breakpoint
ALTER TABLE `operations` ADD `restore_json` text;