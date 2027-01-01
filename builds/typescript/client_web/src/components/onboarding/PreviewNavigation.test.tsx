import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openBlankExpertPage, installExpert, reviewExpertInstall } from "@/api/expert-adapter";
import { getSession } from "@/api/auth-adapter";
import type { Project } from "@/types/ui";
import PreviewNavigation from "./PreviewNavigation";

vi.mock("@/api/auth-adapter", () => ({
  getSession: vi.fn(async () => ({ user: { name: "Local Reviewer", initials: "LR" } })),
}));
vi.mock("@/api/expert-adapter", () => ({
  openBlankExpertPage: vi.fn(async () => ({ id: "new-page" })),
  readExpertFile: vi.fn(async () => "zip-bytes"),
  reviewExpertInstall: vi.fn(async () => ({
    page_name: "Dinner", manifest: { name: "dinner" }, files: [], skills: [], source: "forum",
    instructions_path: "SKILL.md", sha256: "fingerprint", review_token: "review-token", install_blocked: false,
  })),
  installExpert: vi.fn(),
  getExpertSettings: vi.fn(async (pageId: string) => ({
    record: pageId === "bank"
      ? { acquisition_source: "included", package_name: "finance" }
      : { acquisition_source: "owner_created", package_name: "cooking" },
  })),
}));

const button = (name: string) => screen.getByRole("button", { name });
const draft: Project = { id: "food", name: "New page", conversationId: null, icon: "folder", expertInstanceId: null };
const finance: Project = { ...draft, id: "bank", name: "My budget", expertInstanceId: "bank-id" };
const live = {
  projects: [draft, finance],
  selectedId: draft.id,
  onSelect: vi.fn(),
  view: "chat" as const,
  onView: vi.fn(),
  onSettings: vi.fn(),
  onLogout: vi.fn(),
  onPageReserved: vi.fn(),
  onInstalled: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("collapses into a keyboard-accessible rail with a preview profile and no session access", async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(<PreviewNavigation page="expert" onNavigate={navigate} />);
  expect(screen.getByText("BrainDrive Preview")).toBeVisible();
  await user.click(button("Collapse sidebar"));
  expect(button("Expand sidebar")).toHaveFocus();
  expect(button("Create an Expert")).toHaveAttribute("aria-current", "page");
  expect(button("Home").querySelector(".lucide-arrow-left")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Find an Expert" })).toHaveAttribute("target", "_blank");
  await user.click(button("Open profile menu"));
  expect(screen.queryByRole("button", { name: "Log Out" })).toBeNull();
  await user.click(button("BrainDrive Settings"));
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await user.click(button("Close settings"));
  await user.click(button("Expand sidebar"));
  expect(button("Collapse sidebar")).toHaveFocus();
  await user.click(within(screen.getByRole("complementary")).getByRole("button", { name: "Go to BrainDrive home" }));
  expect(navigate).toHaveBeenCalledWith("agent");
  expect(getSession).not.toHaveBeenCalled();
});

it("uses account identity and keeps a draft icon through save for this tab only", async () => {
  const user = userEvent.setup();
  const { rerender, unmount } = render(<PreviewNavigation page={null} live={live} onNavigate={vi.fn()} />);
  expect(await screen.findByText("Local Reviewer")).toBeVisible();
  expect(screen.getByText("BrainDrive Local")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Draft Expert" }).parentElement?.querySelector(".lucide-file-pen-line")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create an Expert" })).toBeNull();
  expect(screen.queryByText("Included Experts")).toBeNull();
  expect(button("Your Expert")).toHaveAttribute("aria-current", "page");
  await user.click(button("Choose icon for Draft Expert"));
  expect(screen.getByText(/until you reload/)).toBeVisible();
  await user.click(button("Cooking"));
  const saved = { ...draft, name: "Dinner", expertInstanceId: "saved" };
  const updated = { ...live, projects: [saved, finance] };
  const navigate = vi.fn();
  rerender(<PreviewNavigation page={null} live={updated} onNavigate={navigate} />);
  expect(screen.getByRole("heading", { name: "Dinner" }).parentElement?.querySelector(".lucide-chef-hat")).toBeTruthy();
  await user.click(button("Your Files"));
  expect(live.onView).toHaveBeenCalledWith("files");
  await user.click(button("Settings"));
  expect(live.onView).toHaveBeenCalledWith("settings");
  await user.click(button("Home"));
  expect(navigate).toHaveBeenCalledWith("agent");
  rerender(<PreviewNavigation page="agent" live={updated} onNavigate={navigate} />);
  expect(button("Dinner").querySelector(".lucide-chef-hat")).toBeTruthy();
  expect(button("Your Agent").querySelector(".lucide-bot")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Install an Expert" })).toBeNull();
  expect(button("Add an Expert").querySelector(".lucide-plus")).toBeTruthy();
  await user.click(button("Add an Expert"));
  expect(navigate).toHaveBeenCalledWith("expert");
  await user.click(screen.getByText("Included Experts"));
  expect(button("My budget").querySelector(".lucide-dollar-sign")).toBeTruthy();
  await user.click(button("Collapse sidebar"));
  expect(button("Add an Expert").querySelector(".lucide-plus")).toBeTruthy();
  expect(button("Dinner").querySelector(".lucide-chef-hat")).toBeTruthy();
  await user.click(button("My budget"));
  expect(live.onSelect).toHaveBeenCalledWith("bank");
  rerender(<PreviewNavigation page={null} live={{ ...updated, selectedId: finance.id, view: "files" }} onNavigate={navigate} />);
  expect(button("Your Files")).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("button", { name: "Install an Expert" })).toBeNull();
  expect(button("Home")).toBeVisible();
  await user.click(button("Open profile menu"));
  await user.click(button("Log Out"));
  expect(live.onLogout).toHaveBeenCalledOnce();
  unmount();
  render(<PreviewNavigation page="agent" live={updated} onNavigate={vi.fn()} />);
  expect((await screen.findByRole("button", { name: "Dinner" })).querySelector(".lucide-sparkles")).toBeTruthy();
});

it("opens the existing ZIP installer from the rail and requires explicit confirmation", async () => {
  const user = userEvent.setup();
  render(<PreviewNavigation page="expert" live={live} onNavigate={vi.fn()} />);
  await user.click(button("Collapse sidebar"));
  button("Create an Expert").focus();
  await user.tab();
  expect(button("Install an Expert")).toHaveFocus();
  await user.keyboard("{Enter}");
  const picker = screen.getByRole("dialog").querySelector("input[type=file]")!;
  expect(picker).toHaveAttribute("accept", ".zip,application/zip");
  fireEvent.change(picker, { target: { files: [] } });
  expect(openBlankExpertPage).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { files: [new File(["zip"], "dinner.zip")] } });
  expect(await screen.findByText("Review Dinner")).toBeVisible();
  expect(reviewExpertInstall).toHaveBeenCalledWith("new-page", "zip-bytes", "forum");
  expect(live.onPageReserved).toHaveBeenCalledOnce();
  expect(installExpert).not.toHaveBeenCalled();
  await user.click(button("Install"));
  expect(installExpert).toHaveBeenCalledWith("new-page", "zip-bytes", "forum", "review-token");
  expect(live.onInstalled).toHaveBeenCalledWith("new-page", false);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("preserves manual instructions on Escape and cancels without creating a page", async () => {
  const user = userEvent.setup();
  render(<PreviewNavigation page="expert" live={live} onNavigate={vi.fn()} />);
  await user.click(button("Install an Expert"));
  await user.click(button("Enter a draft"));
  await user.type(screen.getByLabelText("Instructions"), "Listen first");
  await user.keyboard("{Escape}");
  expect(screen.getByLabelText("Instructions")).toHaveValue("Listen first");
  await user.click(button("Discard draft"));
  await user.click(button("Cancel"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(openBlankExpertPage).not.toHaveBeenCalled();
});

it("returns keyboard focus to the installation command after Escape", async () => {
  const user = userEvent.setup();
  render(<PreviewNavigation page="expert" live={live} onNavigate={vi.fn()} />);
  const trigger = button("Install an Expert");
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(button("Cancel")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(openBlankExpertPage).not.toHaveBeenCalled();
});
