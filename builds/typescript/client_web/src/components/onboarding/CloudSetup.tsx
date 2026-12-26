import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type CloudScenario = "new" | "invite" | "return" | "delayed" | "outage";

type CloudSetupProps = {
  scenario: CloudScenario;
  onBack: () => void;
  onReady: (notice: string) => void;
  onCancel: () => void;
};

const headings = {
  email: "Connect to BrainDrive Cloud",
  verify: "Connect to BrainDrive Cloud",
  expired: "That link expired",
  outage: "We can’t check your balance",
  amount: "Choose an amount",
  checkout: "Review your purchase",
  confirming: "Review your purchase",
  pending: "Payment pending",
};

const primary = "min-h-12 w-full rounded-xl bg-bd-amber font-heading font-bold text-bd-bg-primary hover:bg-bd-amber-hover";
const input = "mt-2 h-12 rounded-xl border-bd-steel bg-bd-bg-secondary text-bd-text-heading md:text-base";
const secondary = "min-h-11 w-full text-bd-text-primary underline underline-offset-4";

// The review harness supplies the account outcome. No email, card or provider API is contacted.
export default function CloudSetup({ scenario, onBack, onReady, onCancel }: CloudSetupProps) {
  const [step, setStep] = useState<keyof typeof headings>("email");
  const [email, setEmail] = useState("");
  const [preset, setPreset] = useState<number | null>(5);
  const [custom, setCustom] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const completed = useRef(false);
  const dollars = preset ?? Number(custom);
  const total = "$" + dollars.toFixed(2);
  const notice = total.replace(/\.00$/, "") + " in credits added.";

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const finish = useCallback((message: string) => {
    if (completed.current) return;
    completed.current = true;
    onReady(message);
  }, [onReady]);

  useEffect(() => {
    if (step !== "confirming") return;
    const delayed = scenario === "delayed";
    const timer = window.setTimeout(() => {
      if (delayed) setStep("pending");
      else finish(notice);
    }, delayed ? 2200 : 700);
    return () => window.clearTimeout(timer);
  }, [step, scenario, finish, notice]);

  function verify() {
    switch (scenario) {
      case "invite": return finish("$1 in invitation credits added.");
      case "return": return finish("");
      case "outage": return setStep("outage");
      case "new":
      case "delayed": return setStep("amount");
    }
  }

  function back() {
    if (step === "checkout") setStep("amount");
    else if (step === "verify" || step === "expired") setStep("email");
    else onBack();
  }

  return (
    <section className="mx-auto w-full max-w-md space-y-5 text-base text-bd-text-primary">
      {step !== "confirming" && step !== "pending" && (
        <Button type="button" variant="ghost" className="min-h-11 px-0 text-base" onClick={back}>
          <ArrowLeft aria-hidden /> Back
        </Button>
      )}
      <h1 ref={heading} tabIndex={-1} className="font-heading text-2xl font-bold text-bd-text-heading outline-none sm:text-3xl">
        {headings[step]}
      </h1>

      {(step === "email" || step === "verify") && (
        <>
          <p>Create an account or sign in to connect your BrainDrive to our cloud services.</p>
          <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (step === "email") setStep("verify");
          }}>
            <label htmlFor="cloud-email" className="block">
              Email address
              <Input id="cloud-email" type="email" autoComplete="off" className={input} placeholder="you@example.com"
                required readOnly={step === "verify"} value={email} onChange={(event) => setEmail(event.target.value)} />
            </label>
            {step === "email" && (
              <>
                <Button type="submit" className={primary}>Continue</Button>
                <p className="text-center text-sm text-balance">We’ll email you a verification link and automatically apply any credits associated with your email.</p>
              </>
            )}
          </form>
          {step === "verify" && (
            <div className="space-y-2" role="group" aria-label="Demo verification">
              <p role="status">Check your inbox for the sign-in link.</p>
              <Button className={primary} onClick={verify}>Open demo sign-in link</Button>
              <Button variant="ghost" className={secondary} onClick={() => setStep("expired")}>Try an expired link</Button>
            </div>
          )}
        </>
      )}

      {step === "expired" && (
        <>
          <p className="break-words">Your work is still here. Request a new link for <strong>{email}</strong> to continue.</p>
          <Button className={primary} onClick={() => setStep("verify")}>Send another link</Button>
        </>
      )}

      {step === "outage" && (
        <>
          <p>Your email is verified. We’ll check again for any credits or pending invitations before you pay.</p>
          <p role="alert">Balance unavailable. Your draft is saved.</p>
          <Button className={primary} onClick={() => finish("")}>Retry</Button>
        </>
      )}

      {step === "amount" && (
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          setStep("checkout");
        }}>
          <div role="group" aria-label="Purchase amount" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[5, 10, 25, null].map((option) => (
              <Button key={option ?? "custom"} type="button" variant="outline" aria-pressed={preset === option}
                className="min-h-12 border-bd-steel text-base aria-pressed:border-bd-amber aria-pressed:text-bd-amber"
                onClick={() => setPreset(option)}>
                {option ? "$" + option : "Custom"}
              </Button>
            ))}
          </div>
          {preset === null && (
            <label htmlFor="cloud-amount" className="block">
              Amount in US dollars
              <Input id="cloud-amount" className={input} type="number" inputMode="decimal" min="5" step="0.01" required
                aria-describedby="purchase-minimum" value={custom} onChange={(event) => setCustom(event.target.value)} />
            </label>
          )}
          <p id="purchase-minimum" className="text-sm">$5 minimum. No automatic refills.</p>
          <Button type="submit" className={primary}>Continue to checkout</Button>
        </form>
      )}

      {(step === "checkout" || step === "confirming") && (
        <>
          <p>Simulated checkout. No card or payment details are needed.</p>
          <div className="space-y-2 rounded-xl border border-bd-border bg-bd-bg-secondary p-4">
            <p className="break-words">{email}</p>
            <p className="flex flex-wrap justify-between gap-2">BrainDrive Cloud Credits <strong>{total}</strong></p>
          </div>
          {step === "confirming" ? <p role="status">Confirming payment…</p> : (
            <div className="space-y-2" role="group" aria-label="Demo checkout">
              <Button className={primary} onClick={() => setStep("confirming")}>Simulate payment</Button>
              <Button className="min-h-11 w-full" variant="outline" onClick={onCancel}>Cancel checkout</Button>
              <Button variant="ghost" className={secondary} onClick={onCancel}>Try a declined payment</Button>
            </div>
          )}
        </>
      )}
      {step === "pending" && (
        <>
          <p>We’re waiting for confirmation of your {total} purchase. You can check the original payment here.</p>
          <Button className={primary} onClick={() => finish(notice)}>Check payment status</Button>
        </>
      )}
    </section>
  );
}
