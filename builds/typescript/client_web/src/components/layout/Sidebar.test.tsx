import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Project } from "@/types/ui";

import Sidebar from "./Sidebar";

const expertPage: Project = {
  id: "226df2f5-972b-4b37-ae53-7828fa8a8c65",
  name: "Finance",
  icon: "dollar-sign",
  conversationId: null,
  expertInstanceId: "92097a8f-6b75-4ef2-a892-a3c75baa2a39",
};

const draftPage: Project = {
  id: "1ef06f7e-585e-4bd7-afa3-29f405b5d566",
  name: "New page",
  icon: "folder",
  conversationId: null,
  expertInstanceId: null,
};

const oldPage: Project = { id: "career", name: "Career", icon: "briefcase", conversationId: null };

const baseProps = {
  isCollapsed: false,
  onToggle: () => {},
  projects: [expertPage, draftPage, oldPage],
  selectedProjectId: null,
  selectedProject: null,
  isLoadingProjects: false,
  onSelectProject: () => {},
  onOpenSettings: () => {},
  onLogout: () => {}
};

describe("Sidebar", () => {
  it("calls onClose when a project is selected", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<Sidebar {...baseProps} onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "Finance" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("opens the account menu and restores focus on Escape when collapsed=%s", async (isCollapsed) => {
    const user = userEvent.setup();

    render(<Sidebar {...baseProps} isCollapsed={isCollapsed} />);

    const profile = screen.getByRole("button", { name: "Open profile menu" });
    await user.click(profile);

    expect(screen.getByRole("button", { name: "BrainDrive Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log Out" })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("button", { name: "BrainDrive Settings" })
    ).not.toBeInTheDocument();
    expect(profile).toHaveFocus();
  });

  it.each([false, true])("lists Experts and groups drafts on Home when collapsed=%s", (isCollapsed) => {
    render(<Sidebar {...baseProps} isCollapsed={isCollapsed} />);

    expect(screen.getByRole("button", { name: "Your Agent" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finance" })).toBeInTheDocument();
    const drafts = within(screen.getByRole("group", { name: "Drafts" }));
    expect(drafts.getByRole("button", { name: "Draft page" })).toBeInTheDocument();
    expect(drafts.queryByRole("button", { name: "Finance" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Career" })).not.toBeInTheDocument();
  });

  it.each([false, true])("uses Expert navigation for an active page when collapsed=%s", async (isCollapsed) => {
    const user = userEvent.setup();
    const onExpertView = vi.fn();
    const onSelectProject = vi.fn();
    render(<Sidebar {...baseProps} isCollapsed={isCollapsed} selectedProjectId={expertPage.id}
      selectedProject={expertPage} expertView="chat" onExpertView={onExpertView} onSelectProject={onSelectProject} />);

    const chat = screen.getByRole("button", { name: "Your Expert" });
    expect(chat).toHaveAttribute("aria-current", "page");
    await user.click(screen.getByRole("button", { name: "Your Files" }));
    expect(onExpertView).toHaveBeenCalledWith("files");
    expect(screen.getByRole("button", { name: /^Settings$/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Home$/ }));
    expect(onSelectProject).toHaveBeenCalledWith("your-agent");
  });
});
