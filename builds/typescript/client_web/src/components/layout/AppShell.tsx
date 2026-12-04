import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Menu } from "lucide-react";
import { createPortal } from "react-dom";

import { openBlankExpertPage, reviewExpertExport, type ExpertExportReview } from "@/api/expert-adapter";
import { getOnboardingStatus } from "@/api/gateway-adapter";
import { buildInterfaceContext, type InterfaceDocumentState } from "@/api/interface-context";
import type { GatewayOnboardingStatus } from "@/api/types";
import ChatPanel from "@/components/chat/ChatPanel";
import DocumentView from "@/components/document/DocumentView";
import { ExpertPage, ExpertReviewCard, ExpertSavedNotice, isExpertShareCommand, ShareExpertCard, type ExpertPageView } from "@/components/experts/ExpertPage";
import SettingsModal from "@/components/settings/SettingsModal";
import { useProjects } from "@/hooks/useProjects";
import { ROOT_AGENT_PROJECT_ID, isRootAgentProjectId } from "@/lib/rootAgent";
import type { ProjectFile } from "@/types/ui";

import Sidebar from "./Sidebar";

type AppShellProps = {
  children?: ReactNode;
  deploymentMode?: "local" | "managed";
  installMode?: "dev" | "local" | "prod" | "unknown";
  installLocation?: "local" | "managed" | "unknown";
  appVersion?: string;
  onLogout?: () => void;
};

type PendingDocumentNavigation =
  | { kind: "back" }
  | { kind: "file"; file: ProjectFile }
  | { kind: "expert-view"; view: ExpertPageView; openInstructions: boolean }
  | { kind: "new-page" }
  | { kind: "select-page"; pageId: string }
  | null;

const installedExpertIntroKey = "braindrive.pendingExpertIntroductions";

function readPendingExpertIntroductions(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(installedExpertIntroKey) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function needsModelSetup(status: GatewayOnboardingStatus): boolean {
  const activeId = status.active_provider_profile ?? status.default_provider_profile;
  const provider = status.providers.find((entry) => entry.profile_id === activeId);
  return status.onboarding_required || Boolean(provider && provider.provider_id.toLowerCase() !== "ollama" && provider.credential_mode === "unset");
}

export default function AppShell({
  children,
  deploymentMode = "local",
  installMode = "unknown",
  installLocation = "unknown",
  appVersion = "unknown",
  onLogout,
}: AppShellProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [modelSetupNeeded, setModelSetupNeeded] = useState(false);
  const [expertView, setExpertView] = useState<ExpertPageView>("chat");
  const [openExpertInstructions, setOpenExpertInstructions] = useState(false);
  const [savedExpertPages, setSavedExpertPages] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingExpertIntroductions, setPendingExpertIntroductions] = useState(readPendingExpertIntroductions);
  const [updatedExpertInstructions, setUpdatedExpertInstructions] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [expertInterview, setExpertInterview] = useState<"create" | "typed" | null>(null);
  const [modelSetupPage, setModelSetupPage] = useState<string | null>(null);
  const [startExpertInstall, setStartExpertInstall] = useState(false);
  const [shareReview, setShareReview] = useState<{ pageId: string; review: ExpertExportReview } | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const pendingShareRequest = useRef<AbortController | null>(null);
  const [creatingPage, setCreatingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<ProjectFile | null>(null);
  const [activeDocumentState, setActiveDocumentState] = useState<InterfaceDocumentState>("viewing");
  const [hasUnsavedDocumentChanges, setHasUnsavedDocumentChanges] = useState(false);
  const [pendingDocumentNavigation, setPendingDocumentNavigation] = useState<PendingDocumentNavigation>(null);
  const [mobileHeaderHeight, setMobileHeaderHeight] = useState(0);
  const stableAppHeightRef = useRef(0);
  const mobileHeaderRef = useRef<HTMLDivElement | null>(null);
  const {
    projects,
    selectedProjectId,
    selectedProject,
    projectFiles,
    isLoadingProjects,
    isLoadingFiles,
    filesError,
    activeConversationId,
    selectProject,
    deselectProject,
    refreshProjects,
    refreshSelectedProjectFiles
  } = useProjects();

  const messageMetadata = {
    client: "web",
    ...(selectedProjectId !== null ? { project: selectedProjectId } : {}),
    interface_context: buildInterfaceContext({
      projectId: selectedProjectId,
      projectName: selectedProject?.name,
      document: activeFile
        ? {
            name: activeFile.name,
            path: activeFile.path,
            state: activeDocumentState,
          }
        : null,
    }),
  };
  const chatDraftKey = selectedProjectId ?? null;
  const isExpertPage = selectedProject?.expertInstanceId !== undefined;
  const updatedInstructions = selectedProject ? updatedExpertInstructions.get(selectedProject.id) : undefined;
  const showShareReview = shareReview && shareReview.pageId === selectedProject?.id;
  const showSavedNotice = Boolean(selectedProject?.expertInstanceId && savedExpertPages.has(selectedProject.id));
  const liveReviewOutcome = showShareReview ? undefined
    : updatedInstructions ? `Updated: ${updatedInstructions}`
    : showSavedNotice ? "Your Expert is saved." : undefined;
  const blankInterview = expertInterview ?? (activeConversationId ? "typed" : null);
  const showModelSetupReply = modelSetupNeeded && modelSetupPage === (selectedProjectId ?? ROOT_AGENT_PROJECT_ID);

  useEffect(() => {
    try {
      sessionStorage.setItem(installedExpertIntroKey, JSON.stringify([...pendingExpertIntroductions]));
    } catch {
      // The current page can still show its introduction when browser storage is unavailable.
    }
  }, [pendingExpertIntroductions]);

  // Send heartbeat to gateway every 5 minutes in managed mode so the idle
  // monitor knows the user is still active and won't stop the container.
  useEffect(() => {
    if (deploymentMode !== "managed") return;

    const HEARTBEAT_INTERVAL = 5 * 60 * 1000; // 5 minutes

    function sendHeartbeat() {
      fetch("/api/gateway/containers/heartbeat", { method: "POST" }).catch(() => {});
    }

    // Send immediately on mount, then every 5 minutes
    sendHeartbeat();
    const id = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL);
    return () => clearInterval(id);
  }, [deploymentMode]);

  // Auto-open settings if BrainDrive Models is active but has no API key
  useEffect(() => {
    if (deploymentMode !== "local") return;
    let cancelled = false;
    void getOnboardingStatus().then((status) => {
      if (cancelled) return;
      const required = needsModelSetup(status);
      setModelSetupNeeded(required);
      if (required) {
        setIsSettingsOpen(true);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [deploymentMode]);

  useEffect(() => {
    setActiveFile(null);
    setActiveDocumentState("viewing");
    setHasUnsavedDocumentChanges(false);
    setPendingDocumentNavigation(null);
    setExpertView("chat");
    setOpenExpertInstructions(false);
    setExpertInterview(null);
    setStartExpertInstall(false);
    setShareReview(null);
    setShareError(null);
  }, [selectedProjectId]);

  useEffect(() => () => pendingShareRequest.current?.abort(), [selectedProjectId, activeConversationId, expertView, activeFile]);

  useEffect(() => {
    if (!mobileHeaderRef.current) {
      return;
    }

    const element = mobileHeaderRef.current;

    function reportHeight() {
      setMobileHeaderHeight(Math.ceil(element.getBoundingClientRect().height));
    }

    reportHeight();

    const observer = new ResizeObserver(reportHeight);
    observer.observe(element);

    return () => {
      observer.disconnect();
      setMobileHeaderHeight(0);
    };
  }, []);

  useEffect(() => {
    function hasFocusedTextInput() {
      const activeElement = document.activeElement;

      if (!(activeElement instanceof HTMLElement)) {
        return false;
      }

      return (
        activeElement instanceof HTMLTextAreaElement ||
        (activeElement instanceof HTMLInputElement &&
          !["checkbox", "radio", "file", "button", "submit"].includes(activeElement.type))
      );
    }

    function syncAppHeight() {
      const layoutHeight = window.innerHeight;
      const viewport = window.visualViewport;
      const visibleHeight = viewport
        ? Math.max(0, viewport.height + viewport.offsetTop)
        : layoutHeight;
      const keyboardInset = Math.max(0, layoutHeight - visibleHeight);
      const keyboardOpen = hasFocusedTextInput() && keyboardInset > 120;

      if (!keyboardOpen) {
        stableAppHeightRef.current = layoutHeight;
      }

      const nextAppHeight = stableAppHeightRef.current || layoutHeight;

      document.documentElement.style.setProperty("--app-height", `${nextAppHeight}px`);
      document.documentElement.style.setProperty(
        "--keyboard-inset",
        `${keyboardOpen ? keyboardInset : 0}px`
      );
    }

    syncAppHeight();
    window.addEventListener("resize", syncAppHeight);
    window.visualViewport?.addEventListener("resize", syncAppHeight);
    window.visualViewport?.addEventListener("scroll", syncAppHeight);
    window.addEventListener("focusin", syncAppHeight);
    window.addEventListener("focusout", syncAppHeight);

    return () => {
      window.removeEventListener("resize", syncAppHeight);
      window.visualViewport?.removeEventListener("resize", syncAppHeight);
      window.visualViewport?.removeEventListener("scroll", syncAppHeight);
      window.removeEventListener("focusin", syncAppHeight);
      window.removeEventListener("focusout", syncAppHeight);
    };
  }, []);

  function handleFileClick(file: ProjectFile) {
    if (activeFile?.path !== file.path && hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "file", file });
      return;
    }

    setActiveFile(file);
    setActiveDocumentState("viewing");
    setHasUnsavedDocumentChanges(false);
  }

  function handleReturnToChat() {
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "back" });
      return;
    }

    setActiveFile(null);
    setActiveDocumentState("viewing");
    setHasUnsavedDocumentChanges(false);
  }

  function navigateExpertView(view: ExpertPageView, openInstructions = false) {
    if (view === expertView && !activeFile) {
      return;
    }
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "expert-view", view, openInstructions });
      return;
    }

    setExpertView(view);
    setOpenExpertInstructions(openInstructions);
    handleReturnToChat();
  }

  function handleSelectPage(pageId: string) {
    if (pageId === selectedProjectId) {
      return;
    }
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "select-page", pageId });
      return;
    }
    selectProject(pageId);
  }

  function discardDocumentChangesAndNavigate() {
    const pending = pendingDocumentNavigation;
    setPendingDocumentNavigation(null);
    setHasUnsavedDocumentChanges(false);

    setActiveFile(pending?.kind === "file" ? pending.file : null);
    setActiveDocumentState("viewing");
    if (pending?.kind === "expert-view") {
      setExpertView(pending.view);
      setOpenExpertInstructions(pending.openInstructions);
    }
    if (pending?.kind === "new-page") {
      void handleNewPage();
    }
    if (pending?.kind === "select-page") {
      selectProject(pending.pageId);
    }
  }

  async function handleNewPage() {
    if (creatingPage) {
      return;
    }
    setCreatingPage(true);
    setPageError(null);
    try {
      const page = await openBlankExpertPage();
      refreshProjects();
      selectProject(page.id);
      setExpertView("chat");
      setIsMobileSidebarOpen(false);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Couldn't open a new page.");
    } finally {
      setCreatingPage(false);
    }
  }

  function confirmExpertSave(pageId: string) {
    refreshProjects();
    setSavedExpertPages((pages) => new Set([...pages, pageId]));
  }

  function handleExpertSaved(action: "created" | "installed") {
    if (action === "created" && selectedProjectId) {
      confirmExpertSave(selectedProjectId);
    } else {
      refreshProjects();
    }
    if (action === "installed" && selectedProjectId) {
      setModelSetupPage(null);
      setPendingExpertIntroductions((pages) => new Set([...pages, selectedProjectId]));
      refreshModelSetupStatus();
    }
    void refreshSelectedProjectFiles().catch(() => {});
    setStartExpertInstall(false);
    setExpertView("chat");
  }

  function refreshModelSetupStatus() {
    void getOnboardingStatus().then((status) => setModelSetupNeeded(needsModelSetup(status))).catch(() => {});
  }

  function handleComposerCommand(message: string, includesTransferredText: boolean): boolean {
    if (!selectedProject?.expertInstanceId || !isExpertShareCommand(message)) return false;
    if (includesTransferredText) {
      setShareError("Pasted or dropped text can’t open the export review. Type your request or use Page Settings.");
      return true;
    }
    setShareError(null);
    setShareReview(null);
    pendingShareRequest.current?.abort();
    const request = new AbortController();
    pendingShareRequest.current = request;
    const pageId = selectedProject.id;
    void reviewExpertExport(pageId, undefined, request.signal).then((review) => {
      if (!request.signal.aborted) setShareReview({ pageId, review });
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setShareError(error instanceof Error ? error.message : "BrainDrive couldn’t open the export review.");
    }).finally(() => {
      if (pendingShareRequest.current === request) pendingShareRequest.current = null;
    });
    return true;
  }

  function handleConversationComplete() {
    refreshProjects();

    if (!selectedProjectId || isRootAgentProjectId(selectedProjectId)) {
      return;
    }
    setPendingExpertIntroductions((pages) => {
      if (!pages.has(selectedProjectId)) return pages;
      const next = new Set(pages);
      next.delete(selectedProjectId);
      return next;
    });

    void (async () => {
      try {
        const nextFiles = await refreshSelectedProjectFiles();
        setActiveFile((current) => {
          if (!current) {
            return current;
          }

          return nextFiles.find((file) => file.path === current.path) ?? null;
        });
      } catch {
        // Keep the chat result visible if a background file refresh fails.
      }
    })();
  }

  const documentContent = activeFile && selectedProject ? (
    <DocumentView
      key={`${selectedProject.id}:${activeFile.path}`}
      projectId={selectedProject.id}
      projectName={selectedProject.name}
      file={activeFile}
      onBack={handleReturnToChat}
      backLabel={isExpertPage ? "Back to Your Files" : undefined}
      showProjectName={!isExpertPage}
      expertPage={isExpertPage}
      onFileChanged={() => { void refreshSelectedProjectFiles().catch(() => {}); }}
      onStateChange={setActiveDocumentState}
      onDirtyChange={setHasUnsavedDocumentChanges}
      navigationGuardHandledByParent
    />
  ) : undefined;

  const modelSetupReply = (showModelSetupReply || (modelSetupNeeded && selectedProject?.expertInstanceId === null && !blankInterview)) ? (
    <ExpertReviewCard label="From BrainDrive" tone="plain">
      <div aria-live="polite" className="space-y-3">
        <h2 className="font-heading text-base text-bd-text-heading">Choose a model to get started</h2>
        <p>Set up a model in BrainDrive Settings to send a message.</p>
      </div>
      <button type="button" onClick={() => setIsSettingsOpen(true)}
        className="min-h-11 rounded-md border border-bd-border px-3 py-2 text-sm text-bd-text-primary">
        Open Settings
      </button>
    </ExpertReviewCard>
  ) : undefined;
  const expertContent = selectedProject && isExpertPage &&
      (expertView !== "chat" || (selectedProject.expertInstanceId === null && (!blankInterview || startExpertInstall))) ? (
    <ExpertPage
      key={`${selectedProject.id}:${expertView}`}
      page={selectedProject}
      view={expertView}
      files={projectFiles}
      loadingFiles={isLoadingFiles}
      filesError={Boolean(filesError)}
      openFile={handleFileClick}
      onBack={() => navigateExpertView("chat")}
      onDirtyChange={setHasUnsavedDocumentChanges}
      onSaved={handleExpertSaved}
      openInstructions={openExpertInstructions}
      setupReply={modelSetupReply}
      onFilesChanged={refreshSelectedProjectFiles}
      startInstall={startExpertInstall}
      onInstall={() => {
        setStartExpertInstall(true);
        setExpertInterview(null);
        navigateExpertView("chat");
      }}
      onCancelInstall={() => setStartExpertInstall(false)}
      onShare={(review) => {
        setShareError(null);
        setShareReview({ pageId: selectedProject.id, review });
        navigateExpertView("chat");
      }}
      onCreate={() => {
        setStartExpertInstall(false);
        setExpertView("chat");
        setModelSetupPage(null);
        setExpertInterview("create");
      }}
      onDeleted={() => {
        deselectProject();
        refreshProjects();
      }}
    />
  ) : undefined;
  const pageNavigation = {
    expertView,
    onNewPage: () => {
      if (hasUnsavedDocumentChanges) {
        setPendingDocumentNavigation({ kind: "new-page" });
      } else {
        void handleNewPage();
      }
    },
    onExpertView: navigateExpertView,
  };

  const appShellVars = {
    "--mobile-header-height": `${mobileHeaderHeight}px`
  } as CSSProperties;

  const mobileHeader = typeof document === "undefined"
    ? null
    : createPortal(
        <div className="pointer-events-none fixed inset-x-0 top-0 z-30 md:hidden">
          <div
            ref={mobileHeaderRef}
            className="pointer-events-auto flex items-center gap-3 border-b border-bd-border bg-bd-bg-primary/95 px-4 py-3 backdrop-blur-sm"
            style={{
              paddingTop: "max(0.75rem, var(--safe-area-top))",
              paddingLeft: "max(1rem, var(--safe-area-left))",
              paddingRight: "max(1rem, var(--safe-area-right))"
            }}
          >
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => {
                setIsMobileSidebarOpen(true);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-md text-bd-text-secondary transition-all duration-200 hover:bg-bd-bg-hover"
            >
              <Menu size={18} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Go to BrainDrive home"
              onClick={() => handleSelectPage(ROOT_AGENT_PROJECT_ID)}
              className="cursor-pointer bg-transparent p-0"
            >
              <img src="/braindrive-logo.svg" alt="BrainDrive" className="h-5 w-auto" />
            </button>
          </div>
        </div>,
        document.body
      );

  return (
    <div
      className="flex overflow-hidden bg-bd-bg-chat text-bd-text-primary"
      style={{ height: "var(--app-height)", maxHeight: "var(--app-height)" }}
    >
      <div className="hidden md:flex md:shrink-0">
        <Sidebar
          isCollapsed={isCollapsed}
          onToggle={() => {
            setIsCollapsed((current) => !current);
          }}
          projects={projects}
          selectedProjectId={selectedProjectId}
          selectedProject={selectedProject}
          isLoadingProjects={isLoadingProjects}
          onSelectProject={handleSelectPage}
          {...pageNavigation}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onLogout={() => onLogout?.()}
          tier={deploymentMode === "managed" ? "concierge" : "local"}
        />
      </div>

      {isMobileSidebarOpen ? (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true">
          <button
            type="button"
            aria-label="Close sidebar backdrop"
            onClick={() => {
              setIsMobileSidebarOpen(false);
            }}
            className="absolute inset-0 bg-black/50"
          />
          <div className="absolute left-0 top-0 h-full w-[300px] transform transition-transform duration-300">
            <Sidebar
              isCollapsed={false}
              onToggle={() => {}}
              projects={projects}
              selectedProjectId={selectedProjectId}
              selectedProject={selectedProject}
              isLoadingProjects={isLoadingProjects}
              onSelectProject={handleSelectPage}
              {...pageNavigation}
              onOpenSettings={() => {
                setIsMobileSidebarOpen(false);
                setIsSettingsOpen(true);
              }}
              onLogout={() => onLogout?.()}
              tier={deploymentMode === "managed" ? "concierge" : "local"}
              onClose={() => {
                setIsMobileSidebarOpen(false);
              }}
            />
          </div>
        </div>
      ) : null}

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bd-bg-primary" style={appShellVars}>
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden pt-[var(--mobile-header-height)] md:pt-0"
        >
          {pageError ? <p role="alert" className="px-4 py-2 text-sm text-red-400">{pageError}</p> : null}
          {shareError && expertView === "chat" ? <p role="alert" className="px-4 py-2 text-sm text-red-400">{shareError}</p> : null}
          {selectedProject && isExpertPage ? (
            <div aria-label="Current place" className="shrink-0 px-4 pb-2 pt-3 sm:px-8 md:px-4 md:pb-3 md:pt-5">
              <p className="font-heading text-sm font-semibold text-bd-text-heading">{selectedProject.expertInstanceId === null ? "New page" : selectedProject.name}</p>
            </div>
          ) : null}
          {children ?? (
            <ChatPanel
              activeConversationId={activeConversationId}
              activeProjectId={selectedProjectId}
              activeProjectName={selectedProject?.name ?? null}
              draftKey={chatDraftKey}
              isEmpty={activeConversationId === null}
              onConversationComplete={handleConversationComplete}
              onExpertDraftSaved={confirmExpertSave}
              onExpertInstructionsChanged={(pageId, wording) => {
                setUpdatedExpertInstructions((changes) => new Map(changes).set(pageId, wording));
              }}
              messageMetadata={messageMetadata}
              contentOverride={documentContent ?? expertContent}
              showCurrentPlace={!isExpertPage}
              showComposer={(!selectedProjectId || Boolean(selectedProject)) && (!isExpertPage || !hasUnsavedDocumentChanges)}
              expertInstallIntro={selectedProject?.expertInstanceId && pendingExpertIntroductions.has(selectedProject.id)
                ? { needsModelSetup: modelSetupNeeded } : undefined}
              liveReviewOutcome={liveReviewOutcome}
              onOpenExpertInstructions={selectedProject?.expertInstanceId
                ? () => navigateExpertView("settings", true) : undefined}
              hostContent={showShareReview ? (
                <ShareExpertCard page={selectedProject} review={shareReview.review} onCancel={() => setShareReview(null)} />
              ) : updatedInstructions ? (
                <p role="status" className="whitespace-pre-wrap break-words text-sm text-bd-text-primary">{liveReviewOutcome}</p>
              ) : showSavedNotice ? (
                <ExpertSavedNotice onOpenInstructions={() => navigateExpertView("settings", true)} />
              ) : modelSetupReply ?? (selectedProject?.expertInstanceId === null && blankInterview ? (
                <ExpertReviewCard label="From BrainDrive" tone="plain">
                  <p>{blankInterview === "typed"
                    ? "Got it. Here's what an Expert can do today:"
                    : "Let's create your Expert. Here's what an Expert can do today:"}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    <li>Follow your instructions: what it's for, how it works with you, how it talks</li>
                    <li>Work from files you give it, like a price list, your notes or a checklist</li>
                    <li>Learn how you like a task done and do it that way every time</li>
                    <li>Use what's already in your BrainDrive.</li>
                  </ul>
                  <p>
                    <span>Coming later: looking things up on the web, connecting to your other apps, and working on its own.</span>{" "}
                    <a href="https://community.braindrive.ai" target="_blank" rel="noreferrer"
                      className="text-bd-amber underline underline-offset-2">BrainDrive community forum</a>
                  </p>
                  <p>{blankInterview === "create"
                    ? "What would you like it to help with?"
                    : "Let me ask a couple of questions to shape it."}</p>
                  {modelSetupNeeded ? (
                    <>
                      <p>Set up a model in BrainDrive Settings to continue the interview.</p>
                      <button type="button" onClick={() => setIsSettingsOpen(true)}
                        className="min-h-11 rounded-md border border-bd-border px-3 py-2 text-sm text-bd-text-primary">
                        Open Settings
                      </button>
                    </>
                  ) : null}
                </ExpertReviewCard>
              ) : undefined)}
              onComposerCommand={expertView === "chat" && !activeFile ? handleComposerCommand : undefined}
              canSaveExpertSkill={Boolean(selectedProject?.expertInstanceId && expertView === "chat" && !activeFile)}
              onSendMessage={() => {
                setShareError(null);
                if (modelSetupNeeded) {
                  setModelSetupPage(selectedProjectId ?? ROOT_AGENT_PROJECT_ID);
                  navigateExpertView("chat");
                  return false;
                }
                if (selectedProject?.expertInstanceId === null && !expertInterview) {
                  setExpertInterview("typed");
                }
                navigateExpertView("chat");
              }}
              onOpenSettings={() => setIsSettingsOpen(true)}
            />
          )}
        </div>
      </main>

      {isSettingsOpen && (
        <SettingsModal
          mode={deploymentMode}
          installMode={installMode}
          installLocation={installLocation}
          appVersion={appVersion}
          modelSetupNeeded={modelSetupNeeded}
          onClose={() => {
            setIsSettingsOpen(false);
            refreshModelSetupStatus();
          }}
        />
      )}
      {pendingDocumentNavigation ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-shell-discard-document-heading"
        >
          <div className="w-full max-w-md rounded-2xl border border-bd-border bg-bd-bg-secondary p-5 shadow-2xl">
            <h2 id="app-shell-discard-document-heading" className="text-base font-medium text-bd-text-heading">
              Keep your unsaved changes?
            </h2>
            <p className="mt-2 text-sm text-bd-text-secondary">
              Your changes are still here. Choose Keep editing or discard them before leaving this document.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDocumentNavigation(null)}
                className="rounded-lg px-3 py-2 text-sm text-bd-text-secondary hover:bg-bd-bg-hover hover:text-bd-text-heading"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={discardDocumentChangesAndNavigate}
                className="rounded-lg bg-bd-amber px-3 py-2 text-sm font-medium text-bd-bg-primary hover:bg-bd-amber-hover"
              >
                Discard and continue
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {mobileHeader}
    </div>
  );
}
