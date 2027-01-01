import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, SlidersHorizontal } from "lucide-react";

import { DraftComposer } from "@/components/chat/ComposerDock";
import EmptyState from "@/components/chat/EmptyState";
import { Button } from "@/components/ui/button";
import { ROOT_AGENT_PROJECT_ID } from "@/lib/rootAgent";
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

function revealReply(label: HTMLParagraphElement | null) {
  label?.scrollIntoView?.({ block: "nearest" });
}

const examples = [
  ["What can I make with what’s in my fridge?", "Help me figure out what to make for dinner with what’s in my fridge."],
  ["How do I reply to this customer?", "Help me reply to customer emails in my own voice."],
  ["How should I prepare for a job interview?", "Help me practice for a job interview, one question at a time."],
];

const primary = "min-h-11 rounded-xl bg-bd-amber font-heading text-[15px] font-bold text-bd-bg-primary hover:bg-bd-amber-hover";
const link = "min-h-11 text-[15px] text-bd-text-primary underline underline-offset-4";
const bubble = "w-fit rounded-[18px] rounded-tl-sm bg-bd-bg-secondary px-4 py-3.5 text-bd-text-heading";
const ownBubble = "ml-auto w-fit max-w-[80%] whitespace-pre-wrap rounded-[24px] bg-bd-bg-tertiary px-5 py-4 text-right text-[15px] leading-7";

function ConversationHeading({ page, chat }: Pick<FirstConversationProps, "page"> & { chat?: boolean }) {
  return (
    <h1 className={chat
      ? "shrink-0 bg-bd-bg-primary px-4 pb-2 pt-3 font-heading text-sm font-semibold text-bd-text-heading sm:px-8 md:px-4 md:pb-3 md:pt-5"
      : "mb-4 font-heading text-2xl font-bold tracking-tight text-bd-text-heading sm:text-[31px]"}>
      {page === "expert" ? "Create your first Expert" : "Your Agent"}
    </h1>
  );
}

export function CloudExplainerLink() {
  return (
    <a href="https://www.braindrive.ai/cloud" target="_blank" rel="noopener noreferrer"
      className={link + " inline-flex items-center gap-1 rounded-sm hover:text-bd-text-heading focus-visible:outline-2 focus-visible:outline-bd-sky"}>
      How BrainDrive Cloud works <ArrowUpRight aria-hidden size={16} />
    </a>
  );
}

function ProviderChoices({ onCloud, onAdvanced }: Pick<FirstConversationProps, "onCloud" | "onAdvanced">) {
  return (
    <div className="mt-4 space-y-2 text-[15px]">
      <Button type="button" className={primary + " mx-auto flex min-h-[50px] w-full whitespace-normal min-[701px]:max-w-[280px]"} onClick={onCloud}>
        Connect to BrainDrive Cloud
      </Button>
      <p className="text-center text-balance">Purchase credits, claim an invitation or use existing credits.</p>
      <div className="text-center"><CloudExplainerLink /></div>
      <button type="button" onClick={onAdvanced}
        className="flex w-full items-center gap-3 border-t border-bd-steel py-4 text-left hover:text-bd-text-heading">
        <SlidersHorizontal aria-hidden size={20} />
        <span className="flex-1">
          <strong className="block font-heading text-base text-bd-text-heading">Advanced</strong>
          Bring your own AI provider
        </span>
        <ChevronRight aria-hidden size={20} />
      </button>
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
      {expert && !help && onHelp && (
        <button type="button" onClick={onHelp}
          className="mt-8 rounded-xl bg-bd-amber px-6 py-3 text-sm font-medium text-bd-bg-primary transition-colors hover:bg-bd-amber-hover">
          Help me decide
        </button>
      )}
      <DraftComposer inputRef={input} onSend={(text) => onSend(text)} draft={{
        value: draft,
        onChange: onDraftChange,
        label: followUp && expert ? "Reply to Cortex" : expert ? "What Expert would you like to create?" : "Your message",
        placeholder: followUp && expert ? "Reply to Cortex…" : expert ? "I’d like an Expert that…" : "Message Your Agent…",
        actionLabel: "Send",
      }} />
    </>
  );
}

export function Compose(props: ComposeProps) {
  const { page, draft } = props;
  const [help, setHelp] = useState(false);
  if (page === "agent") {
    return (
      <>
        <EmptyState projectId={ROOT_AGENT_PROJECT_ID} onSuggestionClick={(starter) => {
          props.onDraftChange(starter);
          props.onSend(starter);
        }} />
        <MessageBox {...props} />
      </>
    );
  }

  const composer = <MessageBox {...props} help={help} onHelp={() => setHelp(true)} />;
  return (
    <div className={help ? "mx-auto w-full max-w-[780px]" : "mx-auto flex w-full max-w-[400px] flex-col items-center text-center"}>
      {!help && <CortexIntro />}
      {help && <div className={ownBubble + " mb-6"}>Help me decide</div>}
      <CortexReply key={help ? "help" : "intro"} speaker={help ? "cortex" : "intro"}
        immediate={!help && !!draft} actions={composer}>
        {help ? (
          <p className="text-[15px] leading-7">What’s something you find yourself spending time figuring out over and over again?</p>
        ) : (
          <>
            <h2 className="font-heading text-lg font-medium text-bd-text-heading">What Expert would you like to create?</h2>
            <p className="text-sm text-bd-text-muted">An Expert is a set of instructions that teaches your BrainDrive how to accomplish something. You can save it for yourself or share it with others.</p>
          </>
        )}
      </CortexReply>
    </div>
  );
}

export default function FirstConversation(props: FirstConversationProps) {
  const { page, stage, draft, onEdit, turns = [], notice, freshReply, provider } = props;
  const expert = page === "expert";
  const conversation = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = conversation.current;
    if (list && stage === "sent") list.scrollTop = list.scrollHeight;
  }, [stage, turns.length]);

  if (stage === "connect") {
    return (
      <div className="text-[17px] leading-[1.43] wrap-anywhere text-bd-text-primary">
        <ConversationHeading page={page} />
        {notice && <p role="status" className="mb-3 text-base">{notice}</p>}
        <div className={ownBubble + " max-h-[10em] overflow-auto"}>{draft}</div>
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
      </div>
    );
  }

  const agentWelcome = !expert && stage === "compose";
  return (
    <div className="flex h-full flex-col wrap-anywhere text-bd-text-primary">
      <ConversationHeading page={page} chat />
      <div ref={conversation} className={`flex min-h-0 flex-1 flex-col overflow-y-auto ${agentWelcome ? "" : "px-6"}`}>
        <div className={agentWelcome ? "my-auto w-full" : stage === "compose" ? "my-auto w-full pt-6 pb-[5.5rem]" : "mx-auto w-full max-w-[780px] py-6"}>
          {notice && <p role="status" className="mb-3 text-center text-base">{notice}</p>}
          {stage === "compose" && <Compose key={page} {...props} />}
          {turns.map(({ text, reply }, index) => {
            const latest = index === turns.length - 1;
            return (
              <div className="mt-4 space-y-3" key={index}>
                <div className={ownBubble}>{text}</div>
                <CortexReply speaker={expert ? "cortex" : "agent"} immediate={!latest || !freshReply}
                  actions={latest && (
                    <>
                      <p ref={revealReply} className="text-sm">Sample reply · {provider}</p>
                      <MessageBox {...props} followUp />
                    </>
                  )}>
                  <p className="whitespace-pre-wrap text-[15px] leading-7">{reply}</p>
                </CortexReply>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
