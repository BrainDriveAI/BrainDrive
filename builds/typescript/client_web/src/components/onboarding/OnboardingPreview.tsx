import { useEffect, useState } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { ComposerDock } from "@/components/chat/ComposerDock";
import { Button } from "@/components/ui/button";
import CloudSetup, { type CloudScenario } from "./CloudSetup";
import { sampleReply, type SampleTurn } from "./sampleConversation";
import type { ExpertPageView } from "@/components/experts/ExpertPage";
import PreviewNavigation from "./PreviewNavigation";
import FirstConversation, { type FirstConversationProps } from "./FirstConversation";

const scenarios: Record<CloudScenario, string> = {
  new: "First purchase", invite: "$1 invitation", return: "Returning owner",
  delayed: "Delayed payment", outage: "Balance unavailable",
};
type Page = FirstConversationProps["page"];
type Provider = "BrainDrive Cloud" | "Ollama" | "OpenRouter";
type Screen = "compose" | "connect" | "cloud" | "advanced";

function Advanced({ back, choose }: { back: () => void; choose: (provider: Provider) => void }) {
  const [provider, setProvider] = useState<"Ollama" | "OpenRouter">();
  return (
    <section className="space-y-5 text-bd-text-primary">
      <Button variant="ghost" onClick={() => provider ? setProvider(undefined) : back()}><ArrowLeft /> Back</Button>
      <h1 className="font-heading text-2xl font-bold text-bd-text-heading">
        {provider ? "Use " + provider : "Bring your own AI provider"}
      </h1>
      {provider ? (
        <>
          <p>{provider === "Ollama"
            ? "Your prompt goes to Ollama on your computer. Local model use costs no BrainDrive Cloud Credits."
            : "OpenRouter sends your prompt and relevant context to a model provider and bills your account. Review its routing and privacy settings before use."}</p>
          <p className="text-sm">This preview simulates the connection. No keys or downloads are needed.</p>
          <Button className="min-h-12 w-full bg-bd-amber font-heading text-bd-bg-primary" onClick={() => choose(provider)}>Use {provider}</Button>
        </>
      ) : (
        <>
          <p>Use your own model without a BrainDrive Cloud account.</p>
          <Button variant="outline" className="min-h-12 w-full" onClick={() => setProvider("Ollama")}>Ollama · Run locally</Button>
          <Button variant="outline" className="min-h-12 w-full" onClick={() => setProvider("OpenRouter")}>OpenRouter · Use your own account</Button>
        </>
      )}
    </section>
  );
}

// A setup attempt exists only while its view is mounted. Changing page or
// restarting discards the attempt, including pending simulated confirmations.
function Session({ scenario }: { scenario: CloudScenario }) {
  const [page, setPage] = useState<Page>("expert");
  const [sampleOpen, setSampleOpen] = useState(false);
  const [view, setView] = useState<ExpertPageView>("chat");
  const [screen, setScreen] = useState<Screen>("compose");
  const [drafts, setDrafts] = useState({ expert: "", agent: "" });
  const [turns, setTurns] = useState<Record<Page, SampleTurn[]>>({ expert: [], agent: [] });
  const [freshReply, setFreshReply] = useState(false);
  const [connection, setConnection] = useState<Provider>();
  const [notice, setNotice] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const history = turns[page];

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function complete(provider: Provider, message = "", request = drafts[page]) {
    const text = request.trim();
    if (!text) return;
    if (page === "expert") setSampleOpen(true);
    setNotice(message);
    setConnection(provider);
    setTurns({ ...turns, [page]: [...history, { text, reply: sampleReply(page, history, text) }] });
    setDrafts({ ...drafts, [page]: "" });
    setFreshReply(true);
    setScreen("compose");
  }

  function content() {
    if (page === "expert" && history.length && view !== "chat") {
      return (
        <section className="space-y-4 text-bd-text-primary">
          <h1 className="font-heading text-2xl font-bold text-bd-text-heading">{view === "files" ? "Your Files" : "Settings"}</h1>
          <p>{view === "files" ? "This sample draft has no files. The preview won’t read or save files in your BrainDrive."
            : "This sample draft lives only in the preview. You can edit Expert settings in your BrainDrive."}</p>
          <Button variant="outline" onClick={() => setView("chat")}>Back to Your Expert</Button>
        </section>
      );
    }
    if (screen === "cloud") {
      return <CloudSetup scenario={scenario} onBack={() => setScreen("connect")}
        onReady={(notice) => complete("BrainDrive Cloud", notice)}
        onCancel={() => { setScreen("compose"); setCancelled(true); }} />;
    }
    if (screen === "advanced") {
      return <Advanced back={() => setScreen("connect")} choose={complete} />;
    }

    return (
      <FirstConversation key={page} page={page} draft={drafts[page]}
        stage={history.length ? "sent" : screen} turns={history} freshReply={freshReply} provider={connection}
        onDraftChange={(text) => setDrafts({ ...drafts, [page]: text })}
        onSend={(text) => {
          setCancelled(false);
          if (connection) complete(connection, "", text);
          else setScreen("connect");
        }}
        onCloud={() => setScreen("cloud")} onEdit={() => setScreen("compose")}
        onAdvanced={() => setScreen("advanced")} notice={cancelled ? "Checkout didn’t complete. Your draft is saved." : notice} />
    );
  }

  function navigate(destination: Page, resume = false) {
    setSampleOpen(resume);
    setView("chat");
    setPage(destination);
    setFreshReply(false);
    setNotice("");
    setCancelled(false);
    setScreen("compose");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <PreviewNavigation page={page} provider={connection} onNavigate={navigate}
        sample={turns.expert.length ? {
          open: sampleOpen, view, onView: setView, onResume: () => navigate("expert", true),
        } : undefined} />
      <main key={page} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ComposerDock className={screen === "compose" && view === "chat"
          ? "min-h-0 flex-1 bg-bd-bg-chat"
          : "mx-auto w-full max-w-[594px] flex-1 overflow-y-auto px-5 py-6 sm:py-12"}>
          {content()}
        </ComposerDock>
      </main>
    </div>
  );
}

export default function OnboardingPreview() {
  const [scenario, setScenario] = useState<CloudScenario>("new");
  const [run, setRun] = useState(0);

  return (
    <div className="flex h-dvh flex-col bg-bd-bg-primary font-body text-bd-text-primary">
      <aside aria-label="Review controls" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 border-b border-bd-border bg-bd-bg-secondary px-3 py-2 text-sm">
        <p className="text-center max-sm:w-full"><strong>Preview</strong> · No real emails, charges or model calls</p>
        <select aria-label="Scenario" value={scenario} className="min-h-10 rounded-lg border border-bd-steel bg-bd-bg-primary px-2"
          onChange={(event) => setScenario(event.target.value as CloudScenario)}>
          {Object.entries(scenarios).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <Button variant="ghost" onClick={() => setRun(run + 1)}><RotateCcw /> Restart</Button>
      </aside>
      <Session key={scenario + run} scenario={scenario} />
    </div>
  );
}
