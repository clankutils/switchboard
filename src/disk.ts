import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Bucket } from "./attachments";

// Storage keys are generated UUIDs. Client filenames never become paths.
export function diskBucket(dir: string): Bucket {
  return {
    async put(id, data) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(join(dir, id), data, { flag: "wx", mode: 0o600 });
    },
    async get(id) {
      const data = await readFile(join(dir, id));
      return {
        arrayBuffer: async () =>
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      };
    },
    delete: (id) => rm(join(dir, id), { force: true }),
  };
}
