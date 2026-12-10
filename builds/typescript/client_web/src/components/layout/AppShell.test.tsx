import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AppShell from "./AppShell";
import type { Project, ProjectFile } from "@/types/ui";

const refreshProjectsMock = vi.fn();
const refreshSelectedProjectFilesMock = vi.fn<() => Promise<ProjectFile[]>>();
const selectProjectMock = vi.fn();
const getOnboardingStatusMock = vi.hoisted(() => vi.fn());
const getExpertSettingsMock = vi.hoisted(() => vi.fn());
const expertPageId = "dc32a787-d6ba-443e-ba37-51e3627c8edd";

const projects: Project[] = [
  {
    id: "your-agent",
    name: "Your Agent",
    icon: "sparkles",
    conversationId: "conv-home",
  },
  {
    id: expertPageId,
    name: "Finance",
    icon: "finance",
    conversationId: "conv-finance",
    expertInstanceId: "6f366506-77cd-4351-9e49-1f8874956931",
  },
];
let selectedProject = projects[1]!;

const initialProjectFiles: ProjectFile[] = [
  {
    name: "statement.md",
    path: `documents/${expertPageId}/statement.md`,
  },
];

vi.mock("@/api/gateway-adapter", () => ({
  getOnboardingStatus: getOnboardingStatusMock,
}));

vi.mock("@/api/expert-adapter", () => ({
  getExpertSettings: getExpertSettingsMock,
}));

vi.mock("@/components/settings/SettingsModal", () => ({
  default: ({ mode }: { mode: string }) => (
    <div role="dialog" aria-label="Model setup" data-mode={mode}>
      Choose a model provider
    </div>
  ),
}));

vi.mock("@/hooks/useProjects", () => ({
  useProjects: () => ({
    projects,
    selectedProjectId: expertPageId,
    selectedProject,
    projectFiles: initialProjectFiles,
    isLoadingProjects: false,
    isLoadingFiles: false,
    activeConversationId: selectedProject.conversationId,
    selectProject: selectProjectMock,
    deselectProject: vi.fn(),
    refreshProjects: refreshProjectsMock,
    refreshSelectedProjectFiles: refreshSelectedProjectFilesMock,
    clearProjectConversation: vi.fn(),
  }),
}));

vi.mock("./Sidebar", () => ({
  default: (props: { selectedProjectId: string | null }) => (
    <aside>
      <div data-testid="selected-project">{props.selectedProjectId}</div>
    </aside>
  ),
}));

vi.mock("@/components/chat/ChatPanel", () => ({
  default: (props: {
    onConversationComplete?: (conversationId: string) => void;
    messageMetadata?: Record<string, unknown>;
    onExpertDraftSaved?: (pageId: string) => void;
    onSendMessage?: () => boolean | void;
    conversationIntro?: { content: React.ReactNode };
    hostContent?: React.ReactNode;
    contentOverride?: React.ReactNode;
  }) => (
    <div>
      <div data-testid="message-metadata">{JSON.stringify(props.messageMetadata)}</div>
      <button type="button" onClick={() => props.onConversationComplete?.("conv-finance")}>
        Complete conversation
      </button>
      <button type="button" onClick={() => props.onExpertDraftSaved?.(expertPageId)}>
        Confirm Expert save result
      </button>
      <button type="button" onClick={() => props.onSendMessage?.()}>Submit chat message</button>
      {props.conversationIntro?.content}
      {props.contentOverride ?? props.hostContent}
    </div>
  ),
}));

describe("AppShell project file refresh", () => {
  beforeEach(() => {
    selectedProject = projects[1]!;
    refreshProjectsMock.mockReset();
    refreshSelectedProjectFilesMock.mockReset();
    refreshSelectedProjectFilesMock.mockResolvedValue([]);
    selectProjectMock.mockReset();
    getOnboardingStatusMock.mockResolvedValue({
      onboarding_required: false,
      active_provider_profile: null,
      default_provider_profile: null,
      providers: [],
    });

    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      }
    );
  });

  it("opens model setup after login when provider onboarding is required", async () => {
    getOnboardingStatusMock.mockResolvedValueOnce({
      onboarding_required: true,
      active_provider_profile: null,
      default_provider_profile: "braindrive-models",
      providers: [],
    });

    render(<AppShell />);

    expect(await screen.findByRole("dialog", { name: "Model setup" })).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Model setup" })).toHaveAttribute("data-mode", "local");
  });

  it("keeps the fixed Create introduction visible when a model is needed", async () => {
    const user = userEvent.setup();
    selectedProject = { ...selectedProject, name: "New page", conversationId: null, expertInstanceId: null };
    getOnboardingStatusMock.mockResolvedValueOnce({
      onboarding_required: true,
      active_provider_profile: null,
      default_provider_profile: "braindrive-models",
      providers: [],
    });

    render(<AppShell />);
    await screen.findByRole("dialog", { name: "Model setup" });
    expect(screen.getByRole("button", { name: "Install an Expert" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create an Expert" }));

    expect(screen.getByRole("heading", { name: "Create an Expert" })).toHaveFocus();
    expect(screen.getByText("What would you like it to help with?")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Submit chat message" }));
    expect(screen.getByRole("heading", { name: "Choose a model to get started" })).toBeVisible();
    expect(screen.getByText("What would you like it to help with?")).toBeVisible();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refreshes selected project files after a completed chat turn without leaving the project", async () => {
    const user = userEvent.setup();

    render(<AppShell />);

    await user.click(screen.getByRole("button", { name: "Complete conversation" }));

    expect(refreshProjectsMock).toHaveBeenCalled();
    await waitFor(() => {
      expect(refreshSelectedProjectFilesMock).toHaveBeenCalled();
    });
    expect(screen.getByTestId("selected-project")).toHaveTextContent(expertPageId);
    expect(selectProjectMock).not.toHaveBeenCalled();
  });

  it("passes the current page context to the conversation", () => {
    render(<AppShell />);

    expect(screen.getByTestId("message-metadata")).toHaveTextContent(
      JSON.stringify({
        client: "web",
        project: expertPageId,
        interface_context: {
          location: "page",
          screen: "conversation",
          page: { id: expertPageId, name: "Your Finance" },
        },
      })
    );
  });

  it("shows the fixed Expert save confirmation and opens the saved instructions", async () => {
    const user = userEvent.setup();
    const instructionsPath = "skills/finance/SKILL.md";
    getExpertSettingsMock.mockResolvedValueOnce({
      record: { acquisition_source: "owner_created" },
      manifest: { name: "finance" },
      instructions_path: instructionsPath,
      files: [{ path: instructionsPath, content: "Start every reply with Budget check." }],
      skills: [],
    });
    render(<AppShell />);
    expect(screen.queryByRole("heading", { name: "Your Expert is saved." })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm Expert save result" }));
    expect(screen.getByRole("heading", { name: "Your Expert is saved." })).toBeVisible();
    expect(screen.getByText("Its instructions are in Settings, where you can read and change them. Give it a real task to try it out.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open instructions" }));
    expect(await screen.findByRole("textbox", { name: "Edit Instructions" }))
      .toHaveValue("Start every reply with Budget check.");
  });

  it("ignores stale legacy memory update notice state", () => {
    window.localStorage.setItem("braindrive.memoryUpdateReportSeen.starter-pack-26.4.20", "1");

    render(<AppShell />);

    expect(screen.queryByText("BrainDrive is up to date.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss memory update notice" })).not.toBeInTheDocument();
  });

});
