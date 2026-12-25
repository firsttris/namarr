ALTER TABLE `operations` ADD `mtime` integer;--> statement-breakpoint
CREATE INDEX `operations_to_idx` ON `operations` (`to_path`);--> statement-breakpoint
CREATE INDEX `operations_from_idx` ON `operations` (`from_path`);