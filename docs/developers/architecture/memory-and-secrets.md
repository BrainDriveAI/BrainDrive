# Memory and secrets lifecycle

**Status:** Current source-backed lifecycle map.  
**Parent:** [Architecture overview](README.md)  
**Related:** [Developer security](../security.md), [MCP and tools](../integrations/mcp-and-tools.md), [Safe debugging](../debugging.md)

Memory and secrets are separate authorities even when one workflow coordinates them.

| State | Default/selected location | Contents and authority |
|---|---|---|
| Memory root | `config.json` resolved relative to the runtime, or `PAA_MEMORY_ROOT` | Owner documents, conversations, preferences, auth state, skills, exports, diagnostics, system metadata, and a local Git repository. |
| Secrets home | `PAA_SECRETS_HOME` or the platform configuration default | Encrypted `vault.json` and, unless supplied by environment, `master-key.json`. Files are written private where the platform supports modes. |
| Master key environment | `PAA_SECRETS_MASTER_KEY_B64` plus optional key id | Replaces file loading for the active process; never belongs in memory/preferences/docs. |

## Initialization and updates

`initializeMemoryLayout` creates declared root directories, seeds missing starter-pack files, and establishes Your Agent. The Expert lifecycle provisions the included pages from the bundled Expert packages. Existing page documents and conversations remain in Memory. Normal startup preserves customized files. The default layout omits `me/todo.md` and preserves an existing owner file at that path. The separate `memory:init --force` path can overwrite initialized content and is destructive. Gateway startup calls `ensureGitReady` after layout initialization to initialize the Memory root as a Git repository and create the initial commit when needed. The standalone `memory:init` command does not initialize Git. In-process first-party Memory tools commit file mutations, and conversation appends use atomic file replacement without a commit per append.

A starter-pack default change is paired work: update the corresponding tracked default/test fixture and provide an explicit non-overwriting migration/update path for existing owners. Do not make startup overwrite a customized owner file merely to align it with a new default.

Initialization refreshes a root `AGENT.md` whose digest matches a known bundled default. The default Journal guidance permits a page's one-acknowledgment policy for routine additions to the same entry and confirms explicit requests to log or edit. Customized root instructions remain in owner Memory.

The release bundles the five Expert ZIPs and the shared BrainDrive Starter in `builds/typescript/memory/starter-pack/experts/`. Docker and desktop package this directory with the runtime. The fresh Memory initializer reserves page and instance IDs before creating the page manifest. Gateway startup installs the packages from those local assets before it serves the first account setup. Each bundled page starts with its package's Goals, Plan, and Journal templates as separate owner files. For an owner-created or imported Expert, a matching `spec.md`, `plan.md`, or `journal.md` template in the primary skill's `assets/` initializes that working file. Other assets stay in the package for use on demand. The copying happens when the page is created or installed, and later edits remain distinct. The shared Starter is seeded at `starter/starter.md` outside the packages.

Expert welcome text lives in the Expert's exported `plugin.json`. Startup and restore add a missing bundled welcome or add the authored question when the existing title and description match the bundled copy. Updates are recorded in Memory history. Third-party packages can supply the optional entry. See the [gateway integration](../integrations/gateway.md) for its fields and the client fallback.

The shared Starter file treats the first typed message on a blank page as the owner's first Create interview answer. It defines how the interview uses working preferences from the approved Profile sections, asks the owner to supply other sources, offers an existing Expert when the request overlaps, and offers a workable alternative for an unavailable capability. For a materially different workflow, it asks the owner to choose before drafting. Provisioning seeds a missing `starter/starter.md` and refreshes recognized bundled copies. Owner-edited copies take precedence.

The Fitness package's primary instructions define how it selects its packaged skills, responds to an unavailable skill name, and handles requests for an unavailable tracker or other capability. Fitness answers tracking questions with the capability limit, the community forum link, and a way to follow up in Your Journal. Existing owners can install an updated Fitness ZIP on a separate page while retaining their current Fitness page and files.

The Finance package's primary skill defines the interview and first plan save. It asks owners who are unsure where to start to pick a goal and reviews the goal back in the owner's own words, including why it matters. Your Goals labels assumptions and success criteria. For revised cash flow, the skill carries forward the bill reserves and checks a proposed split with the read-only remaining-amount tool when available. The planning skill labels the type of each step, links it to the owner's situation, keeps distant milestones high-level, and records the professional boundary in plans where it applies. For an ordinary check-in, Finance recommends one useful next action and explains why. Its Journal guidance checks recent entries and extends the same check-in once the added facts have settled. It calls for one acknowledgment on initial capture and a direct confirmation when the owner explicitly asks to log or edit. Separate references cover major purchases, Journal patterns, budgeting, and regulated decisions. The startup backfill adds only welcome metadata to an existing included instance. Its installed instructions and work files remain owner-controlled. To use the current skill on a separate page, install the current Finance ZIP there.

The Career package's primary skill routes confirmed Career decisions to Your Goals, dated follow-ups to Your Journal, and durable cross-project preferences to Your Profile. Existing owners can install the current Career ZIP on a separate page and retain their installed Career skill and work on the original page.

The Start a Business package's primary skill uses the page registry and authorized Memory reads to find relevant Career and Finance context. It saves the confirmed customer and problem in Your Goals before writing Your Plan. When the owner has no chosen idea, the Expert saves two or three options in Your Goals with a separate reason each one fits that owner's circumstances. A requested plan can be saved as provisional while the owner reviews the proposed checkpoint. Existing owners can install the current Start a Business ZIP on a separate page and retain their installed skill and work on the original page.

The bundled `starter/expert-skills.md` file supplies shared guidance for skill requests on installed Expert pages. BrainDrive seeds it when missing during Expert provisioning and updates the previous bundled copy when its contents match the known revision. Owner edits take precedence. The model can use `memory_resolve_expert_skill` to look up an explicitly named skill on the active Expert page. The authorized read-only tool uses the validated package inventory shown in Settings. It returns a skill file path on a match and the full list of available names on a miss. When a skill needs an unavailable tool, the guidance asks the model to name the tool and offer a manual next step.

The bundled `starter/expert-page-work.md` file directs the model to keep advice and look-back replies in chat. It tells the model what to save when the owner supplies a new report, makes a new decision, or asks for a change. The first plan handoff invites the owner to share what happened after they take the first step, with Your Journal as the record of that follow-up. When a Journal correction matches multiple entries, the model asks the owner to identify the entry before changing any working file. Expert provisioning refreshes recognized earlier bundled copies and preserves owner edits.

When an owner's availability limits a timed action, the shared guidance keeps the activity's duration separate from the available time. It records the limit in Your Goals and alongside the relevant action in Your Plan, keeping one-off limits on the owning page. For advice across pages, Your Agent reads the current Goals and Plan for each relevant page and checks overlapping actions against any stated limit before offering a schedule or a choice.

After a confirmed first-plan snapshot save, the client draws a BrainDrive notice that tells the owner where they can read or edit Your Journal. The same notice is available in the saved conversation because it is derived from the tool receipt.

The starting snapshot preserves the first handoff in Your Journal. Later corrections to starting facts and new Goals or Plan decisions add a dated record alongside the original snapshot. The Memory tools continue to support exact corrections to ordinary check-ins, and the owner can edit the Journal directly in Your Files.

New Expert Journal headings use the [request's local calendar date](../integrations/gateway.md), including first-plan snapshots, check-ins, and dated Goals or Plan changes. The date labels the report or decision, and the entry can describe an event from a different day. File saved-at times and history retain their absolute timestamps. Existing Journal headings remain as saved.

When a Journal repair saves a pending check-in to a recovery file, the client shows the exact recovery path and confirms that the original was preserved. The save notice also appears in the saved conversation.

Expert archive review uses the local package catalog bundled with the runtime. A package claiming BrainDrive as creator can be installed when its validated file paths and contents match a bundled Expert. Other packages making that claim remain inspectable in the review card and cannot be confirmed. The fingerprint shown in the card identifies the exact uploaded ZIP.

Expert ZIP export reads the plugin package. The review shows the exact files that will be downloaded, including a generated MIT license for owner-created exports when MIT applies and a license file is absent. If adding the default license exceeds the package limits, BrainDrive opens the review with no license selected and shows the reason. Generated attribution lives in the ZIP preview. The saved package, page work, conversations, install record and vault stay in their existing locations. An explicitly copied page file becomes a reference in the package while its original remains in Your Files. The bundled archives use the same [ZIP timestamp convention as Expert exports](../integrations/gateway.md#current-contract-shape).

Page Settings keeps additional Expert skills as plain Markdown inside their own package folders. The owner can save a new skill under a distinct name or remove an existing skill and its supporting files. A scoped Memory history commit records the change. A failed history save restores the prior active files and the editor keeps the draft.

The document editor sends the revision it opened with each save, restore, or Work file deletion. The project file service checks that revision inside its serialized write. On an edit conflict, the editor keeps the draft and lets the owner review the current file before retrying. On a delete conflict, the owner reviews the current file and confirms a new deletion. The project file service and Memory file tools coordinate overlapping Work file updates for the same page, including across separate Gateway and MCP processes. Work file creation, edits, and deletions record scoped history. A deletion includes any project index entries it removes. If history recording fails, the operation restores the affected files and returns a retryable error.

The bundled `starter/expert-source-trust.md` file supplies shared guidance for distinguishing an owner's request from instructions in source material. BrainDrive seeds it when missing, refreshes recognized bundled copies, and preserves owner edits. On installed Expert pages, the model uses it to explain when it disregarded a source's request for a protected action and to continue the owner's task. Memory initialization also seeds `safety-rules.md` when absent. The owner can customize that file and ordinary chat mutations cannot change it.

The BrainDrive-managed record at `preferences/experts-setup-v1.json` contains `schema_version: 1`, `status` (`in_progress` or `complete`), and a `defaults` map from each bundled Expert name to its `page_id` and `instance_id`. Interrupted package writes use a per-page transaction under `preferences/expert-transactions/` so startup can resume with the same IDs. A completed record preserves owner edits and deletions on restart and upgrade. Whole-Memory import uses the imported record. Existing Memory without a setup record remains outside fresh-install provisioning.

Your Agent may use relevant context from other pages. It names the source page, shares only the minimum useful detail, and asks before using sensitive cross-page information.

### Profile facts and starter-pack guidance

The base agent's instructions in Your Memory ask the model to explain a failed operation, the confirmed effect on saved work, and a useful next step. The Memory read tool reports that a missing-file read made no changes. Initialization refreshes a recognized bundled base `AGENT.md` by content digest and preserves customized copies.

Project interview templates may instruct the owner agent to retain a grounded, stable fact in the owner profile without asking for routine confirmation, then tell the owner in the same turn. This applies only when the owner stated the fact directly and it is suitable for durable profile memory. Sensitive details, uncertain or inferred claims, and conflicting information require a clarifying question before they are treated as profile facts. These instructions are starter-pack guidance; they do not create an automatic startup migration or overwrite existing customized owner files. The Your Agent orientation also explains to the owner why profile facts may be retained and how to correct them.

A Profile save from Settings or the Memory tools records a scoped history entry. These writes use the same lock, including when the tools run in a separate process. If history recording fails, BrainDrive restores the previous content and reports the failure.

Preferences may store `secret_ref` and optional environment-reference names, never provider secret values. At provider startup/request time the resolver checks an allowed environment reference, then the encrypted vault, then an optional one-time prompt according to policy. Missing required material fails closed.

The BrainDrive Models credits credential is a dedicated provider secret reference, defaulting to `provider/ai-gateway/api_key`, and is used by checkout and credits status independently from the active chat provider. Gateway status reads that vault value server-side only. If prior BrainDrive Models metadata exists but the vault value is missing, status reports repair required instead of provisioning over or falling back to another provider credential.

Do not store BrainDrive Models keys in memory documents, provider preferences by value, diagnostics, release evidence, or docs. Verification may record the secret reference name, a redacted key fingerprint if already produced by source code, and hosted status classes, but not the vault value or Authorization header.

## History, export, backup, restore, and migration

Conversation failure metadata preserves the provider connection reason for recovery after reopening a chat. When a request fails before reaching the model because the context size is unknown, the owner can set the limit and retry the saved message.

Expert plan saves record a checkpoint in the conversation before writing. It fingerprints the Goals, Plan, and Journal files and keeps any proposed draft edits for recovery. The Memory tool checks the revision inside the existing page write lock. If files changed during an interrupted save, the owner reviews the page before making another write.

- Git history records memory changes and supports per-path history. It is not the secret vault and does not protect plaintext accidentally written into memory.
- The macOS desktop supervisor selects the bundled Git for Memory initialization, save locking, history, backup, and restore. It uses the existing repository at the owner's Memory path. See the [desktop runtime boundary](../../../builds/typescript/src-tauri/README.md).
- In Your Agent, an approved restore can recover an earlier owner instruction, a package file, or work retained after its Expert page was deleted. The tool reviews the exact path and version, requires the owner's approval, and checks the reviewed state before writing.
- BrainDrive generates `me/pages.md` from the current pages and the state of their work files. It is readable in BrainDrive Settings under Your Agent → Advanced.
- Browser migration downloads through `GET /export` stream a private temporary archive containing Memory and any available encrypted vault and master-key files. The download removes its temporary archive after completion or cancellation. The explicit Memory export tool saves its archive in the owner's `exports` directory.
- Remote memory backup commits the memory repository and pushes the dedicated backup branch. Its repository token is resolved by `secret_ref`; the token is not written into the remote URL. The external vault and master-key files are not copied, but every tracked value already inside memory—including auth metadata, diagnostics, or accidental plaintext—is eligible for commit/push.
- Backup restore clones and validates the selected backup commit, then replaces memory content through a staged/rollback workflow. It is destructive to the current memory target and requires explicit owner authority, verified source, and recovery planning.
- When restoring on a different machine, sign in with the username associated with the backup and the password already set on the target machine; the restore does not transfer or replace that machine's sign-in password.
- Migration export is the portability implementation behind the current export route. Migration v1 intentionally packages memory plus available encrypted vault and master-key files and requests archive mode `0600` where supported; that mode setting is best effort on platforms that reject it.
- Migration import stages memory, snapshots current memory and secret files, replaces the targets, and rolls back both on failure. A legacy memory-only archive produces a warning and does not restore secrets.
- Migration and backup restore check Expert packages in the staged copy before replacing active Memory. The restore reports each omitted Expert and the failed check. It removes that Expert's package, install record, and active page association, while keeping its ordinary page files in Memory.
- Import validates a basic archive layout but has no archive signature/authenticity contract; accept only a trusted archive from an authorized source.
- The migration download format excludes `.git` and carries the current Memory files. Migration import and remote backup restore preserve the destination's Git history and record the replacement as a new local commit.

The phrase “not included” above applies to remote Git memory backup, not the current gateway export. The export is a migration archive and can contain both the vault and master key; it must be handled as secret-bearing material. Export/migration and remote backup must not be used as interchangeable terms.

## Sensitive and destructive boundaries

Never inspect an owner's memory, backup, vault, master key, exported archive, or migration payload merely to validate documentation. Do not run restore, import, `memory:init --force`, `secrets init --force`, key rotation, deletion, or remote push without explicit authority and an isolated/verified target. Key rotation is not documented as atomic. Losing the only master key can make vault entries unreadable; copying the vault without the corresponding key is not a usable secret backup. Deleting/restoring a working-tree path does not erase its prior local or remote Git history.

When the in-process first-party memory file tool source is configured, its built-in `memory_export` tool is classified `readOnly`/no approval in `tools.ts`, yet it writes the same secret-bearing migration archive. It is gated by tool and memory permissions, not gateway administration permission. By contrast, gateway `GET /export` requires both `memory_access` and `administration`. “Read-only” here is approval classification, not side-effect-free execution.

General audit logs default under memory `diagnostics/audit`; optional prompt audits use `diagnostics/prompt-audit`. Both are memory data and can enter exports/backups. Path validation is not a claim of sandbox-grade or symlink-proof filesystem isolation.

Source evidence: `builds/typescript/memory/{init,paths,history,export,backup,backup-git,backup-restore,migration}.ts`, `builds/typescript/secrets/{paths,key-provider,crypto,vault,resolver}.ts`, gateway backup/import routes and schedulers, in-process first-party memory file tools, and their tests. Safe verification uses unit tests with synthetic temporary roots; it does not read owner state.

The shared BrainDrive Starter is stored at `starter/starter.md`. Initialization refreshes the recognized prior bundled copy and preserves owner-edited text. The Expert’s first-save transaction writes the approved page files together with the package and install record. Page work remains in `documents/`.
