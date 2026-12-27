CREATE TABLE `library_episodes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title_id` integer NOT NULL,
	`season` integer NOT NULL,
	`episode` integer NOT NULL,
	`absolute` integer,
	`title` text,
	`air_date` text,
	`ignored` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`title_id`) REFERENCES `library_titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_episodes_title_se_uidx` ON `library_episodes` (`title_id`,`season`,`episode`);--> statement-breakpoint
CREATE INDEX `library_episodes_air_date_idx` ON `library_episodes` (`air_date`);--> statement-breakpoint
CREATE TABLE `library_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title_id` integer NOT NULL,
	`path` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`season` integer,
	`episode` integer,
	`episode_end` integer,
	`quality` text,
	`edition` text,
	`part` integer,
	`wrong_target` text,
	`job_item_id` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`title_id`) REFERENCES `library_titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_files_path_unique` ON `library_files` (`path`);--> statement-breakpoint
CREATE INDEX `library_files_title_idx` ON `library_files` (`title_id`);--> statement-breakpoint
CREATE TABLE `library_titles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`poster` text,
	`imdb_id` text,
	`tmdb_id` text,
	`tvdb_id` text,
	`order` text DEFAULT 'aired' NOT NULL,
	`seasons_as_entries` integer DEFAULT false NOT NULL,
	`root_folder` text NOT NULL,
	`ignored` integer DEFAULT false NOT NULL,
	`ignored_seasons_json` text DEFAULT '[]' NOT NULL,
	`episodes_refreshed_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_titles_provider_kind_ext_uidx` ON `library_titles` (`provider`,`kind`,`external_id`);--> statement-breakpoint
CREATE INDEX `library_titles_root_idx` ON `library_titles` (`root_folder`);--> statement-breakpoint
CREATE TABLE `quasarr_downloads` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`title_id` integer,
	`season` integer,
	`episode` integer,
	`state` text DEFAULT 'queued' NOT NULL,
	`stage` text,
	`progress_percent` real,
	`interaction_url` text,
	`output_path` text,
	`import_ready` integer DEFAULT false NOT NULL,
	`imported_job_id` integer,
	`error` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`title_id`) REFERENCES `library_titles`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`imported_job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `quasarr_downloads_state_idx` ON `quasarr_downloads` (`state`);