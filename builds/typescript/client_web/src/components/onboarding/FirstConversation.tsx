import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, ChevronRight, SlidersHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { SampleTurn } from "./sampleConversation";
import { CortexIntro, CortexReply } from "./CortexReply";

export type FirstConversationProps = {
  page: "expert" | "agent";
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => void;
  stage: "compose" | "connect" | "sent";
  onEdit: () => void;
  onCloud: () => void;
  onAdvanced: () => void;
  turns?: SampleTurn[];
  freshReply?: boolean;
  provider?: string;
  notice?: string;
};

const examples = [
  ["What can I make with what’s in my fridge?", "Help me figure out what to make for dinner with what’s in my fridge."],
  ["How do I reply to this customer?", "Help me reply to customer emails in my own voice."],
  ["How should I prepare for a job interview?", "Help me practice for a job interview, one question at a time."],
];

const primary = "min-h-11 rounded-xl bg-bd-amber font-heading text-[15px] font-bold text-bd-bg-primary hover:bg-bd-amber-hover";
const link = "min-h-11 text-[15px] text-bd-text-primary underline underline-offset-4";
const bubble = "w-fit rounded-[18px] rounded-tl-sm bg-bd-bg-secondary px-4 py-3.5 text-bd-text-heading";
const ownBubble = "ml-auto w-fit max-w-[91%] max-h-[10em] overflow-auto whitespace-pre-wrap rounded-[18px] rounded-br-sm bg-bd-steel/40 px-4 py-3.5";

function ConversationHeading({ page }: Pick<FirstConversationProps, "page">) {
  return (
    <h1 className="mb-4 font-heading text-2xl font-bold tracking-tight text-bd-text-heading sm:text-[31px]">
      {page === "expert" ? "Create your first Expert" : "Your Agent"}
    </h1>
  );
}

function ProviderChoices({ onCloud, onAdvanced }: Pick<FirstConversationProps, "onCloud" | "onAdvanced">) {
  return (
    <div className="mt-4 space-y-2 text-[15px]">
      <Button type="button" className={primary + " mx-auto flex min-h-[50px] w-full whitespace-normal min-[701px]:max-w-[280px]"} onClick={onCloud}>
        Connect to BrainDrive Cloud
      </Button>
      <p className="text-center text-balance">Purchase credits, claim an invitation or use existing credits.</p>
      <button type="button" onClick={onAdvanced}
        className="flex w-full items-center gap-3 border-t border-bd-steel py-4 text-left hover:text-bd-text-heading">
        <SlidersHorizontal aria-hidden size={20} />
        <span className="flex-1">
          <strong className="block font-heading text-base text-bd-text-heading">Advanced</strong>
          Bring your own AI provider
        </span>
        <ChevronRight aria-hidden size={20} />
      </button>
      <details>
        <summary className="cursor-pointer py-2">How credits and your data work</summary>
        BrainDrive sends the prompt and relevant context to a hosted model provider. Hosted Connections share the details
        needed for each action with the connected service. Your Memory stays on your device. Both services draw from one
        prepaid balance. There is no automatic refill. This preview uses fictional prices and sample terms.
      </details>
    </div>
  );
}

type ComposeProps = Pick<FirstConversationProps, "page" | "draft" | "onDraftChange" | "onSend">;

function MessageBox({ page, draft, onDraftChange, onSend, followUp, help, onHelp }: ComposeProps & {
  followUp?: boolean;
  help?: boolean;
  onHelp?: () => void;
}) {
  const expert = page === "expert";
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!followUp || !input.current) return;
    const main = input.current.closest("main");
    if (document.activeElement === document.body || main?.contains(document.activeElement)) {
      input.current.focus({ preventScroll: true });
    }
    if (main) main.scrollTop = main.scrollHeight;
  }, [followUp]);

  return (
    <>
      {help && !draft.trim() && (
        <div role="group" aria-label="Try an example" className="mt-3 grid gap-2">
          {examples.map(([label, text]) => (
            <button key={label} type="button" className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-bd-steel px-3 py-2 text-left text-[15px] hover:bg-bd-bg-secondary"
              onClick={() => { onDraftChange(text); input.current?.focus(); }}>
              {label}<ArrowUpRight size={17} aria-hidden />
            </button>
          ))}
        </div>
      )}
      <form className="mt-6 rounded-2xl border border-bd-steel bg-bd-bg-secondary p-4 focus-within:border-bd-sky"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) onSend(draft);
        }}>
        <textarea ref={input} rows={2} value={draft} onChange={(event) => onDraftChange(event.target.value)}
          aria-label={followUp && expert ? "Reply to Cortex" : expert ? "What Expert would you like to create?" : "Your message"}
          placeholder={followUp && expert ? "Reply to Cortex…" : expert ? "I’d like an Expert that…" : "Message Your Agent…"}
          className="w-full resize-y bg-transparent text-[17px] outline-none placeholder:text-bd-text-nav"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }} />
        <div className="mt-2 flex items-center gap-2">
          {expert && !help && onHelp && <button type="button" className={link} onClick={onHelp}>Help me decide</button>}
          <Button className={primary + " ml-auto"} type="submit" disabled={!draft.trim()}>
            <ArrowUp aria-hidden /> Send
          </Button>
        </div>
      </form>
    </>
  );
}

export function Compose(props: ComposeProps) {
  const { page, draft } = props;
  const expert = page === "expert";
  const [help, setHelp] = useState(false);
  const composer = <MessageBox {...props} help={help} onHelp={() => setHelp(true)} />;
  return (
    <>
      {expert && !help && <CortexIntro />}
      <ConversationHeading page={page} />
      {help && <div className={ownBubble + " mb-3"}>Help me decide</div>}
      <CortexReply key={help ? "help" : "intro"} speaker={expert ? (help ? "cortex" : "intro") : "agent"}
        immediate={!help && !!draft} actions={composer}>
        {!expert ? <p>What would you like to work on?</p> : help ? (
          <p className={bubble}>What’s something you find yourself spending time figuring out over and over again?</p>
        ) : (
          <>
            <p className={bubble}>An Expert is a set of instructions that teaches your BrainDrive how to accomplish something. You can save it for yourself or share it with others.</p>
            <p className={bubble}>What Expert would you like to create?</p>
          </>
        )}
      </CortexReply>
    </>
  );
}

export default function FirstConversation(props: FirstConversationProps) {
  const { page, stage, draft, onEdit, turns = [], notice, freshReply, provider } = props;
  const expert = page === "expert";
  const conversation = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = conversation.current?.closest("main");
    if (main && stage === "sent") main.scrollTop = main.scrollHeight;
  }, [stage, turns.length]);

  return (
    <div ref={conversation} className="text-[17px] leading-[1.43] wrap-anywhere text-bd-text-primary">
      {stage === "compose" ? <Compose key={page} {...props} /> : <ConversationHeading page={page} />}
      {notice && <p role="status" className="mb-3 text-base">{notice}</p>}
      {stage === "connect" && (
        <>
          <div className={ownBubble}>{draft}</div>
          <button type="button" onClick={onEdit} className={link + " ml-auto block"}>Edit draft</button>
          <div className="mt-3">
            <CortexReply speaker={expert ? "cortex" : "agent"} actions={<ProviderChoices {...props} />}>
              <div className={bubble + " space-y-3"}>
                <p>{expert ? "Let’s build your Expert!" : "Let’s start chatting!"}</p>
                <p>You own your BrainDrive, so you choose the AI models and connections that power it.</p>
                <p>Pay as you go with BrainDrive Cloud Credits or bring your own AI provider. No subscription required.</p>
              </div>
            </CortexReply>
          </div>
        </>
      )}
      {stage === "sent" && turns.map(({ text, reply }, index) => {
        const latest = index === turns.length - 1;
        return (
          <div className="mt-4 space-y-3" key={index}>
            <div className={ownBubble}>{text}</div>
            <CortexReply speaker={expert ? "cortex" : "agent"} immediate={!latest || !freshReply}
              actions={latest && (
                <>
                  <p className="text-sm">Sample reply · {provider}</p>
                  <MessageBox {...props} followUp />
                </>
              )}>
              <p className={bubble + " whitespace-pre-wrap"}>{reply}</p>
            </CortexReply>
          </div>
        );
      })}
    </div>
  );
}
