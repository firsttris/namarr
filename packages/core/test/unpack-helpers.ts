import * as fs from "node:fs/promises";
import * as path from "node:path";
import { crc32 } from "node:zlib";

export const FIXTURES = new URL("fixtures/archives/", import.meta.url).pathname;

/**
 * A stand-in for 7-Zip, for what no real archive shows: hanging, lying about sizes, dying halfway. It notes its
 * arguments in `calls`. `list`: what the listing says per file; `extract`: shell code that writes the file.
 */
export async function fake7z(
  dir: string,
  options: { list?: { name: string; size: number; more?: string }[]; extract?: string; before?: string; codecs?: string } = {},
): Promise<{ command: string; calls: () => Promise<string[]> }> {
  const command = path.join(dir, "fake-7z");
  const log = path.join(dir, "fake-7z.log");
  const listing = ["Type = fake", "", "----------"]
    .concat((options.list ?? []).map((f) => `Path = ${f.name}\nFolder = -\nSize = ${f.size}\nEncrypted = -\n${f.more ?? ""}\n`))
    .join("\n");
  await fs.writeFile(path.join(dir, "fake-7z.txt"), listing);
  await fs.writeFile(
    command,
    `#!/bin/bash
echo "$@" >> "${log}"
case "$1" in
  i) echo "${options.codecs ?? "Rar5 rar"}";;
  l) if [ "$2" = -ba ]; then
       awk '/^Path = /{n=substr($0,8)} /^Size = /{printf "%-19s ..... %12s %12s  %s\\n","2024-01-01 00:00:00",$3,$3,n}' "${dir}/fake-7z.txt"
       exit
     fi
     ${options.before ?? ":"}
     cat "${dir}/fake-7z.txt";;
  e) ${options.extract ?? "printf video"}
esac
`,
    { mode: 0o755 },
  );
  return {
    command,
    calls: async () => (await fs.readFile(log, "utf8").catch(() => "")).split("\n").filter((l) => l && l !== "i" && !l.startsWith("l -ba")),
  };
}

/** A zip without compression, for contents no packer would make. `name` as bytes: in another encoding than UTF-8. */
export function zipOf(files: [name: string | Buffer, content: string | Buffer][], comment = ""): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const [name, content] of files) {
    const [n, data] = [Buffer.from(name as string), Buffer.from(content as string)];
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    // The names are UTF-8, unless they came as bytes
    fields.writeUInt16LE(typeof name === "string" ? 0x800 : 0, 2);
    fields.writeUInt16LE(0x21, 8);
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(n.length, 22);
    const local = [Buffer.from("PK\x03\x04"), fields, n, data];
    // Made on Unix, a plain file
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    rest.writeUInt32LE(at, 10);
    index.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), fields, rest, n);
    parts.push(...local);
    at += local.reduce((sum, b) => sum + b.length, 0);
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(
    index.reduce((sum, b) => sum + b.length, 0),
    8,
  );
  end.writeUInt32LE(at, 12);
  end.writeUInt16LE(Buffer.byteLength(comment), 16);
  return Buffer.concat([...parts, ...index, Buffer.from("PK\x05\x06"), end, Buffer.from(comment)]);
}

/** The first bytes of a RAR5 archive: what the fake is asked about has to look like one. */
export const RAR_MAGIC = Buffer.from("526172211a070100", "hex");
