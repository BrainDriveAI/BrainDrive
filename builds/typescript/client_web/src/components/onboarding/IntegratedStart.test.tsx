import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { verifyConnection, type Connection } from "./providerReadiness";
import IntegratedStart from "./IntegratedStart";

vi.mock("./providerReadiness", () => ({ verifyConnection: vi.fn(), localReviewEnabled: () => false }));
const cloud: Connection = { id: "cloud", kind: "braindrive-models" };
let ready: (provider: Connection) => void;
vi.mock("@/components/settings/SettingsModal", () => ({
  default: ({ onConnected, setup }: { onConnected: typeof ready; setup: string }) => {
    ready = onConnected;
    return <button type="button" onClick={() => onConnected(cloud)}>Finish {setup}</button>;
  },
}));

function Harness({ onStart, page = "expert" }: { onStart: (text: string) => void; page?: "expert" | "agent" }) {
  const [draft, setDraft] = useState("helps me work on my golf swing");
  return <IntegratedStart page={page} draft={draft} setDraft={setDraft} setupRequired opening={false} onStart={onStart} />;
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function setup() {
  click("Send");
  click("Connect to BrainDrive Cloud");
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.resetAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("restores the Your Agent welcome and carries the selected starter through setup", async () => {
  const send = vi.fn();
  vi.mocked(verifyConnection).mockResolvedValue(true);
  render(<Harness onStart={send} page="agent" />);
  expect(screen.getByRole("heading", { name: "Welcome to BrainDrive" })).toBeVisible();
  expect(screen.getByText("Pick something on your mind right now — a goal, a problem, a decision — and let's make progress on it in the next five minutes.")).toBeVisible();
  expect(screen.queryByText("What would you like to work on?")).toBeNull();
  const starters = [
    "I want to get my finances in order",
    "I'm thinking about changing careers",
    "My fitness has slipped and I want a plan",
    "Help me think through a tough conversation",
  ];
  for (const starter of starters) {
    click(starter);
    expect(screen.getByText(starter)).toBeVisible();
    click("Edit draft");
    expect(screen.getByRole("textbox")).toHaveValue(starter);
  }
  click(starters[0]);
  expect(send).not.toHaveBeenCalled();
  click("Connect to BrainDrive Cloud");
  click("Finish cloud");
  await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(starters[0]));
});

it.each(["expert", "agent"] as const)("resumes one explicit %s request exactly once even on repeated callbacks", async (page) => {
  const send = vi.fn();
  vi.mocked(verifyConnection).mockResolvedValue(true);
  render(<Harness onStart={send} page={page} />);
  setup();
  const callback = ready;
  await act(async () => { callback(cloud); callback(cloud); });
  await act(async () => { callback(cloud); });
  expect(verifyConnection).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("helps me work on my golf swing");
});

it("cancels stale activation after going back or editing the draft", async () => {
  const send = vi.fn();
  let done!: (value: boolean) => void;
  vi.mocked(verifyConnection).mockImplementation(() => new Promise((resolve) => { done = resolve; }));
  render(<Harness onStart={send} />);
  setup();
  const stale = ready;
  click("Finish cloud");
  click("Back to your message");
  click("Edit draft");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "New request" } });
  setup();
  await act(async () => { done(true); stale(cloud); });
  expect(send).not.toHaveBeenCalled();
  expect(verifyConnection).toHaveBeenCalledOnce();
  vi.mocked(verifyConnection).mockResolvedValue(true);
  click("Finish cloud");
  await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("New request"));
});

it("keeps the draft editable after a failed verification and ignores callbacks after leaving", async () => {
  const send = vi.fn();
  vi.mocked(verifyConnection).mockRejectedValueOnce(new Error("offline"));
  const { unmount } = render(<Harness onStart={send} />);
  setup();
  click("Finish cloud");
  expect(await screen.findByRole("alert")).toHaveTextContent("hasn’t been sent");
  click("Back to your message");
  click("Edit draft");
  expect(screen.getByRole("textbox")).toHaveValue("helps me work on my golf swing");
  setup();
  vi.mocked(verifyConnection).mockResolvedValue(true);
  const stale = ready;
  unmount();
  await act(async () => stale(cloud));
  expect(send).not.toHaveBeenCalled();
});
