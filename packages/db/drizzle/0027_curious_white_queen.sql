CREATE TABLE `library_albums` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`aliases_json` text DEFAULT '[]' NOT NULL,
	`root_folder` text NOT NULL,
	`folders_json` text DEFAULT '[]' NOT NULL,
	`title` text NOT NULL,
	`artist` text,
	`year` integer,
	`compilation` integer DEFAULT false NOT NULL,
	`release_id` text,
	`release_json` text,
	`sure` integer DEFAULT false NOT NULL,
	`manual` integer DEFAULT false NOT NULL,
	`looked_up` text,
	`ignored` integer DEFAULT false NOT NULL,
	`songs` integer DEFAULT 0 NOT NULL,
	`total` integer,
	`missing` integer DEFAULT 0 NOT NULL,
	`duplicates` integer DEFAULT 0 NOT NULL,
	`wrong_names` integer DEFAULT 0 NOT NULL,
	`tags_missing` integer DEFAULT 0 NOT NULL,
	`damaged` integer DEFAULT 0 NOT NULL,
	`cover_version` text DEFAULT '' NOT NULL,
	`cover_file` text,
	`embedded` integer DEFAULT false NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`formats_json` text DEFAULT '[]' NOT NULL,
	`titles` text DEFAULT '' NOT NULL,
	`added_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_albums_key_unique` ON `library_albums` (`key`);--> statement-breakpoint
CREATE INDEX `library_albums_root_idx` ON `library_albums` (`root_folder`);--> statement-breakpoint
CREATE INDEX `library_albums_release_idx` ON `library_albums` (`release_id`);--> statement-breakpoint
CREATE TABLE `library_music_folders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`path` text NOT NULL,
	`scanned_at` integer,
	`run` integer DEFAULT 0 NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`gone` integer DEFAULT 0 NOT NULL,
	`files` integer DEFAULT 0 NOT NULL,
	`empty` integer DEFAULT false NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_music_folders_path_unique` ON `library_music_folders` (`path`);--> statement-breakpoint
CREATE TABLE `library_tracks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`album_id` integer,
	`path` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`mtime` integer DEFAULT 0 NOT NULL,
	`format` text NOT NULL,
	`tags_json` text,
	`damaged` integer DEFAULT false NOT NULL,
	`embedded` integer DEFAULT false NOT NULL,
	`duration` real,
	`disc` integer,
	`position` integer,
	`wrong_target` text,
	FOREIGN KEY (`album_id`) REFERENCES `library_albums`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_tracks_path_unique` ON `library_tracks` (`path`);--> statement-breakpoint
CREATE INDEX `library_tracks_album_idx` ON `library_tracks` (`album_id`);