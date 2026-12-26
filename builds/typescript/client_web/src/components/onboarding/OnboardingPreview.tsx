import { useEffect, useState } from "react";
import { ArrowLeft, MessageSquare, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import CloudSetup, { type CloudScenario } from "./CloudSetup";
import FirstConversation, { type FirstConversationProps } from "./FirstConversation";

const scenarios: Record<CloudScenario, string> = {
  new: "First purchase", invite: "$1 invitation", return: "Returning owner",
  delayed: "Delayed payment", outage: "Balance unavailable",
};
type Page = FirstConversationProps["page"];
type Provider = "BrainDrive Cloud" | "Ollama" | "OpenRouter";
type Screen = "compose" | "connect" | "cloud" | "advanced";
type Turn = { text: string; provider: Provider };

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
  const [screen, setScreen] = useState<Screen>("compose");
  const [drafts, setDrafts] = useState({ expert: "", agent: "" });
  const [turns, setTurns] = useState<Partial<Record<Page, Turn>>>({});
  const [connection, setConnection] = useState<Provider>();
  const [notice, setNotice] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const turn = turns[page];
  const expert = page === "expert";

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function complete(provider: Provider, message = "") {
    setNotice(message);
    setConnection(provider);
    setTurns({ ...turns, [page]: { text: drafts[page], provider } });
    setScreen("compose");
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
    <>
      <header className="mb-5 flex items-center justify-between gap-2">
        <img src="/braindrive-logo.svg" alt="BrainDrive" className="w-[42%] max-w-36" />
        <Button variant="ghost" className="min-h-11 px-1 text-bd-text-primary" onClick={() => {
          setPage(expert ? "agent" : "expert");
          setNotice("");
          setCancelled(false);
          setScreen("compose");
        }}>
          {expert ? <MessageSquare /> : <Plus />}{expert ? "Your Agent" : "Create an Expert"}
        </Button>
      </header>
      {cancelled && <p className="mb-4" role="status">Checkout didn’t complete. Your draft is saved.</p>}
      <FirstConversation key={page} page={page} draft={turn?.text ?? drafts[page]}
        stage={turn ? "sent" : screen}
        onDraftChange={(text) => setDrafts({ ...drafts, [page]: text })}
        onSend={() => {
          setCancelled(false);
          if (connection) complete(connection);
          else setScreen("connect");
        }}
        onCloud={() => setScreen("cloud")} onEdit={() => setScreen("compose")}
        onAdvanced={() => setScreen("advanced")} notice={notice}
        reply={expert ? "What would you like your Expert to ask you before it gets started?" : "What would you like the finished result to look like?"} />
      {turn && <p className="mt-4 text-sm">Sample reply from {turn.provider}. Restart to try another first message.</p>}
    </>
  );
}

export default function OnboardingPreview({ onExit }: { onExit?: () => void }) {
  const [scenario, setScenario] = useState<CloudScenario>("new");
  const [run, setRun] = useState(0);

  return (
    <div className="h-dvh overflow-y-auto bg-bd-bg-primary font-body text-bd-text-primary">
      <aside aria-label="Review controls" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 border-b border-bd-border bg-bd-bg-secondary px-3 py-2 text-sm">
        <p className="text-center max-sm:w-full"><strong>Preview</strong> · No real emails, charges or model calls</p>
        <select aria-label="Scenario" value={scenario} className="min-h-10 rounded-lg border border-bd-steel bg-bd-bg-primary px-2"
          onChange={(event) => setScenario(event.target.value as CloudScenario)}>
          {Object.entries(scenarios).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <Button variant="ghost" onClick={() => setRun(run + 1)}><RotateCcw /> Restart</Button>
        {onExit && <Button variant="outline" onClick={onExit}>Exit to Settings</Button>}
      </aside>
      <main className="mx-auto w-full max-w-[594px] px-5 py-6 sm:py-12">
        <Session key={scenario + run} scenario={scenario} />
      </main>
    </div>
  );
}
