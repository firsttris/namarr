/**
 * Thousands of tiles in blocks the browser draws only when they come near. Block by block, not tile by tile: for
 * thousands of single ones it checks each at every step of a scroll, which costs more than it saves.
 */
import { cx } from "~/components/ui";

export function Chunks<T>({
  items,
  size,
  className,
  height,
  room = true,
  children,
}: {
  items: T[];
  /** A multiple of every number of columns, so that no row of a block is left unfilled. */
  size: number;
  /** The grid of one block. */
  className: string;
  /** How high a full block is, so that the way back finds its place before all are drawn. */
  height: string;
  /** Room for shadows and focus rings, which a contained block would cut off; not for the rows of a table. */
  room?: boolean;
  children: (item: T) => React.ReactNode;
}) {
  const blocks = Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
  return blocks.map((block, i) => (
    <div
      // By place: a block is where it is, whatever stands in it
      key={i}
      className={cx(room && "-m-2 p-2", block.length === size && cx("[content-visibility:auto]", height), className)}
    >
      {block.map(children)}
    </div>
  ));
}
