CREATE TABLE `watch_progress` (
	`title_id` integer NOT NULL,
	`season` integer NOT NULL,
	`episode` integer NOT NULL,
	`file_id` integer NOT NULL,
	`position` real,
	`duration` real,
	`watched` integer DEFAULT false NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`title_id`, `season`, `episode`),
	FOREIGN KEY (`title_id`) REFERENCES `library_titles`(`id`) ON UPDATE no action ON DELETE cascade
);
