import { Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Menu } from "lucide-react";
import { createPortal } from "react-dom";

import { openBlankExpertPage, reviewExpertExport, type ExpertExportReview } from "@/api/expert-adapter";
import { getCreditsStatus, getOnboardingStatus } from "@/api/gateway-adapter";
import { buildInterfaceContext, type InterfaceDocumentState } from "@/api/interface-context";
import type { GatewayOnboardingStatus } from "@/api/types";
import { ComposerDock } from "@/components/chat/ComposerDock";
import ChatPanel from "@/components/chat/ChatPanel";
import DocumentView from "@/components/document/DocumentView";
import { ExpertPage, ExpertReviewCard, isExpertShareCommand, ShareExpertCard, type ExpertPageView } from "@/components/experts/ExpertPage";
import { hasConfiguredProvider, hasSpendableCredits, localReviewEnabled } from "@/components/onboarding/providerReadiness";
import { ReviewNavigation, ReviewStart } from "@/components/onboarding/reviewEntry";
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
  | { kind: "close-editor"; close: () => void }
  | { kind: "file"; file: ProjectFile }
  | { kind: "expert-view"; view: ExpertPageView }
  | { kind: "new-page" }
  | { kind: "start-expert" }
  | { kind: "select-page"; pageId: string; view?: ExpertPageView }
  | null;

function needsModelSetup(status: GatewayOnboardingStatus): boolean {
  const activeId = status.active_provider_profile ?? status.default_provider_profile;
  const provider = status.providers.find((entry) => entry.profile_id === activeId);
  return status.onboarding_required || Boolean(provider && provider.provider_id.toLowerCase() !== "ollama" && provider.credential_mode === "unset");
}

async function checkModelSetup(firstRun: boolean) {
  const status = await getOnboardingStatus();
  if (!firstRun) return needsModelSetup(status);
  if (!hasConfiguredProvider(status)) return true;
  const selected = status.active_provider_profile ?? status.default_provider_profile;
  const provider = status.providers.find((p) => p.profile_id === selected);
  return provider?.provider_id === "braindrive-models" && !hasSpendableCredits(await getCreditsStatus());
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
  const firstRun = Boolean(ReviewNavigation && ReviewStart && deploymentMode === "local"
    && new URLSearchParams(window.location.search).get("onboarding") === "first-run");
  const [showStart, setShowStart] = useState(firstRun);
  const [startDraft, setStartDraft] = useState("");
  const [agentDraft, setAgentDraft] = useState("");
  const setupGeneration = useRef(0);
  const pageOpening = useRef(false);
  const [setupChecked, setSetupChecked] = useState(!firstRun);
  const firstRequest = useRef<{ pageId: string; text: string } | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [modelSetupNeeded, setModelSetupNeeded] = useState(firstRun);
  const [expertView, setExpertView] = useState<ExpertPageView>("chat");
  const [manuallySavedExperts, setManuallySavedExperts] = useState<ReadonlySet<string>>(() => new Set());
  const [startingExpertPageId, setStartingExpertPageId] = useState<string | null>(null);
  const [writingExpertDraft, setWritingExpertDraft] = useState(false);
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
  const nextPageSettings = useRef<string | null>(null);
  const [mobileHeaderHeight, setMobileHeaderHeight] = useState(0);
  const stableAppHeightRef = useRef(0);
  const mobileHeaderRef = useRef<HTMLDivElement | null>(null);
  const {
    projects,
    selectedProjectId,
    selectedProject,
    projectFiles,
    isLoadingProjects,
    projectsError,
    isLoadingFiles,
    filesError,
    activeConversationId,
    selectProject,
    deselectProject,
    refreshProjects,
    refreshSelectedProjectFiles,
    renamePage,
  } = useProjects();

  const messageMetadata = {
    client: "web",
    ...(selectedProjectId !== null ? { project: selectedProjectId } : {}),
    ...(selectedProject?.expertInstanceId === null ? {
      expert_creation: { stage: "describe", action: "continue", available_actions: ["continue", "add_source"] },
    } : {}),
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
  const showShareReview = shareReview && shareReview.pageId === selectedProject?.id;
  const manualExpertSaved = Boolean(selectedProject?.expertInstanceId && manuallySavedExperts.has(selectedProject.id));
  const blankInterview = (startingExpertPageId !== null && startingExpertPageId === selectedProjectId)
    || Boolean(activeConversationId);
  const showModelSetupReply = modelSetupNeeded && modelSetupPage === (selectedProjectId ?? ROOT_AGENT_PROJECT_ID);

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
    const generation = ++setupGeneration.current;
    void checkModelSetup(firstRun).then((required) => {
      if (generation !== setupGeneration.current) return;
      setModelSetupNeeded(required);
      if (firstRun) setSetupChecked(true);
      else if (required) setIsSettingsOpen(true);
    }).catch(() => {
      if (firstRun && generation === setupGeneration.current) setSetupChecked(true);
    });
    const lifetime = setupGeneration;
    return () => { lifetime.current++; };
  }, [deploymentMode, firstRun]);

  useEffect(() => {
    setActiveFile(null);
    setActiveDocumentState("viewing");
    setHasUnsavedDocumentChanges(false);
    setPendingDocumentNavigation(null);
    setExpertView(nextPageSettings.current === selectedProjectId && selectedProjectId ? "settings" : "chat");
    nextPageSettings.current = null;
    setStartingExpertPageId((id) => firstRun && id === selectedProjectId ? id : null);
    setWritingExpertDraft(false);
    setStartExpertInstall(false);
    setShareReview(null);
    setShareError(null);
  }, [selectedProjectId, firstRun]);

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

  function navigateExpertView(view: ExpertPageView) {
    if (view === expertView && !activeFile) {
      return;
    }
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "expert-view", view });
      return;
    }

    setExpertView(view);
    handleReturnToChat();
  }

  function openExpertSettings() {
    navigateExpertView("settings");
  }

  function guardEditorClose(close: () => void) {
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "close-editor", close });
      return;
    }
    close();
  }

  function handleSelectPage(pageId: string, view?: ExpertPageView) {
    if (pageId === selectedProjectId) {
      if (view) navigateExpertView(view);
      return;
    }
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "select-page", pageId, view });
      return;
    }
    nextPageSettings.current = view === "settings" ? pageId : null;
    selectProject(pageId);
  }

  function discardDocumentChangesAndNavigate() {
    const pending = pendingDocumentNavigation;
    setPendingDocumentNavigation(null);
    if (pending?.kind === "close-editor") {
      setHasUnsavedDocumentChanges(false);
      pending.close();
      return;
    }
    setHasUnsavedDocumentChanges(false);

    setActiveFile(pending?.kind === "file" ? pending.file : null);
    setActiveDocumentState("viewing");
    if (pending?.kind === "expert-view") {
      setExpertView(pending.view);
    }
    if (pending?.kind === "start-expert") {
      setShowStart(true);
    }
    if (pending?.kind === "new-page") {
      void handleNewPage();
    }
    if (pending?.kind === "select-page") {
      nextPageSettings.current = pending.view === "settings" ? pending.pageId : null;
      selectProject(pending.pageId);
    }
  }

  function openStart() {
    if (pageOpening.current) return;
    firstRequest.current = null;
    if (hasUnsavedDocumentChanges) {
      setPendingDocumentNavigation({ kind: "start-expert" });
      return;
    }
    setPageError(null);
    setShowStart(true);
  }

  function visitPage(id: string) {
    if (pageOpening.current) return;
    firstRequest.current = null;
    setShowStart(false);
    setPageError(null);
    handleSelectPage(id, "chat");
  }

  async function handleNewPage(request?: string) {
    if (pageOpening.current) return;
    pageOpening.current = true;
    const generation = setupGeneration.current;
    setCreatingPage(true);
    setPageError(null);
    try {
      const page = await openBlankExpertPage();
      if (firstRun && generation !== setupGeneration.current) {
        refreshProjects();
        return;
      }
      if (firstRun) {
        if (request) {
          firstRequest.current = { pageId: page.id, text: request };
          setStartingExpertPageId(page.id);
        }
        setShowStart(false);
      }
      refreshProjects();
      selectProject(page.id);
      setExpertView("chat");
      setIsMobileSidebarOpen(false);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Couldn't open a new page.");
    } finally {
      pageOpening.current = false;
      setCreatingPage(false);
    }
  }

  function handleExpertInstalled() {
    refreshProjects();
    setModelSetupPage(null);
    refreshModelSetupStatus();
    void refreshSelectedProjectFiles().catch(() => {});
    setStartExpertInstall(false);
    setExpertView("chat");
  }

  function refreshModelSetupStatus() {
    if (firstRun) setModelSetupNeeded(true);
    const generation = ++setupGeneration.current;
    void checkModelSetup(firstRun).then((required) => {
      if (generation === setupGeneration.current) setModelSetupNeeded(required);
    }).catch(() => {}).finally(() => {
      if (firstRun && generation === setupGeneration.current) setSetupChecked(true);
    });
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
      (expertView !== "chat" || (selectedProject.expertInstanceId === null && (!blankInterview || startExpertInstall || writingExpertDraft))) ? (
    <ExpertPage
      key={`${selectedProject.id}:${expertView}`}
      page={selectedProject}
      view={expertView}
      files={projectFiles}
      loadingFiles={isLoadingFiles}
      filesError={Boolean(filesError)}
      openFile={handleFileClick}
      onBack={() => navigateExpertView("chat")}
      onCloseSettingsFile={guardEditorClose}
      onDirtyChange={setHasUnsavedDocumentChanges}
      onInstalled={handleExpertInstalled}
      onManifestSaved={refreshProjects}
      setupReply={modelSetupReply}
      onFilesChanged={refreshSelectedProjectFiles}
      startInstall={startExpertInstall}
      writingDraft={writingExpertDraft}
      onWriteDraft={() => setWritingExpertDraft(true)}
      onCancelDraft={() => {
        setHasUnsavedDocumentChanges(false);
        setWritingExpertDraft(false);
      }}
      onCreated={() => {
        setManuallySavedExperts((pages) => new Set([...pages, selectedProject.id]));
        refreshProjects();
        void refreshSelectedProjectFiles().catch(() => {});
      }}
      onInstall={() => {
        setStartExpertInstall(true);
        setWritingExpertDraft(false);
        setStartingExpertPageId(null);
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
        setWritingExpertDraft(false);
        setExpertView("chat");
        setModelSetupPage(null);
        setStartingExpertPageId(selectedProject.id);
      }}
      onDeleted={() => {
        deselectProject();
        refreshProjects();
      }}
    />
  ) : undefined;
  const pageNavigation = {
    onOpenPageSettings: (id: string) => handleSelectPage(id, "settings"),
    onRenamePage: renamePage,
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

  const setupAgent = firstRun && !showStart && modelSetupNeeded && isRootAgentProjectId(selectedProjectId);
  const startContent = (showStart || setupAgent) && ReviewStart ? (
    <Suspense fallback={<p role="status">Loading your conversation…</p>}>
      <ReviewStart key={String(showStart) + String(isSettingsOpen)} page={showStart ? "expert" : "agent"}
        draft={showStart ? startDraft : agentDraft} setDraft={showStart ? setStartDraft : setAgentDraft}
        setupRequired={modelSetupNeeded} opening={creatingPage || !setupChecked || isSettingsOpen}
        onStart={(text) => {
          if (pageOpening.current) return;
          setupGeneration.current++;
          setModelSetupNeeded(false);
          setModelSetupPage(null);
          if (showStart) void handleNewPage(text);
          else firstRequest.current = { pageId: ROOT_AGENT_PROJECT_ID, text };
        }} />
    </Suspense>
  ) : undefined;

  const mobileHeader = firstRun || typeof document === "undefined"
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
      className={`flex overflow-hidden bg-bd-bg-chat text-bd-text-primary ${firstRun ? "flex-col md:flex-row" : ""}`}
      style={{ height: "var(--app-height)", maxHeight: "var(--app-height)" }}
    >
      {firstRun && ReviewNavigation ? (
        <Suspense fallback={<p role="status">Loading navigation…</p>}>
          <ReviewNavigation page={showStart ? "expert" : isRootAgentProjectId(selectedProjectId) ? "agent" : null}
            onNavigate={(page) => page === "expert" ? openStart() : visitPage(ROOT_AGENT_PROJECT_ID)}
            live={{ projects, selectedId: showStart ? null : selectedProjectId, onSelect: visitPage,
              onPageReserved: refreshProjects,
              onInstalled: (id, manual) => {
                if (manual) setManuallySavedExperts((pages) => new Set([...pages, id]));
                refreshProjects();
                refreshModelSetupStatus();
                visitPage(id);
              },
              view: expertView, onView: navigateExpertView, onSettings: () => setIsSettingsOpen(true), onLogout }} />
        </Suspense>
      ) : (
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
      )}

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
        <ComposerDock enabled={firstRun}
          className="flex min-h-0 flex-1 flex-col overflow-hidden pt-[var(--mobile-header-height)] md:pt-0"
        >
          {firstRun && setupChecked && !modelSetupNeeded && (
            <div className="shrink-0 border-b border-bd-border bg-bd-bg-secondary px-3 py-2 text-center text-sm">
              {localReviewEnabled() || (import.meta.env.DEV && import.meta.env.VITE_REVIEW_TEST_MODEL === "1")
                ? "Test Library · Scripted local replies. Conversations and Experts save here."
                : "Connected to your local BrainDrive. Sending uses your configured provider and may incur charges."}
            </div>
          )}
          {firstRun && projectsError && (
            <p role="alert">Couldn’t load your pages. <button className="underline" onClick={refreshProjects}>Retry</button></p>
          )}
          {pageError ? <p role="alert" className="px-4 py-2 text-sm text-red-400">{pageError}</p> : null}
          {shareError && expertView === "chat" ? <p role="alert" className="px-4 py-2 text-sm text-red-400">{shareError}</p> : null}
          {!showStart && selectedProject && isExpertPage ? (
            <div aria-label="Current place" className="shrink-0 px-4 pb-2 pt-3 sm:px-8 md:px-4 md:pb-3 md:pt-5">
              <p className="font-heading text-sm font-semibold text-bd-text-heading">{selectedProject.expertInstanceId === null ? (firstRun ? "Draft Expert" : "New page") : selectedProject.name}</p>
            </div>
          ) : null}
          {children ?? (
            <ChatPanel
              activeConversationId={activeConversationId}
              activeProjectId={selectedProjectId}
              activeProjectName={selectedProject?.name ?? null}
              expertWelcome={selectedProject?.expertWelcome}
              expertDraftSave={selectedProject?.expertDraftSave}
              draftKey={chatDraftKey}
              isEmpty={activeConversationId === null}
              onConversationComplete={handleConversationComplete}
              onExpertDraftSaved={refreshProjects}
              messageMetadata={messageMetadata}
              contentOverride={startContent ?? documentContent ?? expertContent}
              showCurrentPlace={!isExpertPage}
              takeAgentRequest={firstRun && !showStart && !modelSetupNeeded ? () => {
                const item = firstRequest.current;
                if (item?.pageId !== ROOT_AGENT_PROJECT_ID || !isRootAgentProjectId(selectedProjectId)) return;
                firstRequest.current = null;
                return item.text;
              } : undefined}
              onInitialAccepted={firstRun ? () => {
                if (isRootAgentProjectId(selectedProjectId)) setAgentDraft("");
                else setStartDraft("");
              } : undefined}
              showComposer={!startContent && (!selectedProjectId || Boolean(selectedProject)) && (!isExpertPage || !hasUnsavedDocumentChanges)
                && !(writingExpertDraft && selectedProject?.expertInstanceId === null && expertView === "chat")}
              expertCreation={selectedProject?.expertInstanceId === null && blankInterview ? {
                firstRun,
                takeInitialRequest: firstRun ? () => {
                  const item = firstRequest.current;
                  if (!item || item.pageId !== selectedProject.id) return;
                  firstRequest.current = null;
                  return item.text;
                } : undefined,
                pageId: selectedProject.id,
                onDraftDirtyChange: setHasUnsavedDocumentChanges,
                onEditedDraftSaved: () => {
                  refreshProjects();
                  void refreshSelectedProjectFiles().catch(() => {});
                },
                onOpenSettings: modelSetupNeeded ? () => setIsSettingsOpen(true) : undefined,
                onBack: () => guardEditorClose(() => {
                  setStartingExpertPageId(null);
                  setModelSetupPage(null);
                }),
              } : undefined}
              expertPageSaved={Boolean(selectedProject?.expertInstanceId)}
              manualExpertSaved={manualExpertSaved}
              onOpenExpertSettings={selectedProject?.expertInstanceId ? openExpertSettings : undefined}
              hostContent={showShareReview ? (
                <ShareExpertCard page={selectedProject} review={shareReview.review} onCancel={() => setShareReview(null)} />
              ) : modelSetupReply}
              onComposerCommand={expertView === "chat" && !activeFile ? handleComposerCommand : undefined}
              canSaveExpertSkill={Boolean(selectedProject?.expertInstanceId && expertView === "chat" && !activeFile)}
              onSendMessage={() => {
                setShareError(null);
                if (modelSetupNeeded) {
                  setModelSetupPage(selectedProjectId ?? ROOT_AGENT_PROJECT_ID);
                  navigateExpertView("chat");
                  return false;
                }
                if (selectedProject?.expertInstanceId === null && !blankInterview) {
                  setStartingExpertPageId(selectedProject.id);
                }
                navigateExpertView("chat");
              }}
              onOpenSettings={() => setIsSettingsOpen(true)}
            />
          )}
        </ComposerDock>
      </main>

      {isSettingsOpen && (
        <SettingsModal
          mode={deploymentMode}
          installMode={installMode}
          installLocation={installLocation}
          appVersion={appVersion}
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
              Keep editing or discard your changes to continue.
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
