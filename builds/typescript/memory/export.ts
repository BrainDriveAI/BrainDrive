import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

import type { ExportResult } from "../contracts.js";
import { auditLog } from "../logger.js";
import { exportMigrationArchive } from "./migration.js";

export async function exportMemory(memoryRoot: string): Promise<ExportResult> {
  const exported = await exportMigrationArchive(memoryRoot);
  return { archive_path: exported.archive_path };
}

export async function exportMemoryDownload(memoryRoot: string): Promise<{
  fileName: string;
  mode: number;
  stream: Readable;
}> {
  const directory = await mkdtemp(path.join(tmpdir(), "braindrive-memory-download-"));
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = () => {
    cleanupPromise ??= rm(directory, { recursive: true, force: true, maxRetries: 3 });
    return cleanupPromise;
  };
  const recordCleanupFailure = () => auditLog("migration.download_cleanup_failed", {});

  try {
    const archive = await exportMigrationArchive(memoryRoot, { destinationDirectory: directory });
    const { mode } = await stat(archive.archive_path);
    async function* readArchive() {
      const source = createReadStream(archive.archive_path);
      try {
        yield* source;
      } finally {
        source.destroy();
        await finished(source).catch(() => {});
        await cleanup();
      }
    }
    const stream = Readable.from(readArchive(), { objectMode: false });
    // A caller may close the response before it reads the first chunk.
    stream.once("close", () => { void cleanup().catch(recordCleanupFailure); });
    return { fileName: archive.file_name, mode, stream };
  } catch (error) {
    await cleanup().catch(recordCleanupFailure);
    throw error;
  }
}
