import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AppShell from "./AppShell";
import ExpertCreationForm, { type ExpertCreationOptions } from "@/components/experts/ExpertCreateIntro";
import type { Project, ProjectFile } from "@/types/ui";

const refreshProjectsMock = vi.fn();
const refreshSelectedProjectFilesMock = vi.fn<() => Promise<ProjectFile[]>>();
const selectProjectMock = vi.fn();
const getOnboardingStatusMock = vi.hoisted(() => vi.fn());
const getExpertSettingsMock = vi.hoisted(() => vi.fn());
const openBlankExpertPageMock = vi.hoisted(() => vi.fn());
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
  openBlankExpertPage: openBlankExpertPageMock,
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
    onOpenExpertSettings?: () => void;
    onSendMessage?: () => boolean | void;
    expertCreation?: ExpertCreationOptions;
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
      {props.onOpenExpertSettings ? (
        <button type="button" onClick={props.onOpenExpertSettings}>Open Expert Settings</button>
      ) : null}
      <button type="button" onClick={() => props.onSendMessage?.()}>Submit chat message</button>
      {props.expertCreation ? <ExpertCreationForm {...props.expertCreation} messages={[]} restoring={false} working={false}
        onSend={() => props.onSendMessage?.() !== false} onDecide={async () => {}} /> : null}
      {props.contentOverride ?? props.hostContent}
    </div>
  ),
}));

describe("AppShell project file refresh", () => {
  beforeEach(() => {
    selectedProject = projects[1]!;
    openBlankExpertPageMock.mockReset();
    getExpertSettingsMock.mockResolvedValue({ record: { acquisition_source: "included" } });
    refreshProjectsMock.mockReset();
    refreshSelectedProjectFilesMock.mockReset();
    refreshSelectedProjectFilesMock.mockResolvedValue([]);
    selectProjectMock.mockReset();
    getOnboardingStatusMock.mockResolvedValue({
      onboarding_required: false,
      active_provider_profile: "ollama",
      default_provider_profile: "ollama",
      providers: [{ profile_id: "ollama", provider_id: "ollama", credential_resolved: true }],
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

  it("keeps the first request editable and shows Cortex before opening the inline connection", async () => {
    window.history.replaceState({}, "", "/?onboarding=first-run");
    try {
      getOnboardingStatusMock.mockResolvedValueOnce({
        onboarding_required: true, active_provider_profile: null, default_provider_profile: null, providers: [],
      });
      render(<AppShell />);
      expect(await screen.findByRole("heading", { name: "Create your first Expert" })).toBeVisible();
      expect(screen.queryByRole("dialog", { name: "Model setup" })).toBeNull();
      expect(screen.queryByLabelText("Scenario")).toBeNull();
      const input = await screen.findByRole("textbox", { name: "What Expert would you like to create?" }, { timeout: 2500 });
      await userEvent.type(input, "Plan meals");
      await userEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(screen.queryByText(/may incur charges/)).toBeNull();
      expect(screen.getByText("Plan meals")).toBeVisible();
      expect(screen.getByRole("status", { name: "Cortex is typing" })).toBeVisible();
      expect(screen.queryByText("Open AI Models")).toBeNull();
      expect(screen.queryByText("Open demo sign-in link")).toBeNull();
      const explainer = await screen.findByRole("link", { name: "How BrainDrive Cloud works" }, { timeout: 2200 });
      expect(explainer).toHaveAttribute("href", "https://www.braindrive.ai/cloud");
      expect(screen.getByText("Let’s build your Expert!")).toBeVisible();
      expect(screen.getByText("Advanced")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Edit draft" }));
      expect(screen.getByRole("textbox")).toHaveValue("Plan meals");
      await userEvent.click(screen.getByRole("button", { name: "Send" }));
      await userEvent.click(await screen.findByRole("button", { name: "Connect to BrainDrive Cloud" }, { timeout: 2300 }));
      expect(await screen.findByRole("dialog", { name: "Model setup" })).toBeVisible();
      expect(openBlankExpertPageMock).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("opens an actual Expert page only on an explicit configured Send", async () => {
    window.history.replaceState({}, "", "/?onboarding=first-run");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      openBlankExpertPageMock.mockResolvedValue({ id: "new-expert" });
      render(<AppShell />);
      const input = await screen.findByRole("textbox", { name: "What Expert would you like to create?" });
      expect(openBlankExpertPageMock).not.toHaveBeenCalled();
      expect(screen.queryByText("Included Experts")).toBeNull();
      expect(screen.getByRole("button", { name: "Home" })).toBeVisible();
      await userEvent.type(input, "Make dinner");
      expect(screen.queryByText("Install an Expert or write your own instructions")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Install an Expert" }));
      expect(screen.getByRole("button", { name: "Choose a plugin file" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(input).toHaveValue("Make dinner");
      expect(openBlankExpertPageMock).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(openBlankExpertPageMock).toHaveBeenCalledTimes(1);
      expect(selectProjectMock).toHaveBeenCalledWith("new-expert");
      expect(refreshProjectsMock).toHaveBeenCalled();
      expect(screen.queryByLabelText("Scenario")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      window.history.replaceState({}, "", "/");
    }
  });

  it("leaves managed startup alone even with the local review URL", () => {
    window.history.replaceState({}, "", "/?onboarding=first-run");
    try {
      render(<AppShell deploymentMode="managed" />);
      expect(screen.queryByText("Create your first Expert")).toBeNull();
      expect(screen.getByTestId("selected-project")).toBeVisible();
      expect(openBlankExpertPageMock).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("keeps the Expert creation form available when a model is needed", async () => {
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
    const purpose = screen.getByRole("textbox", { name: "What should this Expert help you do?" });
    await user.type(purpose, "Summarize my workshop notes");
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Submit chat message" }));
    expect(screen.getByRole("heading", { name: "Choose a model to get started" })).toBeVisible();
    expect(purpose).toHaveValue("Summarize my workshop notes");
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

  it("refreshes the Expert page on save and opens its Settings from chat", async () => {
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
    const refreshesBeforeSave = refreshProjectsMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirm Expert save result" }));
    expect(refreshProjectsMock).toHaveBeenCalledTimes(refreshesBeforeSave + 1);
    await user.click(screen.getByRole("button", { name: "Open Expert Settings" }));
    expect(await screen.findByRole("region", { name: "What Finance comes with" })).toBeVisible();
    expect(getExpertSettingsMock).toHaveBeenCalledWith(expertPageId);
    expect(screen.getByRole("button", { name: "Add skill" })).toBeVisible();
  });

  it("ignores stale legacy memory update notice state", () => {
    window.localStorage.setItem("braindrive.memoryUpdateReportSeen.starter-pack-26.4.20", "1");

    render(<AppShell />);

    expect(screen.queryByText("BrainDrive is up to date.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss memory update notice" })).not.toBeInTheDocument();
  });

});
