import type { CardIcons } from "@speicherstadt/docs";
import { Bot, Container, Database, FolderCog, HardDrive, Library, PenLine, Wrench } from "lucide-static";

/** The pictures on the cards of the overview, by the page they lead to. */
export const icons: CardIcons = {
  installation: Container,
  nas: HardDrive,
  workbench: PenLine,
  automation: Bot,
  library: Library,
  metadata: Database,
  development: Wrench,
  contributing: FolderCog,
};
