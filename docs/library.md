# Library

The page **Library** looks at what is already there. It moves nothing.

## Check a folder

**Check** goes through one library folder (type *Movies* or *Series* under **Settings → Folders**) and
recognizes every video in it, like the preview in the workbench. Then it shows:

- **Different names:** files that your format would name differently. **View in the workbench** opens the
  same files there, with the preview, the actions and undo.
- **Series with missing episodes:** compared with the episode list of the source. Specials and episodes that
  have not aired do not count.
- **Duplicates:** the same movie or episode in several files, with resolution and size. The parts of a movie
  (CD1, CD2) and different editions are no duplicates. namarr deletes none of them.

Files without a sure match are left out of all three and counted below. The result stays until the next
check. If the source did not answer for a series, the page names it instead of guessing.

## Backups of replaced files

When *Overwrite* or *keep better* replaces a file, the old one stays next to it as `*.namarr-bak-*`, so undo
can bring it back. The page shows how many there are and how much space they take.

- Delete a single one or all of them. After that, undo only moves the new file back.
- **Keep** deletes them on its own after 30, 90, 180 or 365 days. By default they stay until you delete them.
- When the new file is no longer there, or was given another title since, the backup may be the last copy. namarr never deletes it, but shows
  where it is.
