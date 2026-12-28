CREATE TABLE `library_kept` (
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`kind` text NOT NULL,
	`season` integer NOT NULL,
	PRIMARY KEY(`provider`, `kind`, `external_id`, `season`)
);
--> statement-breakpoint
ALTER TABLE `quasarr_downloads` ADD `wish_json` text;