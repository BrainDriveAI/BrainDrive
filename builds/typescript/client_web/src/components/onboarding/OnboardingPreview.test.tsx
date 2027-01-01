import { act, fireEvent, render, screen } from "@testing-library/react";
import OnboardingPreview from "./OnboardingPreview";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

function send(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  click("Send");
}

function verify() {
  click("Connect to BrainDrive Cloud");
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "alex@example.test" } });
  click("Continue");
  click("Open demo sign-in link");
}

it("keeps the composer outside the scrolling conversation and restores it after editing", () => {
  render(<OnboardingPreview />);
  const main = screen.getByRole("main");
  const conversation = main.firstElementChild;
  const input = screen.getByRole("textbox");
  expect(main).toContainElement(input);
  expect(conversation).not.toContainElement(input);
  send("Plan meals");
  expect(screen.queryByRole("textbox")).toBeNull();
  click("Edit draft");
  expect(screen.getByRole("textbox")).toHaveValue("Plan meals");
  expect(conversation).not.toContainElement(screen.getByRole("textbox"));
});

it("retains independent drafts and only continues the current invitation", () => {
  render(<OnboardingPreview />);
  fireEvent.change(screen.getByLabelText("Scenario"), { target: { value: "invite" } });
  send("Plan meals");
  click("Home");
  send("Review this note");
  verify();
  expect(screen.getByText("$1 in invitation credits added.")).toBeVisible();
  expect(screen.getAllByText("Review this note")).toHaveLength(1);
  click("Add an Expert");
  expect(screen.getByRole("textbox")).toHaveValue("Plan meals");
  click("Home");
  expect(screen.queryByText("$1 in invitation credits added.")).toBeNull();
});

it("returns directly to an editable draft on cancellation and sends after confirmed payment", () => {
  render(<OnboardingPreview />);
  send("Help me hire");
  verify();
  click("Continue to checkout");
  click("Cancel checkout");
  expect(screen.getByRole("textbox")).toHaveValue("Help me hire");
  send("Revised request");
  verify();
  click("Continue to checkout");
  click("Simulate payment");
  expect(screen.queryByText("Revised request")).toBeNull();
  act(() => vi.advanceTimersByTime(800));
  expect(screen.getAllByText("Revised request")).toHaveLength(1);
  expect(screen.getByText("$5 in credits added.")).toBeVisible();
  act(() => vi.advanceTimersByTime(6600));
  expect(screen.queryByText("$5 in credits added.")).toBeNull();
});

it("aborts a pending confirmation on restart", () => {
  render(<OnboardingPreview />);
  send("Do not replay");
  verify();
  click("Continue to checkout");
  click("Simulate payment");
  click("Restart");
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.queryByText("Do not replay")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it.each(["Ollama", "OpenRouter"])("allows %s without Cloud signup or collecting keys", (provider) => {
  render(<OnboardingPreview />);
  send("Test the provider");
  click(/Advanced/);
  click(new RegExp(provider));
  expect(screen.queryByRole("textbox")).toBeNull();
  click("Use " + provider);
  expect(screen.getByText("Test the provider")).toBeVisible();
  expect(screen.getByText(new RegExp("Sample reply.*" + provider))).toBeVisible();
});

it("starts in creation and separates the Home list from Expert actions without losing the draft", () => {
  render(<OnboardingPreview />);
  expect(screen.getByRole("button", { name: "Create an Expert" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("heading", { name: "Your Experts" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Your Agent" })).toBeNull();
  click("Home");
  expect(screen.getByRole("heading", { name: "Your Experts" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Your Agent" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("button", { name: "Create an Expert" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Install an Expert" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Find an Expert" })).toBeNull();
  expect(screen.getByText("Experts you create or install will appear here.")).toBeVisible();
  click("Add an Expert");
  expect(screen.getByRole("link", { name: "Find an Expert" })).toHaveAttribute("href", "https://community.braindrive.ai/c/experts/37");
  expect(screen.queryByRole("link", { name: "Help" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Plan meals" } });
  click("Install an Expert");
  expect(screen.getByRole("dialog", { name: "Install an Expert" })).toHaveTextContent("This preview can’t install");
  click("Cancel");
  expect(screen.getByRole("textbox")).toHaveValue("Plan meals");
  click("Open profile menu");
  expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "https://community.braindrive.ai/t/391/1");
  click("BrainDrive Settings");
  expect(screen.getByRole("dialog", { name: "Settings" })).toHaveTextContent("No provider connected");
  click("Close settings");
  expect(screen.getByRole("textbox")).toHaveValue("Plan meals");
});

it("closes mobile navigation on Escape and on selection, and keeps drafts separate", () => {
  render(<OnboardingPreview />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Edit copy" } });
  click("Open sidebar");
  const menu = screen.getByRole("dialog", { name: "BrainDrive navigation" });
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Open sidebar");
  click("Home");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Your Agent" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("textbox")).toHaveValue("");
  click("Open sidebar");
  click("Add an Expert");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("navigation", { name: "Add an Expert" })).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("Edit copy");
});

it("keeps setup on current page selection and discards late confirmation on page change", () => {
  render(<OnboardingPreview />);
  send("Keep this draft");
  verify();
  click("Create an Expert");
  click("Continue to checkout");
  click("Simulate payment");
  click("Home");
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByText(/Sample reply/)).toBeNull();
  click("Add an Expert");
  expect(screen.getByRole("textbox")).toHaveValue("Keep this draft");
});

it.each(["new", "invite", "return", "Ollama", "OpenRouter"])("continues both conversations after %s setup", (scenario) => {
  render(<OnboardingPreview />);
  const ownProvider = scenario === "Ollama" || scenario === "OpenRouter";
  if (!ownProvider) fireEvent.change(screen.getByLabelText("Scenario"), { target: { value: scenario } });
  const goal = "Make meals from the ingredients in my refrigerator.";
  send(goal);
  if (ownProvider) {
    click(/Advanced/);
    click(new RegExp(scenario));
    click("Use " + scenario);
  } else {
    verify();
    if (scenario === "new") {
      click("Continue to checkout");
      click("Simulate payment");
      act(() => vi.advanceTimersByTime(800));
    }
  }

  expect(screen.getByText(/Besides what’s in your fridge/)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Reply to Cortex" })).toHaveValue("");
  send("Ask about allergies.");
  expect(screen.getByText(/one recipe with step-by-step instructions/)).toBeVisible();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Offer three ideas." } });
  expect(screen.queryByRole("button", { name: "Your Agent" })).toBeNull();
  click("Your Files");
  expect(screen.getByText(/sample draft has no files/)).toBeVisible();
  click("Settings");
  expect(screen.getByText(/lives only in the preview/)).toBeVisible();
  click("Your Expert");
  expect(screen.getByRole("textbox")).toHaveValue("Offer three ideas.");
  click("Home");
  send("Write an email");
  send("A short thank you");
  expect(screen.getByText(/What constraints/)).toBeVisible();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep it casual." } });
  click("Add an Expert");
  expect(screen.getByRole("button", { name: "Create an Expert" })).toHaveAttribute("aria-current", "page");
  click("Home");
  click("Sample draft");
  expect(screen.getByRole("textbox")).toHaveValue("Offer three ideas.");
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(screen.getByText(/a short shopping list/)).toBeVisible();
  send("No extra shopping.");
  expect(screen.getByText(/sample instruction draft/)).toHaveTextContent("Offer three ideas.");
  expect(screen.getAllByText(goal)).toHaveLength(1);
  expect(screen.getAllByText("Ask about allergies.")).toHaveLength(1);
  expect(screen.queryByText("Write an email")).toBeNull();
  expect(screen.queryByText("Connect to BrainDrive Cloud")).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  click("Home");
  expect(screen.getByRole("textbox")).toHaveValue("Keep it casual.");
  expect(screen.getByText("Write an email")).toBeVisible();
  expect(screen.queryByText(goal)).toBeNull();
  click("Restart");
  expect(screen.queryByText(goal)).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("uses the chosen Your Agent starter immediately when the preview already has a provider", () => {
  render(<OnboardingPreview />);
  expect(screen.queryByText("Welcome to BrainDrive")).toBeNull();
  send("Plan meals");
  click(/Advanced/);
  click(/Ollama/);
  click("Use Ollama");
  click("Home");
  const starter = "I'm thinking about changing careers";
  click(starter);
  expect(screen.queryByText("Welcome to BrainDrive")).toBeNull();
  expect(screen.getAllByText(starter)).toHaveLength(1);
  expect(screen.getByText(/Sample reply.*Ollama/)).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("continues Your Agent after signing in there first", () => {
  render(<OnboardingPreview />);
  fireEvent.change(screen.getByLabelText("Scenario"), { target: { value: "return" } });
  click("Home");
  send("Help plan a meeting");
  verify();
  send("A 20 minute agenda");
  expect(screen.getByRole("textbox", { name: "Your message" })).toHaveValue("");
  expect(screen.getAllByText("Help plan a meeting")).toHaveLength(1);
  expect(screen.getByText("A 20 minute agenda")).toBeVisible();
  expect(screen.queryByText("Connect to BrainDrive Cloud")).toBeNull();
});
