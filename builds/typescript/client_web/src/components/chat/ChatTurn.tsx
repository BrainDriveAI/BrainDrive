import MarkdownContent from "@/components/markdown/MarkdownContent";
import type { Message } from "@/types/ui";

export function ExpertOpening({ question }: { question: string }) {
  return (
    <article aria-label="Expert opening question" className="py-4">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-bd-text-primary">{question}</p>
    </article>
  );
}

export function ChatTurn({ message }: { message: Exclude<Message, { role: "notice" }> }) {
  if (message.role === "assistant") {
    return (
      <article className="py-4">
        <div className="prose-bd max-w-full text-[15px] leading-7 text-bd-text-primary">
          <MarkdownContent content={message.content} preserveLineBreaks />
        </div>
      </article>
    );
  }
  return (
    <>
      {message.openingQuestion && <ExpertOpening question={message.openingQuestion} />}
      <article className="py-4">
        <div className="flex justify-end">
          <div className="ml-auto w-fit max-w-[80%] rounded-[24px] bg-bd-bg-tertiary px-5 py-4 text-right">
            <div className="whitespace-pre-wrap text-[15px] leading-7 text-bd-text-primary">
              {message.content}
            </div>
          </div>
        </div>
      </article>
    </>
  );
}
