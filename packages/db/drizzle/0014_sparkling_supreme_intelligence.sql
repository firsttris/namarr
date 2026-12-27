CREATE TABLE `library_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`poster` text,
	`parts_json` text NOT NULL,
	`ignored` integer DEFAULT false NOT NULL,
	`refreshed_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `library_files` ADD `media_json` text;--> statement-breakpoint
ALTER TABLE `library_files` ADD `sidecars_json` text;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `runtime` integer;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `collection_id` text;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `details_refreshed_at` integer;