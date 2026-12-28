CREATE TABLE `omdb_ratings` (
	`imdb_id` text PRIMARY KEY NOT NULL,
	`tomatoes` integer,
	`metascore` integer,
	`fetched_at` integer NOT NULL
);
