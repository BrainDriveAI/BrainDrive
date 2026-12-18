import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import type { Nodes } from "mdast";
import { Dialog } from "radix-ui";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { openExternalUrl, parseExternalLink } from "@/utils/external-url";

function CopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md bg-bd-bg-secondary/80 text-bd-text-muted transition-colors hover:bg-bd-bg-tertiary hover:text-bd-text-primary"
      aria-label="Copy code"
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

function ReviewedLink({ address, children }: { address: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);

  async function continueToAddress() {
    setOpening(true);
    const opened = await openExternalUrl(address);
    setOpening(false);
    if (opened) setOpen(false);
    else setFailed(true);
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => {
      setFailed(false);
      setOpen(next);
    }}>
      <Dialog.Trigger asChild>
        <button type="button" className="break-all text-left text-bd-amber underline underline-offset-2 hover:text-bd-amber/80">
          {children}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[90vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border border-bd-border bg-bd-bg-primary p-5 text-bd-text-primary shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-bd-text-heading">Open external link</Dialog.Title>
          <Dialog.Description className="text-sm text-bd-text-secondary">
            Review the full address before continuing.
          </Dialog.Description>
          <p dir="ltr" className="select-text break-all rounded bg-bd-bg-secondary p-3 text-sm">{address}</p>
          {failed ? <p role="alert" className="text-sm">BrainDrive couldn’t open this address.</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" variant="outline">Cancel</Button>
            </Dialog.Close>
            <Button type="button" disabled={opening} onClick={() => void continueToAddress()}>Continue</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const address = href && parseExternalLink(href);
  return address ? <ReviewedLink key={address} address={address}>{children}</ReviewedLink> : <span>{children}</span>;
}

function remarkHideHtmlComments() {
  return function visit(node: Nodes): void {
    if (node.type === "html") {
      node.value = node.value.replace(/^(?:\s*<!--.*?-->)+/su, "");
    } else if ("children" in node) {
      node.children.forEach(visit);
    }
  };
}

export default function MarkdownContent({ content, hideHtmlComments = false, preserveLineBreaks = false }: {
  content: string;
  hideHtmlComments?: boolean;
  preserveLineBreaks?: boolean;
}) {
  // Strip XML blocks that some models/proxies emit as plain text
  const cleaned = content
    .replace(/<thinking>[\s\S]*?<\/thinking>/g, "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "")
    .replace(/<tool_response>[\s\S]*?<\/tool_response>/g, "")
    .replace(/<\/?(?:antml:)?function_calls>[\s\S]*?(?:<\/(?:antml:)?function_calls>|$)/g, "")
    .replace(/<(?:antml:)?invoke[\s\S]*?(?:<\/(?:antml:)?invoke>|$)/g, "")
    .replace(/<(?:antml:)?parameter[\s\S]*?(?:<\/(?:antml:)?parameter>|$)/g, "")
    .trim();

  return (
    <ReactMarkdown
      remarkPlugins={[
        remarkGfm,
        ...(preserveLineBreaks ? [remarkBreaks] : []),
        ...(hideHtmlComments ? [remarkHideHtmlComments] : []),
      ]}
      rehypePlugins={[rehypeHighlight]}
      urlTransform={(value, key, node) =>
        node.tagName === "img" && key === "src" ? value : defaultUrlTransform(value)}
      components={{
        pre({ children }) {
          let codeText = "";
          const codeChild = children as {
            props?: {
              children?: unknown;
            };
          };

          if (codeChild?.props?.children) {
            codeText = typeof codeChild.props.children === "string"
              ? codeChild.props.children
              : String(codeChild.props.children);
          }

          return (
            <div className="group relative my-3">
              <CopyButton code={codeText} />
              <pre className="overflow-x-auto rounded-lg border border-bd-border bg-bd-bg-secondary p-4 text-sm leading-6">
                {children}
              </pre>
            </div>
          );
        },
        code({ className, children, ...props }) {
          const isInline = !className;

          if (isInline) {
            return (
              <code className="rounded bg-bd-bg-secondary px-1.5 py-0.5 text-sm text-bd-amber" {...props}>
                {children}
              </code>
            );
          }

          return (
            <code className={className} {...props}>
              {children}
            </code>
          );
        },
        h1({ children }) {
          return <h1 className="mb-3 mt-6 text-xl font-semibold text-bd-text-heading">{children}</h1>;
        },
        h2({ children }) {
          return <h2 className="mb-2 mt-5 text-lg font-semibold text-bd-text-heading">{children}</h2>;
        },
        h3({ children }) {
          return <h3 className="mb-2 mt-4 text-base font-semibold text-bd-text-heading">{children}</h3>;
        },
        p({ children }) {
          return <p className="mb-3 last:mb-0">{children}</p>;
        },
        ul({ children }) {
          return <ul className="mb-3 ml-6 list-disc space-y-1">{children}</ul>;
        },
        ol({ children }) {
          return <ol className="mb-3 ml-6 list-decimal space-y-1">{children}</ol>;
        },
        li({ children }) {
          return <li className="leading-7">{children}</li>;
        },
        blockquote({ children }) {
          return (
            <blockquote className="my-3 border-l-2 border-bd-amber/40 pl-4 text-bd-text-secondary">
              {children}
            </blockquote>
          );
        },
        table({ children }) {
          return (
            <div className="my-3 overflow-x-auto rounded-lg border border-bd-border">
              <table className="w-full text-sm">{children}</table>
            </div>
          );
        },
        thead({ children }) {
          return <thead className="bg-bd-bg-secondary text-bd-text-heading">{children}</thead>;
        },
        th({ children }) {
          return <th className="px-3 py-2 text-left font-medium">{children}</th>;
        },
        td({ children }) {
          return <td className="border-t border-bd-border px-3 py-2">{children}</td>;
        },
        a: MarkdownLink,
        img({ src, alt }) {
          return (
            <span className="text-bd-text-secondary">
              {alt}{alt && src ? " — " : null}
              {src ? <span className="break-all">{src}</span> : null}
            </span>
          );
        },
        hr() {
          return <hr className="my-4 border-bd-border" />;
        },
        strong({ children }) {
          return <strong className="font-semibold text-bd-text-heading">{children}</strong>;
        }
      }}
    >
      {cleaned}
    </ReactMarkdown>
  );
}
