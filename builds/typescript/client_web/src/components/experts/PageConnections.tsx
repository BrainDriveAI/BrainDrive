import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { authenticatedFetch } from "@/api/auth-adapter";

type Summary = {
  services: string[];
  url: string;
  simulated: boolean;
  unavailable?: boolean;
  receipts: { tool: string; state: string; reference: string }[];
};

const result: Record<string, string> = {
  email_sent: "Email sent", event_confirmed: "Event added", declined: "Declined",
  expired: "Expired", revoked: "Access removed", canceled: "Canceled", dispatch: "Processing",
  unknown: "Unconfirmed · Check Google before retrying",
};

export default function PageConnections({ pageId }: { pageId: string }) {
  const [summary, setSummary] = useState<Summary>();
  useEffect(() => {
    let timer: number | undefined;
    const controller = new AbortController();
    let running = false;
    async function refresh() {
      if (running || document.hidden || controller.signal.aborted) return;
      running = true;
      try {
        const response = await authenticatedFetch("/api/projects/" + encodeURIComponent(pageId) + "/connections", {
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!data.available) {
          setSummary(undefined);
          window.clearInterval(timer);
          return;
        }
        if (!/^http:\/\/127\.0\.0\.1:\d+\/google\/$/.test(data.connection.url)) throw Error();
        setSummary(data.connection);
        timer ??= window.setInterval(refresh, 4000);
      } catch {
        if (!controller.signal.aborted) setSummary(old => old && { ...old, unavailable: true });
      } finally {
        running = false;
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pageId]);
  if (!summary) return null;
  const { receipts, services, unavailable } = summary;
  const count = receipts.filter(r => r.state === "awaiting_approval").length;
  const connected = [services.includes("calendar_create_event") && "Calendar",
    services.includes("email_send_to_self") && "Gmail"].filter(Boolean).join(" and ");
  const label = count ? "Review requests (" + count + ")" : connected ? "Manage connections" : "Connections";
  return <section aria-label="Connections" className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-bd-text-secondary">
    <a className="inline-flex items-center gap-1 rounded-md border border-[#f5a623] px-3 py-1.5 font-medium text-[#f5a623] hover:bg-[#f5a623] hover:text-[#03050a]"
      target="_blank" rel="noopener noreferrer" href={summary.url}>{label}<ExternalLink size={14} aria-hidden /></a>
    <div role="status">
      {summary.simulated && <strong>Simulation · </strong>}
      {unavailable ? "Connections unavailable. Planning still works." :
        count ? "Open Connections to approve or decline." :
        connected ? connected + " connected" : "Optional · Schedule dinners or email your list."}
      {!unavailable && !count && receipts.length > 0 && <div className="text-xs">
        {receipts.filter((r, i) => receipts.findIndex(other => other.tool === r.tool) === i).map(r => (r.tool === "email_send_to_self" ? "Gmail · " : "Calendar · ") +
          (result[r.state] ?? "Check status") + " (" + r.reference + ")").join("  /  ")}
      </div>}
    </div>
  </section>;
}
