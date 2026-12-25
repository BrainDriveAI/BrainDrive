import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { formatCalendarDate } from "../calendar-date.js";
import { commitMemoryChange, commitMemoryPathWithNewFiles } from "../git.js";
import { auditLog } from "../logger.js";
import { ExpertPortabilityError, inspectExpertFiles, redactExpertReviewFiles, requirePortableExpertFiles } from "../memory/expert-portability.js";
import { prepareExpertExport, type ExpertExportOptions } from "../memory/expert-export.js";
import {
  ExpertPackageError, ExpertPackageLimitError, InvalidExpertDeclarationError, MissingExpertDeclarationError,
  expertNameId, expertResourcePaths, expertTemplatePath, newExpertFiles, newExpertSkillFiles,
  readExpertArchive, readExpertDirectory, readExpertMetadata, readExpertTemplate,
  updateExpertWelcome, validateExpertFiles, writeExpertArchive,
  type ExpertFile, type ExpertPackage, type ExpertPackageDocument, type ExpertSkillDraft, type ExpertWelcome,
} from "../memory/expert-package.js";
import {
  bundledExpertsDirectory, DEFAULT_EXPERTS, EXPERT_PAGE_GUIDANCE_PATH, EXPERT_SKILL_GUIDANCE_PATH, EXPERT_SOURCE_GUIDANCE_PATH, EXPERT_STARTER_PATH,
  provisionDefaultExperts, readExpertSetup, writeMemoryFileAtomically, type ExpertSetupRecord,
} from "../memory/expert-setup.js";
import { resolveStarterPackDir } from "../memory/init.js";
import { resolveMemoryPath } from "../memory/paths.js";
import { PAGE_JOURNAL_ANCHOR, readPageJournal, restoreJournalAnchor } from "../memory/page-journal.js";
import { refreshYourPages } from "../memory/your-pages.js";
import { GatewayProjectService, type ExpertDraftConversation, type GatewayProject } from "./projects.js";

const transactionFolder = "preferences/expert-transactions";
// Exact file-content digests of previously shipped or staged packages.
// A name or version claim alone never grants trust.
const compatibleBrainDriveExpertDigests = new Set([
  "711861ab8ec3555b726f37353820cde15a326e6f515d135f04b514aa2b95dfdf", // Career 1.0.16
  "59ff3737f7fc4bc6f8c71c4753b633fc7ea7019dbfe45d6b1af975895091eed9", // Career 1.0.17
  "f8b25349e29f0da50ae63e15ec957a172761a34fd11610b224080c1561619fc5", // Career 1.0.18
  "562a8cdf5e91c938e0fbb0b20eefe8496e5eeacb3e17dd30060601ef2612165f", // Career 1.0.18 with welcome backfill
  "758674245d0ce42a9070a27d4bf0711d83e513766c98bab8cd8d5f8fac1cec7d", // Finance 1.0.37
  "d168612fd5f505a3519a75db3e8ca0702a098d031c4a96232c8ce6e96e669924", // Finance 1.0.38-goals.1
  "ac2d6d6baa02a26cd4f8b3bb94b37e3ee6372782d3b1ca39d334a76c252667a4", // Finance 1.0.43
  "658592be9ccb4edb81b3319ceef3b33b4f244c3d7f67f212ca9608a74194ff24", // Fitness 1.0.15
  "30ba9cb0c60208ee646a1d97921880784f83ac6052fd4e6981df2293c5dbfacd", // Fitness 1.0.16
  "3b3ebf8c867598c7772a1b7ec5cb226b09d393068ccc9616b185b676af582c1c", // Fitness 1.0.17
  "d849bd5e75cbef0fe6d2176560b85634f7066c326ca827c44d05e2b363b18082", // Fitness 1.0.17 with welcome backfill
  "03dce2cb42f98b19b994afd4206a14d1bdd48fb801c06800849bba2857730d4b", // Relationships 1.0.11
  "51a28b668fba4c8dcc2a4a03289f80128bab1b784537bb8d99c1767a9e8c2c10", // Relationships 1.0.12
  "6c9148e6fd9a8a30cf6069e1830281cd467f7695c03a53b71ac9c88875f4c6ab", // Relationships 1.0.12 with welcome backfill
  "315f34268b4c104566a7534e7e06442e403f2e5c8273e36216d8123ae28a9e81", // Start a Business 1.0.14
  "234813718c8be742a865dc1595d4782da7b3b96b3f115d36c744ea551b0a5b4d", // Start a Business 1.0.15
  "ed21a13753860c8cfa4dfbe1861159f8a2d92132f876f12027d9d7a0212d7149", // Start a Business 1.0.15 with welcome backfill
]);
const previousPageGuidanceDigests = [
  "418516f4e66561c18d954e04a1a42435c3eee1ead4b018f2a02c303fbaa1d0ca",
  "61e1e56ea149e7b48e012cc1d5e30c62f31c12f2171230a1e85648c4ed9fc929",
  "a80f0acf39f6bad23922c4dca377488dc01633070d0ff2fc8378d3eb4dd1aca9",
  "989ec6c57428b185d279d75c7a04021df9a56fbc63cdeb69c4a6731f8ed4a0a8",
  "8dee5b8bd07e69e272def8c9f5953f68dbcb0bfb2458cae983d87f534dbd91d8",
  "826ec6120d7ad9860d4ee7de83ab0f4cd494a334168092fdc819dcc924744765",
  "9fcd2fecd32ef2aca030f478dc67360cf6d9f44c3c3eac916fab2e3214f35039",
  "de7acb6a73e1955370268512b2a439228be23cca564cd17be7a239a6f30b72f3",
  "e549e8cf914b8e05c6d01b016ab59b6713ccf09e20c21680df068aca5b28cd63",
  "553c1e1e2280cc6eb0512e1d5fb6672c85f0ddb08cb5c92c152e3200e307b328",
  "fd7ad9bd1c2d3b6d830220c271f44dca21b7856d098ec6450eb2ebc392c3a8ce",
  "a9e2f37d3e4e411cfc22656000a279d1e1c35dcec4e47794346615b41b37b17a", // 26.12.14
  "e9767195a20e3cf05d82e04e5efacdacca3ed9ad3645b9dfc68547beb3a5598c",
  "b4490389cbc5becee789680aa338a1f64a7d41d7b79dc8ec8162ae357c376558",
  "e05432b5d2ca963e259c713eded342137a496cbb81e45b85afa0cd9087a24d9f",
];
const previousSkillGuidanceDigests = [
  "5e505c6d354900cbe73960e3689f003eb6d012eb75d4a9ea4490d53332b8ae31",
  "bf6f1d87e11417378cc933c84263449c3fd0ac318315ee86fa32e8e1e7969504",
];
function pageWorkSections(markdown: string) {
  return markdown.split(/^## /mu).slice(1).map((section) => ({
    heading: section.split(/\r?\n/u, 1)[0]!.trim(),
    content: `## ${section.trim()}`,
  }));
}
const transactionSchema = z.object({ page_id: z.uuid(), instance_id: z.uuid() }).strict();
const installRecordSchema = z.object({
  instance_id: z.uuid(),
  type: z.literal("expert"),
  package_name: z.string(),
  acquisition_source: z.enum(["owner_created", "installed", "included"]),
  installed_at: z.string(),
  installed_version_label: z.string(),
}).strict();
type InstallRecord = z.infer<typeof installRecordSchema>;
export type InstallSource = "forum" | "elsewhere";
const blankPageFiles = [
  ["goals.md", "# Your Goals\n"],
  ["plan.md", "# Your Plan\n"],
  ["journal.md", `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`],
] as const;
type PageFiles = ReadonlyArray<readonly [typeof blankPageFiles[number][0], string]>;
export type ExpertInitialWork = { goal?: string; first_step?: string; journal?: string };
export type ExpertTemplateDraft = ExpertPackageDocument;
export type ExpertCreationDraft = ExpertSkillDraft & {
  opening_question?: string;
  work?: ExpertInitialWork;
  skills?: ExpertSkillDraft[];
  templates?: ExpertTemplateDraft[];
  references?: ExpertTemplateDraft[];
  first_task?: { message: string; expected: string };
};

export function expertStartingFiles(expert: ExpertPackage): PageFiles {
  return blankPageFiles.map(([name, blank]) => {
    const asset = expertTemplatePath(expert.metadata.name, name);
    const template = expert.files.find((file) => file.path === asset)?.content
      ?? (name === "goals.md" ? expert.files.find((file) => file.path === expertTemplatePath(expert.metadata.name, "spec.md"))?.content : undefined);
    if (!template?.trim()) return [name, blank];
    return [name, name === "journal.md" ? restoreJournalAnchor(template) : template];
  });
}

type BundledExperts = {
  starter: string;
  skillGuidance: string;
  sourceGuidance: string;
  pageGuidance: string;
  packages: Map<string, { files: ExpertFile[]; pageFiles: PageFiles; welcome?: ExpertWelcome }>;
};

export async function loadBundledExperts(rootDir: string): Promise<BundledExperts | null> {
  const directory = await bundledExpertsDirectory(await resolveStarterPackDir(rootDir));
  if (!directory) return null;
  const packages: BundledExperts["packages"] = new Map();
  for (const name of DEFAULT_EXPERTS) {
    const archive = await readExpertArchive(await readFile(path.join(directory, `${name}.zip`)));
    if (archive.metadata.name !== name) {
      throw new Error(`The bundled file ${name}.zip must contain the ${name} Expert.`);
    }
    if (archive.metadata.license !== "MIT" || archive.metadata.creator !== "BrainDrive") {
      throw new Error(`The bundled Expert ${name} needs BrainDrive attribution and the MIT license.`);
    }
    const pageFiles = expertStartingFiles(archive);
    for (const [fileName] of blankPageFiles) {
      const templatePath = expertTemplatePath(name, fileName);
      if (!archive.files.find((file) => file.path === templatePath)?.content.trim()) {
        throw new Error(`The bundled Expert ${name} needs ${templatePath}.`);
      }
    }
    packages.set(name, { files: archive.files, pageFiles, welcome: archive.metadata.welcome });
  }
  const starter = await readFile(path.join(directory, "starter.md"), "utf8");
  if (!starter.trim()) throw new Error("The bundled BrainDrive Starter is empty.");
  const skillGuidance = await readFile(path.join(directory, path.basename(EXPERT_SKILL_GUIDANCE_PATH)), "utf8");
  if (!skillGuidance.trim()) throw new Error("The bundled Expert skill guidance is empty.");
  const sourceGuidance = await readFile(path.join(directory, path.basename(EXPERT_SOURCE_GUIDANCE_PATH)), "utf8");
  if (!sourceGuidance.trim()) throw new Error("The bundled Expert source guidance is empty.");
  const pageGuidance = await readFile(path.join(directory, path.basename(EXPERT_PAGE_GUIDANCE_PATH)), "utf8");
  if (!pageGuidance.trim()) throw new Error("The bundled Expert page guidance is empty.");
  return { starter, skillGuidance, sourceGuidance, pageGuidance, packages };
}

async function seedStarterFile(memoryRoot: string, relativePath: string, content: string, priorDigests: readonly string[] = []): Promise<void> {
  const target = resolveMemoryPath(memoryRoot, relativePath);
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== path.join(await realpath(memoryRoot), "starter")) {
    throw new Error("The Starter folder must be inside Your Memory.");
  }
  try {
    const existing = await lstat(target);
    if (!existing.isFile()) throw new Error("The Starter instructions must be a file.");
    if (priorDigests.length > 0 && existing.nlink === 1 && existing.size <= 64 * 1024) {
      const previous = await readFile(target, "utf8");
      const digest = createHash("sha256").update(previous.replace(/\r\n/gu, "\n")).digest("hex");
      if (priorDigests.includes(digest)) {
        await writeMemoryFileAtomically(target, content);
        await commitMemoryChange(memoryRoot, `Update bundled guidance: ${relativePath}`, relativePath).catch(() => {});
      }
    }
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeMemoryFileAtomically(target, content, { exclusive: true }).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST" || !(await lstat(target)).isFile()) throw error;
  });
}

function packageTitle(packageName: string): string {
  return packageName.split("-").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
}

function requireUuid(value: string): void {
  if (!z.uuid().safeParse(value).success) {
    throw new ExpertPackageError("This is not an Expert page.");
  }
}

function slug(name: string): string {
  const id = expertNameId(name, 64);
  if (!id) {
    throw new ExpertPackageError("Give your Expert a name with a letter or number.");
  }
  return id;
}

export function buildExpertCreationPackage(
  name: string, description: string, instructions: string, skills: readonly ExpertSkillDraft[] = [],
  templates: readonly ExpertTemplateDraft[] = [], references: readonly ExpertTemplateDraft[] = [],
  openingQuestion?: string,
): ReturnType<typeof validateExpertFiles> {
  const expertName = slug(name);
  const normalizedSkills = skills.map((skill) => ({ ...skill, name: slug(skill.name) }));
  const skillNames = new Set(normalizedSkills.map((skill) => skill.name));
  if (skillNames.has(expertName) || skillNames.size !== normalizedSkills.length) {
    throw new ExpertPackageError("Give each skill a distinct name that differs from the Expert’s name.");
  }
  const welcome = {
    title: name,
    description: description.slice(0, 500).trim(),
    opening_question: openingQuestion?.trim() || "What would you like help with first?",
  };
  return validateExpertFiles(newExpertFiles(expertName, description, instructions, normalizedSkills, { templates, references, welcome }));
}

export function describeExpertDraft(draft: ExpertCreationDraft, expert: ExpertPackage, editable = false) {
  const { files, instructions_path, skills } = expert;
  const findings = inspectExpertFiles(files);
  const firstTask = draft.first_task;
  const safeExample = firstTask && !inspectExpertFiles([{
    path: "example", content: `${firstTask.message}\n${firstTask.expected}`,
  }]).length ? firstTask : undefined;
  const filterText = (content: string) => {
    const field = { path: "draft-field", content };
    return redactExpertReviewFiles([field], inspectExpertFiles([field]))[0]!.content;
  };
  const scrubSkill = ({ name, description, instructions }: ExpertSkillDraft): ExpertSkillDraft => ({
    name: filterText(name), description: filterText(description), instructions: filterText(instructions),
  });
  const scrubDocuments = (documents?: ExpertTemplateDraft[]) =>
    documents?.map(({ name, content }) => ({ name: filterText(name), content: filterText(content) }));
  const openingQuestion = expert.metadata.welcome?.opening_question;
  const safeQuestion = openingQuestion && filterText(openingQuestion);
  const descriptions = Object.fromEntries(skills
    .filter((skill) => !findings.some((finding) => finding.path === skill.path))
    .map((skill) => [skill.path, skill.description]));
  return {
    type: "expert-draft",
    name: filterText(draft.name),
    instructions_path,
    descriptions,
    files: redactExpertReviewFiles(files, findings),
    work: draft.work,
    findings,
    opening_question: safeQuestion,
    first_task: safeExample,
    ...(editable ? { editable: {
      ...scrubSkill(draft), work: draft.work, skills: draft.skills?.map(scrubSkill),
      templates: scrubDocuments(draft.templates), references: scrubDocuments(draft.references), first_task: safeExample,
      opening_question: safeQuestion,
    } } : {}),
  };
}

export class GatewayExpertService {
  private tokenKey = randomBytes(32);
  private pendingChange: Promise<void> = Promise.resolve();

  constructor(
    private readonly memoryRoot: string,
    private readonly projects: GatewayProjectService,
    private readonly bundledExperts: BundledExperts | null = null,
  ) {}

  invalidateReviews(): void {
    this.tokenKey = randomBytes(32);
  }

  async listProjectsWithWelcome(): Promise<{ projects: (GatewayProject & { expert_welcome?: ExpertWelcome })[] }> {
    await this.pendingChange;
    const { projects } = await this.projects.listProjects();
    return {
      projects: await Promise.all(projects.map(async (page) => {
        if (!page.expert_instance_id) return page;
        try {
          const packageRoot = await this.packageRoot(page.expert_instance_id);
          const { name, welcome } = await readExpertMetadata(packageRoot);
          if (!welcome) return page;
          const { opening_question, ...intro } = welcome;
          const ownerCreated = opening_question && (await readInstallRecord(path.dirname(packageRoot), page.expert_instance_id))
            .acquisition_source === "owner_created";
          const showQuestion = opening_question && (ownerCreated || (!page.conversation_id &&
            await this.hasUnstartedWork(page, name).catch(() => false)));
          return { ...page, expert_welcome: showQuestion ? welcome : intro };
        } catch {
          // An unreadable Expert still belongs in navigation and can be repaired in Settings.
          return page;
        }
      })),
    };
  }

  private async hasUnstartedWork(page: GatewayProject, packageName: string): Promise<boolean> {
    const root = await realpath(this.memoryRoot);
    const packageRoot = await this.packageRoot(page.expert_instance_id!);
    const statuses = await Promise.all(blankPageFiles.slice(0, 2).map(async ([name, blank]) => {
      const target = path.join(root, "documents", page.id, name);
      const stat = await lstat(target);
      if (!stat.isFile() || stat.nlink !== 1 || await realpath(target) !== target) return false;
      const current = await readFile(target, "utf8");
      if (current === blank) return true;
      return current === await readExpertTemplate(packageRoot, packageName, name);
    }));
    return statuses.every(Boolean);
  }

  async recoverInterruptedInstalls(): Promise<void> {
    const directory = resolveMemoryPath(this.memoryRoot, transactionFolder);
    const entries = await readdir(directory).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return [];
      }
      throw error;
    });
    for (const entry of entries) {
      if (/^\.[a-f0-9-]{36}\.json\.[a-f0-9-]{36}\.tmp$/u.test(entry)) {
        await rm(path.join(directory, entry), { force: true });
        continue;
      }
      if (!/^[a-f0-9-]+\.json$/u.test(entry)) {
        continue;
      }
      const transactionPath = path.join(directory, entry);
      const transaction = transactionSchema.parse(JSON.parse(await readFile(transactionPath, "utf8")));
      const page = await this.projects.getProject(transaction.page_id);
      if (page?.expert_instance_id !== transaction.instance_id) {
        await this.removeUncommittedInstall(transaction.page_id, transaction.instance_id);
      }
      await rm(transactionPath);
    }
  }

  async provisionBundled(bundled: BundledExperts, fresh: boolean, omittedInstances?: ReadonlySet<string>): Promise<void> {
    await this.change(async () => {
      await seedStarterFile(this.memoryRoot, EXPERT_SKILL_GUIDANCE_PATH, bundled.skillGuidance, previousSkillGuidanceDigests);
      await seedStarterFile(this.memoryRoot, EXPERT_SOURCE_GUIDANCE_PATH, bundled.sourceGuidance, [
        "23309e279199e782ca151cc69d050e9c869aa0f2acf6b2b844947f9ca871346e",
        "e0e9cea4d82bafcf8fb63fb05910bb5185d349183076b974991cc27e8125ded1",
        "4e80c952d598d9b8271cd1953e408bef4fcf2e476ec16c779871607c6cb5058e",
      ]);
      await seedStarterFile(this.memoryRoot, EXPERT_PAGE_GUIDANCE_PATH, bundled.pageGuidance, previousPageGuidanceDigests);
      await seedStarterFile(this.memoryRoot, EXPERT_STARTER_PATH, bundled.starter, [
        "5522dcb32289aedb610c5a30e95709300fa8f02b013bfb6565a494fb922e8483",
        "f73cf63233fb9cf4d4ec1479bfa12951aa382edb9f30a8a5c022aae926cec9c7",
        "86f8fb6b3ea3a2e877e61e9b3d12b0704522698a6aa215ff7b57071e11b2f17e",
        "9aee00cc05ab5877329a57b75a95a5b1c48e4d2e0ca69c12b4f8b3001466ddf6",
        "644fef20793a328c9061f615914b7da2bb2926a06bdc73510b60d25401a39541",
        "16d0e0e0098865188822d7b2ff4d51d4d07f570aff6cab53578ee82fde271bef",
        "8622675abdb4508ce8f78d50de70a63e6b917a34cbed0222028381663d8bf2ed",
        "e133601754a699286f276acad8d29915afe3052dff15e2d4b3cf2c7aeced0aa4",
        "ea22ccb79eb30c69994cd6b7e6b53a608c227fc4f9bb1eebb2b2a1c354a5017e",
        "1d7485580d6895ef9b298a85d43eb55b69919820db3cfe6972b1528c97e0196f",
        "35087293a8a77c0fb9c513a18b2dc217b8a49ccaba8bb30161e02e18a79c4942",
        "60170dbfe32bd2f5285f6cac6effd3b6015597a277cc3ef347d6952539faf5de",
        "4535ac0a60db223cb2a799012fbd5c5a2a8f01f2a74c0691313711caffc6d36c",
        "2c348db87c6f4e5e85790eca4fef894ba8c97eabca2028ef6674f3fd3696eedf",
        "dd8a65837977e1944f6003c35d7f7a09524b1842f1476d10ecfc76d1cb94937f",
        "a2499b44b68065e955750df98242f39044101da1a23c72ce141301b1cdf122b0",
        "89a0ef054c656a33002caadace3dde07b3e2dcc67dd66934b950dfafc613a9cc",
        "4a05df08e5405132de2716558ce20585a69811c96973d93bf800357db6e665d6",
        "7fd54dd5157ecec6eb68a1f22b4f55cb12db67f840e631d4f022241def7e810c",
        "dfc39bddfd79f6a50552800097f64b54c298795059e0c4d31832240ef05027e7",
      ]);
      const setup = await provisionDefaultExperts(this.memoryRoot, {
        fresh,
        provision: async (name, identity) => {
          if (omittedInstances?.has(identity.instance_id)) return;
          const page = await this.projects.createBlankExpertPage(identity.page_id);
          if (page.expert_instance_id === identity.instance_id) {
            return;
          }
          if (page.expert_instance_id !== null) {
            throw new Error(`The reserved page for ${name} was already assigned.`);
          }
          const expert = bundled.packages.get(name);
          if (!expert) {
            throw new Error(`BrainDrive is missing its bundled ${name} Expert.`);
          }
          const label = name === "start-a-business" ? "Start a Business" : packageTitle(name);
          await this.finish(page.id, label, expert.files, "included", identity.instance_id, expert.pageFiles);
        },
      });
      if (setup) await this.backfillBundledWelcomes(bundled, setup);
      await refreshYourPages(this.memoryRoot);
    });
  }

  async refreshBundledWelcomes(): Promise<void> {
    const bundled = this.bundledExperts;
    if (!bundled) return;
    await this.change(async () => {
      const setup = await readExpertSetup(this.memoryRoot);
      if (setup) await this.backfillBundledWelcomes(bundled, setup);
    });
  }

  private async backfillBundledWelcomes(bundled: BundledExperts, setup: ExpertSetupRecord): Promise<void> {
    for (const name of DEFAULT_EXPERTS) {
      const welcome = bundled.packages.get(name)?.welcome;
      if (!welcome) continue;
      const { page_id, instance_id } = setup.defaults[name];
      const page = await this.projects.getProject(page_id);
      if (page?.expert_instance_id !== instance_id) continue;
      const expert = await this.readSettings(page_id).catch(() => null);
      if (expert?.record.acquisition_source !== "included" || expert.record.package_name !== name ||
          expert.metadata.name !== name) continue;
      const current = expert.metadata.welcome;
      if (current && (current.opening_question || !welcome.opening_question ||
          current.title !== welcome.title || current.description !== welcome.description)) continue;

      const { path: file, content } = updateExpertWelcome(expert, welcome);
      await this.persistExpertFile(expert, file, content, true).catch(() => {
        auditLog("expert.welcome.backfill_failed", { package_name: name });
      });
    }
  }

  async reviewInstall(pageId: string, archive: Buffer, source: InstallSource) {
    await this.requireBlankPage(pageId);
    const expert = await readExpertArchive(archive);
    const name = await this.availableName(packageTitle(expert.metadata.name));
    const starting_files = expertStartingFiles(expert).filter(([file, content]) =>
      content !== blankPageFiles.find(([name]) => name === file)?.[1]).map(([file]) => file);
    const review = { ...expert, starting_files, page_name: name, source };
    if (expert.metadata.creator?.normalize("NFKC").trim().toLowerCase() === "braindrive") {
      const shipped = this.bundledExperts?.packages.get(expert.metadata.name)?.files;
      const matchesBundle = shipped?.length === expert.files.length && expert.files.every((file, index) =>
        file.path === shipped[index]?.path && file.content === shipped[index]?.content
      );
      const digest = createHash("sha256").update(JSON.stringify(expert.files.map(({ path, content }) => [path, content]))).digest("hex");
      if (!matchesBundle && !compatibleBrainDriveExpertDigests.has(digest)) {
        return { ...review, install_blocked: true, review_token: null } as const;
      }
    }
    return { ...review, install_blocked: false, review_token: this.token(["install", pageId, source, name, expert.sha256]) } as const;
  }

  async install(pageId: string, archive: Buffer, source: InstallSource, token: string) {
    return this.change(async () => {
      const review = await this.reviewInstall(pageId, archive, source);
      if (review.install_blocked) {
        throw new ExpertPackageError("This file claims BrainDrive as its creator but does not match a recognized BrainDrive Expert.");
      }
      this.verifyToken(token, review.review_token);
      return this.finish(pageId, review.page_name, review.files, "installed", undefined, expertStartingFiles(review));
    });
  }

  async reviewCreation(pageId: string, draft: ExpertCreationDraft) {
    await this.requireBlankPage(pageId);
    const expert = buildExpertCreationPackage(draft.name, draft.description, draft.instructions,
      draft.skills, draft.templates, draft.references, draft.opening_question);
    return {
      ...describeExpertDraft(draft, expert),
      review_token: this.creationToken(pageId, draft.name, expert.files, draft.work),
    };
  }

  async requireBlankPage(id: string): Promise<void> {
    requireUuid(id);
    if ((await this.projects.getProject(id))?.expert_instance_id !== null) {
      throw new ExpertPackageError("Choose a blank page to install or create an Expert.");
    }
  }

  private creationToken(pageId: string, name: string, files: ExpertFile[], work?: ExpertInitialWork) {
    return this.token(["create", pageId, name, JSON.stringify(files), JSON.stringify(work ?? {})]);
  }

  async create(
    pageId: string, name: string, description: string, instructions: string,
    work?: ExpertInitialWork, skills?: readonly ExpertSkillDraft[], templates: readonly ExpertTemplateDraft[] = [],
    review?: { approval: "guided" } | { token: string }, references?: readonly ExpertTemplateDraft[],
    localDate = formatCalendarDate(),
    openingQuestion?: string,
    draftConversation?: ExpertDraftConversation,
  ) {
    return this.change(async () => {
      await this.requireBlankPage(pageId);
      const expert = buildExpertCreationPackage(name, description, instructions, skills, templates, references, openingQuestion);
      if (review && "token" in review) {
        this.verifyToken(review.token, this.creationToken(pageId, name, expert.files, work));
      }
      requirePortableExpertFiles(expert.files, Boolean(review));
      const workFiles: PageFiles = expertStartingFiles(expert).map(([file, content]) => {
        if (file === "goals.md" && work?.goal) return [file, `${content.trimEnd()}\n\n${work.goal}\n`];
        if (file === "plan.md" && work?.first_step) return [file, `${content.trimEnd()}\n\n${work.first_step}\n`];
        if (file === "journal.md" && work?.journal) {
          const entry = `## ${localDate} - First save\n\n- Entry: ${work.journal}`;
          return [file, content.replace(PAGE_JOURNAL_ANCHOR, () => `${PAGE_JOURNAL_ANCHOR}\n\n${entry}\n`)];
        }
        return [file, content];
      });
      return this.finish(pageId, await this.availableName(name), expert.files, "owner_created", undefined, workFiles, draftConversation);
    });
  }

  async starterGuidance(): Promise<string> {
    return this.readStarterGuidance(EXPERT_STARTER_PATH);
  }

  async settings(pageId: string) {
    return this.change(() => this.readSettings(pageId));
  }

  private async readSettings(pageId: string) {
    const instanceId = await this.instanceId(pageId);
    const root = await this.packageRoot(instanceId);
    const record = await readInstallRecord(path.dirname(root), instanceId);
    return { ...await readExpertDirectory(root), record };
  }

  async editorSettings(pageId: string) {
    const expert = await this.settings(pageId).catch((error: unknown) => {
      const recovery = "You can restore an earlier version from Your Agent.";
      if (error instanceof MissingExpertDeclarationError) {
        throw new ExpertPackageError(`This Expert's declaration is missing from plugin.json. ${recovery}`);
      }
      if (error instanceof InvalidExpertDeclarationError) {
        throw new ExpertPackageError(`This Expert's declaration in plugin.json is invalid. ${recovery}`);
      }
      throw error;
    });
    const journal = await readPageJournal(path.join(await realpath(this.memoryRoot), "documents", pageId, "journal.md"));
    return {
      ...expert,
      journal_status: journal.status,
      instructions_revision: this.instructionsRevision(pageId, expert),
      package_revision: this.packageRevision(pageId, expert),
    };
  }

  private packageRevision(pageId: string, expert: Awaited<ReturnType<GatewayExpertService["settings"]>>): string {
    return this.token(["package-revision", pageId, expert.record.instance_id, JSON.stringify(expert.files)]);
  }

  async reviewInstructionEdit(pageId: string, revision: string, file: ExpertFile) {
    const expert = await this.settings(pageId);
    if (file.path !== expert.instructions_path) {
      throw new ExpertPackageError("Choose this Expert's instructions to review.");
    }
    this.verifyToken(revision, this.instructionsRevision(pageId, expert));
    this.validateFileReplacement(expert, file.path, file.content);
    const findings = inspectExpertFiles([file]);
    if (findings.some((finding) => finding.severity === "block")) throw new ExpertPortabilityError(findings);
    return { review_token: this.instructionEditToken(revision, file.content), findings };
  }

  private instructionsRevision(pageId: string, expert: Awaited<ReturnType<GatewayExpertService["settings"]>>): string {
    const file = expert.files.find((entry) => entry.path === expert.instructions_path)!;
    return this.token(["instructions-revision", pageId, expert.record.instance_id, file.path, file.content]);
  }

  private instructionEditToken(revision: string, content: string): string {
    return this.token(["instruction-edit", revision, content]);
  }

  async chatContext(pageId: string) {
    const expert = await this.settings(pageId);
    const file = expert.files.find((entry) => entry.path === expert.instructions_path)!;
    const instanceId = expert.record.instance_id;
    const openingQuestion = expert.metadata.welcome?.opening_question;
    const packageRevision = this.packageRevision(pageId, expert);
    const taskSkills = expert.skills.filter((skill) => skill.path !== file.path);
    const packageFiles = expertResourcePaths(expert);
    return { file, instanceId, packageRevision, openingQuestion, taskSkills, packageFiles };
  }

  async sharedGuidance(compact = false): Promise<string> {
    const [skills, pageWork, sources] = await Promise.all([
      this.readStarterGuidance(EXPERT_SKILL_GUIDANCE_PATH),
      this.readStarterGuidance(EXPERT_PAGE_GUIDANCE_PATH),
      this.readStarterGuidance(EXPERT_SOURCE_GUIDANCE_PATH),
    ]);
    if (!compact || !pageWork) return [skills, pageWork, sources].filter(Boolean).join("\n\n");
    const sections = pageWorkSections(pageWork);
    if (!sections.length) return [skills, pageWork, sources].filter(Boolean).join("\n\n");
    const profileSection = sections.find(({ heading }) => heading === "Record confirmed Profile facts");
    const deferredPageWork = [
      profileSection?.content,
      `Keep advice in chat unless the owner authorized a write. Use the current Goals, Plan, Profile, or Journal results relevant to the request. Before a page-file save, change, correction, repair, or verification, request the applicable heading from ${EXPERT_PAGE_GUIDANCE_PATH} using page_work_section with include: []. Headings: ${sections.map(({ heading }) => heading).join("; ")}.`,
    ].filter(Boolean).join("\n\n");
    return [skills, deferredPageWork, sources].filter(Boolean).join("\n\n");
  }

  async pageWorkGuidance(heading: string) {
    const sections = pageWorkSections(await this.readStarterGuidance(EXPERT_PAGE_GUIDANCE_PATH));
    return sections.find((section) => section.heading === heading) ?? { headings: sections.map((section) => section.heading) };
  }

  private async readStarterGuidance(relativePath: string): Promise<string> {
    const target = resolveMemoryPath(this.memoryRoot, relativePath);
    try {
      const details = await lstat(target);
      if (!details.isFile() || details.nlink !== 1 || details.size > 64 * 1024
          || await realpath(target) !== path.join(await realpath(this.memoryRoot), relativePath)) {
        throw new ExpertPackageError("The shared Expert guidance is not a supported Memory file.");
      }
      return await readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  async saveFile(pageId: string, fileName: string, content: string, reviewToken?: string, personalReviewed = false) {
    return this.change(async () => {
      const expert = await this.readSettings(pageId);
      if (fileName === expert.instructions_path) {
        const revision = this.instructionsRevision(pageId, expert);
        this.verifyToken(reviewToken ?? "", this.instructionEditToken(revision, content));
      }
      await this.persistExpertFile(expert, fileName, content, Boolean(reviewToken) || personalReviewed);
    });
  }

  async addSkill(pageId: string, draft: { name: string; description: string; instructions: string }, revision: string, personalReviewed = false): Promise<ExpertFile> {
    const [skill] = await this.addSkillFiles(pageId, draft, revision, false, personalReviewed);
    return skill;
  }

  async addChatSkill(pageId: string, draft: {
    name: string; description: string; instructions: string; templates?: { name: string; content: string }[];
  }, revision: string): Promise<ExpertFile[]> {
    return this.addSkillFiles(pageId, draft, revision, true, true);
  }

  private async addSkillFiles(pageId: string, draft: {
    name: string; description: string; instructions: string; templates?: { name: string; content: string }[];
  }, revision: string, requireUnusedName: boolean, personalReviewed: boolean): Promise<[ExpertFile, ...ExpertFile[]]> {
    return this.change(async () => {
      const expert = await this.readSettings(pageId);
      this.verifyToken(revision, this.packageRevision(pageId, expert));
      const base = slug(draft.name);
      const names = new Set(expert.skills.map((skill) => skill.name));
      let name = base;
      if (requireUnusedName && names.has(name)) {
        throw new ExpertPackageError("A skill with this name already exists. To change it, open Page Settings.");
      }
      for (let number = 2; names.has(name); number += 1) {
        const suffix = `-${number}`;
        name = base.slice(0, 64 - suffix.length).replace(/-+$/u, "") + suffix;
      }
      const files = newExpertSkillFiles(name, draft.description, draft.instructions, { templates: draft.templates });
      const skillPath = path.posix.dirname(files[0].path);
      validateExpertFiles([...expert.files, ...files]);
      requirePortableExpertFiles(files, personalReviewed);

      const root = await this.packageRoot(expert.record.instance_id);
      const folder = path.join(root, skillPath);
      const staging = await mkdtemp(path.join(path.dirname(root), ".skill-add-"));
      try {
        for (const file of files) {
          await writeMemoryFileAtomically(path.join(staging, file.path.slice(skillPath.length + 1)), file.content);
        }
        await rename(staging, folder);
        try {
          await commitMemoryPathWithNewFiles(this.memoryRoot, `Add Expert skill ${name}`, `plugins/${expert.record.instance_id}/package/${skillPath}`);
        } catch {
          await rm(folder, { recursive: true, force: true });
          throw new ExpertPackageError("BrainDrive couldn’t record this skill in Memory history. Your draft is still open.");
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
      return files;
    });
  }

  async removeSkill(pageId: string, name: string, revision: string): Promise<void> {
    return this.change(async () => {
      const expert = await this.readSettings(pageId);
      this.verifyToken(revision, this.packageRevision(pageId, expert));
      const skill = expert.skills.find((entry) => entry.name === name);
      if (!skill || skill.path === expert.instructions_path) {
        throw new ExpertPackageError("Choose an additional skill. The Expert’s main instructions must stay in the package.");
      }
      const folder = path.posix.dirname(skill.path);
      validateExpertFiles(expert.files.filter((file) => !file.path.startsWith(`${folder}/`)));

      const root = await this.packageRoot(expert.record.instance_id);
      const original = path.join(root, folder);
      const memoryPath = `plugins/${expert.record.instance_id}/package/${folder}`;
      // Snapshot any file edits made directly in Memory before removing the whole skill.
      await commitMemoryPathWithNewFiles(this.memoryRoot, `Record Expert skill ${name}`, memoryPath);
      const staging = await mkdtemp(path.join(path.dirname(root), ".skill-remove-"));
      const saved = path.join(staging, "skill");
      await rename(original, saved);
      try {
        await commitMemoryChange(this.memoryRoot, `Remove Expert skill ${name}`, memoryPath);
      } catch {
        await rename(saved, original);
        await rm(staging, { recursive: true, force: true });
        throw new ExpertPackageError("BrainDrive couldn’t record the removal in Memory history. The skill is still available.");
      }
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    });
  }

  async saveInstructionChange(pageId: string, expected: { instanceId: string; file: ExpertFile }, content: string) {
    return this.change(async () => {
      const expert = await this.readSettings(pageId);
      const current = expert.files.find((file) => file.path === expert.instructions_path);
      if (expert.record.instance_id !== expected.instanceId || current?.path !== expected.file.path
          || current.content !== expected.file.content) {
        throw new ExpertPackageError("The Expert changed while this proposal was open. Review the instructions again.");
      }
      await this.persistExpertFile(expert, current.path, content, true);
    });
  }

  private validateFileReplacement(expert: Awaited<ReturnType<GatewayExpertService["settings"]>>, fileName: string, content: string) {
    if (!expert.files.some((file) => file.path === fileName)) {
      throw new ExpertPackageError("This file is not part of the Expert.");
    }
    const files = expert.files.map((file) => file.path === fileName ? { path: fileName, content } : file);
    if (validateExpertFiles(files).instructions_path !== expert.instructions_path) {
      throw new ExpertPackageError("The Expert’s main instructions must keep their original package name.");
    }
  }

  private async persistExpertFile(expert: Awaited<ReturnType<GatewayExpertService["settings"]>>, fileName: string, content: string, personalReviewed: boolean) {
    this.validateFileReplacement(expert, fileName, content);
    requirePortableExpertFiles([{ path: fileName, content }], personalReviewed);
    const root = await this.packageRoot(expert.record.instance_id);
    const previous = expert.files.find((file) => file.path === fileName)!;
    const target = path.join(root, fileName);
    const staging = { stagingDirectory: path.dirname(root) };
    await writeMemoryFileAtomically(target, content, staging);
    try {
      await commitMemoryPathWithNewFiles(this.memoryRoot, `Update Expert file ${fileName}`, `plugins/${expert.record.instance_id}/package/${fileName}`);
    } catch {
      await writeMemoryFileAtomically(target, previous.content, staging);
      throw new ExpertPackageError("BrainDrive couldn’t record this edit in Memory history. The previous saved text is still active.");
    }
  }

  async reviewExport(pageId: string, options: ExpertExportOptions = {}) {
    const current = await this.settings(pageId);
    const ownerCreated = current.record.acquisition_source === "owner_created";
    let prepared: ReturnType<typeof prepareExpertExport>;
    let notice: string | undefined;
    try {
      prepared = prepareExpertExport(current, ownerCreated, options);
    } catch (error) {
      if (!(error instanceof ExpertPackageLimitError) || !ownerCreated || options.license !== undefined || current.metadata.license !== undefined) {
        throw error;
      }
      prepared = prepareExpertExport(current, ownerCreated, { ...options, license: null });
      notice = `Adding the default MIT license exceeds the package limits. ${error.message} Review is open with no license selected.`;
    }
    const { package: expert, attribution } = prepared;
    const official = !ownerCreated && current.metadata.creator === "BrainDrive"
      ? this.bundledExperts?.packages.get(current.metadata.name)?.files
      : undefined;
    const bundledFiles = new Map(official?.map((file) => [file.path, file.content]));
    const unchangedBundledPaths = new Set(expert.files.filter((file) => bundledFiles.get(file.path) === file.content).map((file) => file.path));
    const findings = inspectExpertFiles(expert.files).map((finding) => {
      if (!finding.secret && finding.severity === "block" && unchangedBundledPaths.has(finding.path)) {
        return { ...finding, severity: "review" as const, message: "This bundled instruction depends on the BrainDrive host." };
      }
      return finding;
    });
    const archive = await writeExpertArchive(expert.files);
    const digest = createHash("sha256").update(archive).digest("hex");
    return {
      expert,
      attribution,
      notice,
      findings,
      digest,
      archive,
      review_token: this.token(["export", pageId, current.record.instance_id, digest]),
    };
  }

  async export(pageId: string, token: string, options: ExpertExportOptions = {}) {
    const review = await this.reviewExport(pageId, options);
    this.verifyToken(token, review.review_token);
    const blocked = review.findings.filter((finding) => finding.severity === "block");
    if (blocked.length) throw new ExpertPortabilityError(blocked);
    return { name: review.expert.metadata.name, archive: review.archive };
  }

  private async finish(
    pageId: string,
    pageName: string,
    files: ExpertFile[],
    acquisitionSource: InstallRecord["acquisition_source"],
    instanceId: string = randomUUID(),
    pageFiles: PageFiles = blankPageFiles,
    draftConversation?: ExpertDraftConversation,
  ): Promise<GatewayProject> {
    const expert = validateExpertFiles(files);
    const instancePath = resolveMemoryPath(this.memoryRoot, `plugins/${instanceId}`);
    const pagePath = resolveMemoryPath(this.memoryRoot, `documents/${pageId}`);
    const before = await lstat(pagePath).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (before) {
      throw new ExpertPackageError("This page already has files. Choose a new blank page.");
    }
    const transactionPath = resolveMemoryPath(this.memoryRoot, `${transactionFolder}/${pageId}.json`);
    await writeMemoryFileAtomically(transactionPath, JSON.stringify({ page_id: pageId, instance_id: instanceId }) + "\n");
    let completed: GatewayProject;
    try {
      await mkdir(instancePath, { recursive: true });
      for (const file of expert.files) {
        await writeMemoryFileAtomically(path.join(instancePath, "package", file.path), file.content);
      }
      const record: InstallRecord = {
        instance_id: instanceId,
        type: "expert",
        package_name: expert.metadata.name,
        acquisition_source: acquisitionSource,
        installed_at: new Date().toISOString(),
        installed_version_label: expert.metadata.version ?? "unversioned",
      };
      await writeMemoryFileAtomically(path.join(instancePath, "install-record.json"), JSON.stringify(record, null, 2) + "\n");
      await writeMemoryFileAtomically(path.join(pagePath, "AGENT.md"), `# ${pageName}\n\nExpert instructions: plugins/${instanceId}/package/${expert.instructions_path}\n`);
      for (const [fileName, content] of pageFiles) {
        await writeMemoryFileAtomically(path.join(pagePath, fileName), content);
      }
      completed = await this.projects.completeExpertPage(pageId, instanceId, pageName, draftConversation);
    } catch (error) {
      await this.removeUncommittedInstall(pageId, instanceId);
      await rm(transactionPath, { force: true });
      throw error;
    }
    await rm(transactionPath, { force: true }).catch(() => {});
    await commitMemoryChange(this.memoryRoot, `Save Expert ${expert.metadata.name}`).catch(() => {});
    return completed;
  }

  private async removeUncommittedInstall(pageId: string, instanceId: string): Promise<void> {
    await rm(resolveMemoryPath(this.memoryRoot, `plugins/${instanceId}`), { recursive: true, force: true });
    const directory = resolveMemoryPath(this.memoryRoot, `documents/${pageId}`);
    const files = new Set<string>(["AGENT.md", "spec.md", ...blankPageFiles.map(([fileName]) => fileName)]);
    const entries = await readdir(directory).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      // A process can stop before an atomic write renames its temporary file.
      const temporaryWrite = /^\.(.+)\.[0-9a-f-]{36}\.tmp$/u.exec(entry);
      if (files.has(entry) || (temporaryWrite && files.has(temporaryWrite[1]!))) {
        await rm(path.join(directory, entry), { force: true });
      }
    }
    await rmdir(directory).catch((error: unknown) => {
      if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTEMPTY"))) {
        throw error;
      }
    });
  }

  private async availableName(desiredName: string): Promise<string> {
    const { projects } = await this.projects.listProjects();
    const existing = new Set(projects.map((page) => page.name.toLowerCase()));
    let name = desiredName;
    for (let number = 2; existing.has(name.toLowerCase()); number += 1) {
      name = `${desiredName} ${number}`;
    }
    return name;
  }

  private async instanceId(pageId: string): Promise<string> {
    const project = await this.projects.getProject(pageId);
    if (!project?.expert_instance_id) {
      throw new ExpertPackageError("This page does not have an Expert.");
    }
    return project.expert_instance_id;
  }

  private async packageRoot(instanceId: string): Promise<string> {
    const expected = path.join(await realpath(this.memoryRoot), "plugins", instanceId, "package");
    if (await realpath(expected) !== expected) {
      throw new ExpertPackageError("The Expert package points outside its expected location.");
    }
    return expected;
  }

  private token(details: string[]): string {
    return createHmac("sha256", this.tokenKey).update(JSON.stringify(details)).digest("hex");
  }

  private verifyToken(received: string, expected: string): void {
    if (!/^[a-f0-9]{64}$/u.test(received) ||
        !timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"))) {
      throw new ExpertPackageError("The Expert changed or the review expired. Review it again.");
    }
  }

  private change<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.pendingChange.then(operation);
    this.pendingChange = pending.then(() => undefined, () => undefined);
    return pending;
  }
}

export async function prepareRestoredExperts(
  stagedRoot: string,
  bundled: BundledExperts | null,
  requireSetup = false,
): Promise<string[]> {
  if (!(await lstat(stagedRoot)).isDirectory()) {
    throw new Error("The restored Memory root must be a directory.");
  }
  for (const relative of ["documents", "preferences", transactionFolder, "plugins"]) {
    const details = await statIfPresent(path.join(stagedRoot, relative));
    if (details && !details.isDirectory()) {
      throw new Error(`The restored ${relative} folder must be a directory.`);
    }
  }
  const manifest = await statIfPresent(path.join(stagedRoot, "documents", "projects.json"));
  if (manifest && !manifest.isFile()) {
    throw new Error("The restored page list must be a file.");
  }
  const setup = await readExpertSetup(stagedRoot);
  if (requireSetup && !setup) {
    throw new Error("This Memory download has no supported Phase 1 Expert setup record.");
  }
  const projects = new GatewayProjectService(stagedRoot);
  const experts = new GatewayExpertService(stagedRoot, projects, bundled);
  await experts.recoverInterruptedInstalls();

  const pluginRoot = path.join(stagedRoot, "plugins");
  const names = await readdir(pluginRoot).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const { projects: pages } = await projects.listProjects();
  const boundPages = pages.filter((page) => page.expert_instance_id);
  const ids = new Set([...names, ...boundPages.map((page) => page.expert_instance_id!)]);
  const omitted = new Set<string>();
  const warnings: string[] = [];

  for (const id of ids) {
    const plugin = path.join(pluginRoot, id);
    const bound = boundPages.filter((page) => page.expert_instance_id === id);
    let label = bound[0]?.name ?? id;
    try {
      if (!(await statIfPresent(plugin))?.isDirectory()) {
        throw new ExpertPackageError("The Expert plugin folder is missing or is not a directory.");
      }
      if (z.uuid().safeParse(id).success || bound.length) {
        const record = await readInstallRecord(plugin, id);
        label = bound[0]?.name ?? record.package_name;
        const root = path.join(plugin, "package");
        if (!(await statIfPresent(root))?.isDirectory()) {
          throw new ExpertPackageError("The Expert package folder is missing or is not a directory.");
        }
        const expert = await readExpertDirectory(root);
        if (expert.metadata.name !== record.package_name) {
          throw new ExpertPackageError("The install record names a different package.");
        }
      } else {
        await readExpertDirectory(plugin);
      }
    } catch (error) {
      if (!(error instanceof ExpertPackageError)) throw error;
      omitted.add(id);
      const safeLabel = label.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 160);
      const reason = error instanceof MissingExpertDeclarationError ? "The package is missing its Expert declaration." : error.message;
      warnings.push(`Left out Expert “${safeLabel}”. ${reason}`);
      await rm(plugin, { recursive: true, force: true });
      for (const page of bound) await projects.deleteProject(page.id);
    }
  }

  if (setup?.status === "in_progress" && bundled) {
    await experts.provisionBundled(bundled, false, omitted);
  }
  return warnings;
}

async function statIfPresent(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function readInstallRecord(plugin: string, id: string): Promise<InstallRecord> {
  const file = path.join(plugin, "install-record.json");
  const details = await statIfPresent(file);
  if (!details?.isFile() || details.nlink !== 1 || details.size > 64 * 1024) {
    throw new ExpertPackageError("The Expert install record is missing or invalid.");
  }
  try {
    const record = installRecordSchema.parse(JSON.parse(await readFile(file, "utf8")));
    if (record.instance_id === id) return record;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError)) throw error;
  }
  throw new ExpertPackageError("The Expert install record is invalid or belongs to a different instance.");
}
