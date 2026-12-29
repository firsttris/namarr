ALTER TABLE `library_titles` ADD `added_at` integer;--> statement-breakpoint
UPDATE `library_titles` SET `added_at` = (SELECT min(json_extract(`media_json`, '$.mtime')) FROM `library_files` WHERE `library_files`.`title_id` = `library_titles`.`id`);
