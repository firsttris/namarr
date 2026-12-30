ALTER TABLE `library_episodes` ADD `overview` text;--> statement-breakpoint
ALTER TABLE `library_episodes` ADD `still` text;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `episodes_version` integer;--> statement-breakpoint
ALTER TABLE `library_titles` ADD `info_version` integer;