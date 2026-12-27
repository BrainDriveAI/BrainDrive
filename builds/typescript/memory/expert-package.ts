import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
import { buffer } from "node:stream/consumers";

import { applyEdits, modify, parseTree, type Node, type ParseError } from "jsonc-parser";
import { isMap, parseDocument } from "yaml";
import { fromBufferPromise, type Entry } from "yauzl";
import { ZipFile } from "yazl";
import { z } from "zod";

const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const MANIFEST_PATH = "plugin.json";
const FILE_LIMIT = 256 * 1024;
const TOTAL_LIMIT = 5 * 1024 * 1024;
const ENTRY_LIMIT = 200;
export const EXPERT_ARCHIVE_LIMIT = 6 * 1024 * 1024;
export const EXPERT_WELCOME_EXTENSION = "ai.braindrive.welcome";

// Settings accepts display names, while installed packages store identifiers.
export function expertNameId(name: string, limit?: number): string {
  return name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/gu, "-")
    .slice(0, limit).replace(/^-+|-+$/gu, "");
}

const skillName = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const expertWelcomeSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500),
  opening_question: z.string().trim().min(1).max(240).optional(),
}).strict();
export type ExpertWelcome = z.infer<typeof expertWelcomeSchema>;

const manifestSchema = z.object({
  $schema: z.literal(SCHEMA),
  name: skillName,
  version: z.string().optional(),
  description: z.string().optional(),
  author: z.object({ name: z.string().optional(), email: z.string().optional(), url: z.string().optional() }).strict().optional(),
  homepage: z.string().optional(),
  repository: z.string().optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  extensions: z.object({
    [EXPERT_WELCOME_EXTENSION]: expertWelcomeSchema.optional(),
  }).catchall(z.record(z.string(), z.unknown())),
});
const definition = z.object({ type: z.literal("expert"), format_version: z.literal(1) }).strict();
const skillMetadata = z.object({
  name: skillName,
  description: z.string().trim().min(1).max(1024),
  license: z.string().optional(),
  compatibility: z.string().min(1).max(500).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  "allowed-tools": z.string().optional(),
});

export type ExpertFile = { path: string; content: string };
export type ExpertSkillDraft = { name: string; description: string; instructions: string };
type Manifest = z.infer<typeof manifestSchema>;
export type ExpertMetadata = {
  name: string;
  description?: string;
  version?: string;
  creator?: string;
  license?: string;
  welcome?: ExpertWelcome;
};
export type ExpertPackageDocument = { name: string; content: string };
type ExpertSkillDocuments = { templates?: readonly ExpertPackageDocument[]; references?: readonly ExpertPackageDocument[] };
export type ExpertPackage = {
  metadata: ExpertMetadata;
  instructions_path: string;
  skills: { name: string; description: string; path: string }[];
  files: ExpertFile[];
};
export type ReviewedExpertArchive = ExpertPackage & { sha256: string };

export class ExpertPackageError extends Error {}
export class ExpertPackageLimitError extends ExpertPackageError {}
export class MissingExpertDeclarationError extends ExpertPackageError {}
export class InvalidExpertDeclarationError extends ExpertPackageError {}

function invalid(reason: string): never {
  throw new ExpertPackageError(reason);
}

function utf8Text(bytes: Buffer): string {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    invalid("Every file in an Expert must contain UTF-8 text.");
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(decoded) || decoded.startsWith("#!")) {
    invalid("Experts contain plain text and cannot include executable files.");
  }
  return decoded;
}

function secureZipPath(fileName: string): string[] {
  const segments = fileName.split("/");
  for (const part of segments) {
    const normalized = part.normalize("NFKC");
    if (!normalized || normalized === "." || normalized === ".." ||
        /[<>:"\\|?*/\p{Cc}]/u.test(normalized) || /[. ]$/u.test(normalized) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(normalized) ||
        /^(?:\.git|\.hg|\.svn|\.env(?:\..*)?)$/iu.test(normalized)) {
      invalid("The Expert contains a reserved or unsafe file path.");
    }
  }
  return segments;
}

function foldName(value: string): string {
  return value.normalize("NFKC").toUpperCase().toLowerCase();
}

function checkContentPath(fileName: string): void {
  const parts = secureZipPath(fileName).map(foldName);
  const leaf = parts.at(-1) ?? "";
  const openAiMetadata = parts.length === 4 && parts[0] === "skills" &&
    parts[2] === "agents" && leaf === "openai.yaml";
  if (parts.some((part) => part === "scripts" || part === "bin") ||
      /\.(?:exe|dll|so|dylib|bat|cmd|com|msi|app|py|sh|bash|zsh|js|mjs|cjs|ts|ps1|rb|pl|php|wasm|jar|class|lnk|desktop)$/u.test(leaf)) {
    invalid("Scripts are not supported in this version.");
  }
  const component = parts.find((part) => /^(?:agents|commands|hooks|mcp|lsp)$/u.test(part)) ??
    leaf.match(/^\.?(mcp|lsp)\.json$/u)?.[1];
  if (component && !openAiMetadata) {
    invalid(`The Expert contains ${component}. This version installs skills only.`);
  }
  if (/\.(?:zip|gz|tar|tgz|xz|bz2|rar|7z)$/u.test(leaf)) {
    invalid("Experts cannot include nested archives.");
  }
}

function checkPathCollisions(entries: { path: string; directory: boolean }[]): void {
  const seen = new Map<string, { name: string; directory: boolean; explicit: boolean }>();
  for (const entry of entries) {
    const pieces = secureZipPath(entry.path);
    for (let index = 1; index <= pieces.length; index += 1) {
      const name = pieces.slice(0, index).join("/");
      const key = foldName(name);
      const explicit = index === pieces.length;
      const directory = !explicit || entry.directory;
      const previous = seen.get(key);
      if (previous && (previous.name !== name || previous.directory !== directory || (previous.explicit && explicit))) {
        invalid("The Expert contains duplicate or conflicting file paths.");
      }
      if (!previous || explicit) {
        seen.set(key, { name, directory, explicit });
      }
    }
  }
}

function checkJsonKeys(node: Node): void {
  if (node.type === "object") {
    const keys = new Set<string>();
    for (const property of node.children ?? []) {
      const key = property.children?.[0]?.value as string;
      if (keys.has(key)) {
        invalid("The Expert manifest has duplicate keys.");
      }
      keys.add(key);
    }
  }
  for (const child of node.children ?? []) {
    checkJsonKeys(child);
  }
}

function parseManifest(text: string): Manifest {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true });
  if (!root || errors.length) {
    invalid("The Expert manifest is not valid JSON.");
  }
  checkJsonKeys(root);
  const raw = JSON.parse(text) as { name?: unknown; extensions?: Record<string, unknown> } | null;
  if (!raw || typeof raw.name !== "string") {
    invalid("This version installs Experts only.");
  }
  if (Object.hasOwn(raw, "extensions") &&
      (raw.extensions === null || typeof raw.extensions !== "object" || Array.isArray(raw.extensions))) {
    invalid("The Expert manifest extensions field must be an object.");
  }
  if (!Object.hasOwn(raw.extensions ?? {}, "ai.braindrive")) {
    throw new MissingExpertDeclarationError("This version installs Experts only.");
  }
  if (!definition.safeParse(raw.extensions?.["ai.braindrive"]).success) {
    throw new InvalidExpertDeclarationError("The Expert manifest or format version is invalid.");
  }
  const result = manifestSchema.safeParse(raw);
  if (!result.success) {
    invalid("The Expert manifest or format version is invalid.");
  }
  return result.data;
}

function expertMetadata(manifest: Manifest): ExpertMetadata {
  const { name, description, version, author, license, extensions } = manifest;
  return { name, description, version, creator: author?.name, license, welcome: extensions[EXPERT_WELCOME_EXTENSION] };
}

function manifestFile(files: readonly ExpertFile[]): ExpertFile {
  const manifest = files.find(({ path }) => path === MANIFEST_PATH);
  if (!manifest) {
    invalid(files.some(({ path }) => path === ".claude-plugin/plugin.json")
      ? "This version installs Agent Plugins only."
      : "This version installs Experts only.");
  }
  return manifest;
}

// The existing HTTP review and Settings responses expose a manifest preview.
export function expertPackageResponse<T extends ExpertPackage>({ metadata: _metadata, ...view }: T) {
  return { ...view, manifest: parseManifest(manifestFile(view.files).content) };
}

function skillDirectory(name: string): string {
  return `skills/${name}`;
}

export function expertTemplatePath(expertName: string, name: string): string {
  return `${skillDirectory(expertName)}/assets/${name}`;
}

export function expertResourcePaths(expert: ExpertPackage): string[] {
  return expert.files.map(({ path }) => path).filter((name) => /\/(?:references|assets)\//u.test(name));
}

function editManifest(file: ExpertFile, field: string[], value: unknown): ExpertFile {
  const formattingOptions = { tabSize: 2, insertSpaces: true, eol: file.content.includes("\r\n") ? "\r\n" : "\n" };
  return { ...file, content: applyEdits(file.content, modify(file.content, field, value, { formattingOptions })) };
}

export function updateExpertWelcome(expert: ExpertPackage, welcome: ExpertWelcome): ExpertFile {
  const field = ["extensions", EXPERT_WELCOME_EXTENSION];
  return expert.metadata.welcome
    ? editManifest(manifestFile(expert.files), [...field, "opening_question"], welcome.opening_question)
    : editManifest(manifestFile(expert.files), field, welcome);
}

export function updateExpertAttribution(expert: ExpertPackage, creator: string | null, license: string | null): ExpertFile[] {
  const skillPaths = new Set(expert.skills.map((skill) => skill.path));
  return expert.files.map((file) => {
    if (file.path !== MANIFEST_PATH) return license && skillPaths.has(file.path) ? addSkillLicense(file, license) : file;
    const withCreator = creator !== (expert.metadata.creator ?? null)
      ? editManifest(file, ["author", "name"], creator ?? undefined) : file;
    return license !== (expert.metadata.license ?? null)
      ? editManifest(withCreator, ["license"], license) : withCreator;
  });
}

export function validateExpertFiles(input: ExpertFile[]): ExpertPackage {
  if (input.length > ENTRY_LIMIT) {
    throw new ExpertPackageLimitError("The Expert has more than 200 files or folders.");
  }
  checkPathCollisions(input.map((file) => ({ ...file, directory: false })));
  let total = 0;
  for (const file of input) {
    checkContentPath(file.path);
    const bytes = Buffer.from(file.content, "utf8");
    if (bytes.length > FILE_LIMIT) {
      throw new ExpertPackageLimitError("An Expert file exceeds 256 KiB.");
    }
    utf8Text(bytes);
    total += bytes.length;
  }
  if (total > TOTAL_LIMIT) {
    throw new ExpertPackageLimitError("The Expert contents exceed 5 MiB.");
  }
  const files = [...input].sort((left, right) => left.path.localeCompare(right.path, "en"));
  const manifest = parseManifest(manifestFile(files).content);
  const instructionsPath = `${skillDirectory(manifest.name)}/SKILL.md`;
  const skillFolders = new Set(files.flatMap((file) => {
    const [root, name, child] = file.path.split("/");
    return root === "skills" && name && child ? [name] : [];
  }));
  if (!skillFolders.has(manifest.name)) {
    invalid("This Expert’s instructions file is missing.");
  }
  const skills = [...skillFolders].map((name) => {
    const skillPath = `${skillDirectory(name)}/SKILL.md`;
    const skill = files.find((file) => file.path === skillPath);
    if (!skill && name === manifest.name) {
      invalid("This Expert’s instructions file is missing.");
    }
    const header = skill?.content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
    if (!header) {
      invalid(name === manifest.name ? "This Expert’s instructions are missing their identifying information." :
        `The Expert skill ${name} needs a SKILL.md with frontmatter.`);
    }
    let parsed: unknown;
    try {
      const document = parseDocument(header[1] ?? "");
      if (document.errors.length || document.warnings.length) {
        invalid("A skill contains invalid YAML.");
      }
      parsed = document.toJS({ maxAliasCount: 0 }) as unknown;
    } catch {
      invalid("A skill contains invalid YAML.");
    }
    const result = skillMetadata.safeParse(parsed);
    if (!result.success || result.data.name !== name) {
      invalid(`The Expert skill ${name} has invalid frontmatter.`);
    }
    return { name, description: result.data.description, path: skillPath };
  });
  return { metadata: expertMetadata(manifest), instructions_path: instructionsPath, skills, files };
}

export async function readExpertDirectory(root: string): Promise<ExpertPackage> {
  const files: ExpertFile[] = [];
  const entries: { path: string; directory: boolean }[] = [];
  let total = 0;

  async function walk(relative: string): Promise<void> {
    const directory = await readdir(path.join(root, relative), { withFileTypes: true });
    for (const entry of directory) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const location = path.join(root, name);
      const details = await lstat(location);
      entries.push({ path: name, directory: details.isDirectory() });
      secureZipPath(name);
      if (details.isDirectory()) {
        await walk(name);
        continue;
      }
      if (!details.isFile() || details.nlink !== 1 || (details.mode & 0o111) !== 0) {
        invalid("Experts cannot include links, special files, or executable files.");
      }
      if (files.length >= ENTRY_LIMIT) {
        invalid("The Expert has more than 200 files or folders.");
      }
      total += details.size;
      if (details.size > FILE_LIMIT || total > TOTAL_LIMIT) {
        invalid("The Expert exceeds its file or contents size limit.");
      }
      files.push({ path: name, content: utf8Text(await readFile(location)) });
    }
  }

  await walk("");
  checkPathCollisions(entries);
  return validateExpertFiles(files);
}

async function readPackageTextFile(root: string, relative: string): Promise<string | null> {
  const location = path.join(root, ...secureZipPath(relative));
  const details = await lstat(location).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!details?.isFile() || details.nlink !== 1 || (details.mode & 0o111) !== 0 ||
      details.size > FILE_LIMIT || await realpath(location) !== location) return null;
  return utf8Text(await readFile(location));
}

export async function readExpertMetadata(root: string): Promise<ExpertMetadata> {
  const text = await readPackageTextFile(root, MANIFEST_PATH);
  if (text === null) invalid("The Expert manifest must be a plain text file within the package size limit.");
  return expertMetadata(parseManifest(text));
}

const summarySchema = z.object({ name: z.string().regex(/^[a-z0-9-]+$/u), description: z.string() });

export async function readExpertSummary(root: string): Promise<z.infer<typeof summarySchema> | null> {
  // The index can describe an Expert whose declaration needs repair.
  try {
    const text = await readPackageTextFile(root, MANIFEST_PATH);
    if (text === null) return null;
    const result = summarySchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch (error) {
    if (error instanceof ExpertPackageError || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function readExpertTemplate(root: string, expertName: string, name: string): Promise<string | null> {
  return readPackageTextFile(root, expertTemplatePath(expertName, name)).catch((error: unknown) => {
    if (error instanceof ExpertPackageError) return null;
    throw error;
  });
}

function zipEntryPath(entry: Entry): { path: string; directory: boolean } {
  // ZIP readers can map legacy filename bytes below 0x20 to printable characters.
  if (entry.fileNameRaw.some((byte) => byte < 0x20 || byte === 0x7f)) {
    invalid("The Expert contains a control character in a file path.");
  }
  const directory = entry.fileName.endsWith("/");
  const mode = entry.externalFileAttributes >>> 16;
  const kind = mode & 0o170000;
  if ((kind !== 0 && kind !== (directory ? 0o040000 : 0o100000)) ||
      (!directory && (mode & 0o111) !== 0) ||
      entry.extraFields.some(({ id }) => id === 0x000d || id === 0x756e)) {
    invalid("Experts cannot include links, special files, or executable files.");
  }
  if (entry.isEncrypted() || !entry.canDecodeFileData()) {
    invalid("The Expert contains an encrypted or unsupported ZIP entry.");
  }
  if (directory && entry.uncompressedSize !== 0) {
    invalid("The Expert contains an invalid folder.");
  }
  return { path: directory ? entry.fileName.slice(0, -1) : entry.fileName, directory };
}

export async function readExpertArchive(archive: Buffer): Promise<ReviewedExpertArchive> {
  if (archive.length === 0 || archive.length > EXPERT_ARCHIVE_LIMIT) {
    invalid("Choose an Expert ZIP file under 6 MiB.");
  }
  try {
    const zip = await fromBufferPromise(archive, {
      lazyEntries: true, validateEntrySizes: false, strictFileNames: true, autoClose: false,
    });
    try {
      if (zip.entryCount > ENTRY_LIMIT) {
        invalid("The Expert has more than 200 files or folders.");
      }
      let total = 0;
      const entries: { path: string; directory: boolean }[] = [];
      const files: ExpertFile[] = [];
      for await (const entry of zip.eachEntry()) {
        const item = zipEntryPath(entry);
        secureZipPath(item.path);
        entries.push(item);
        if (item.directory) {
          continue;
        }
        total += entry.uncompressedSize;
        if (entry.uncompressedSize > FILE_LIMIT || total > TOTAL_LIMIT) {
          invalid("The Expert exceeds its file or contents size limit.");
        }
        if (entry.uncompressedSize > 100 * entry.compressedSize || total > 100 * archive.length) {
          invalid("The Expert ZIP exceeds the permitted compression ratio.");
        }
        if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
          invalid("An Expert file has conflicting ZIP sizes.");
        }
        const header = await zip.readLocalFileHeaderPromise(entry);
        if (!header.fileName.equals(entry.fileNameRaw) ||
            header.generalPurposeBitFlag !== entry.generalPurposeBitFlag ||
            header.compressionMethod !== entry.compressionMethod) {
          invalid("The Expert ZIP contains conflicting file headers.");
        }
        const chunks: Buffer[] = [];
        let length = 0;
        // Bound actual output as it is read, even when the ZIP reports a smaller size.
        for await (const chunk of await zip.openReadStreamPromise(entry)) {
          length += chunk.length;
          if (length > entry.uncompressedSize) {
            invalid("An Expert file exceeds its declared ZIP size.");
          }
          chunks.push(chunk);
        }
        if (length !== entry.uncompressedSize) {
          invalid("An Expert file does not match its declared ZIP size.");
        }
        const bytes = Buffer.concat(chunks, length);
        if (crc32(bytes) !== entry.crc32) {
          invalid("An Expert file failed its ZIP integrity check.");
        }
        files.push({ path: item.path, content: utf8Text(bytes) });
      }
      checkPathCollisions(entries);
      const wrapperNames = new Set(entries.map((entry) => entry.path.split("/")[0]));
      const wrapper = wrapperNames.size === 1 ? [...wrapperNames][0] : undefined;
      const prefix = wrapper && !files.some((file) => file.path === MANIFEST_PATH) &&
        files.some((file) => file.path === `${wrapper}/${MANIFEST_PATH}`) ? `${wrapper}/` : "";
      const review = validateExpertFiles(files.map((file) => ({ ...file, path: file.path.slice(prefix.length) })));
      return { ...review, sha256: createHash("sha256").update(archive).digest("hex") };
    } finally {
      zip.close();
    }
  } catch (error) {
    if (error instanceof ExpertPackageError) {
      throw error;
    }
    if (error instanceof Error && error.message === "strong encryption is not supported") {
      invalid("The Expert contains an encrypted ZIP entry.");
    }
    invalid("The Expert is not a valid ZIP file.");
  }
}

export async function writeExpertArchive(files: ExpertFile[]): Promise<Buffer> {
  const expert = validateExpertFiles(files);
  const zip = new ZipFile();
  const zipOutput = buffer(zip.outputStream);
  zip.on("error", (error) => {
    zip.outputStream.emit("error", error);
  });
  // yazl writes local calendar fields to the DOS header. Use the same fields in
  // every time zone and omit the extra field that would encode a UTC instant.
  const mtime = new Date(2000, 0, 1, 12);
  for (const file of expert.files) {
    zip.addBuffer(Buffer.from(file.content, "utf8"), file.path, {
      compress: false,
      mode: 0o100644,
      mtime,
      forceDosTimestamp: true,
    });
  }
  zip.end();
  return zipOutput;
}

export function newExpertSkillFiles(
  name: string, description: string, instructions: string,
  { templates = [], references = [] }: ExpertSkillDocuments = {},
): [ExpertFile, ...ExpertFile[]] {
  return [
    {
      path: `${skillDirectory(name)}/SKILL.md`,
      content: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${instructions.trim()}\n`,
    },
    ...templates.map(({ name: fileName, content }) => ({ path: expertTemplatePath(name, fileName), content })),
    ...references.map(({ name: fileName, content }) => ({ path: `${skillDirectory(name)}/references/${fileName}`, content })),
  ];
}

export function newExpertFiles(
  name: string, description: string, instructions: string, skills: readonly ExpertSkillDraft[] = [],
  options?: ExpertSkillDocuments & { welcome?: ExpertWelcome },
): ExpertFile[] {
  const manifest = {
    $schema: SCHEMA,
    name,
    version: "1.0.0",
    description,
    extensions: {
      "ai.braindrive": { type: "expert", format_version: 1 },
      ...(options?.welcome ? { [EXPERT_WELCOME_EXTENSION]: options.welcome } : {}),
    },
  };
  return validateExpertFiles([
    { path: MANIFEST_PATH, content: JSON.stringify(manifest, null, 2) + "\n" },
    ...newExpertSkillFiles(name, description, instructions, options),
    ...skills.flatMap((skill) => newExpertSkillFiles(skill.name, skill.description, skill.instructions)),
  ]).files;
}

function addSkillLicense(file: ExpertFile, license: string): ExpertFile {
  const header = /^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(file.content);
  if (!header) return file;
  const newline = header[1]!;
  const yaml = header[2]!;
  const document = parseDocument(yaml);
  const map = document.contents;
  if (!isMap(map) || !map.range || document.has("license")) return file;

  const field = `license: ${JSON.stringify(license)}`;
  const start = map.range[0];
  const opening = 3 + newline.length;
  // Insert one frontmatter field without rewriting the existing YAML or skill body.
  const indent = /^ */u.exec(yaml.slice(yaml.lastIndexOf("\n", start - 1) + 1))?.[0] ?? "";
  const offset = opening + start + (map.flow ? 1 : 0);
  const insertion = map.flow ? `${field}, ` : `${field}${newline}${indent}`;
  return { ...file, content: file.content.slice(0, offset) + insertion + file.content.slice(offset) };
}
