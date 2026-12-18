const saveRequest = /^(?:please\s+|(?:can|could|would) you\s+)?save (?:this reply|this response|the reply|the response|this|that|it) as (?:a (?:text |markdown )?file (?:called|named) )?(.+?)( in Your Files)?[.!?]?$/iu;
const draftRequest = /^((?:please )?(?:make|write|draft|create|generate|prepare|turn|build|give|summarize|format)\b.+?)(?:,? (?:and(?: then)?|then) )(save (?:this|that|it|the (?:reply|response|checklist|draft)) as .+)$/iu;

export function expertWorkFileCommand(message: string, includesTransferredText: boolean) {
  if (includesTransferredText || /[\r\n]/u.test(message)) return;
  const input = message.trim();
  const generation = draftRequest.exec(input);
  const command = generation?.[2] ?? input;
  const match = saveRequest.exec(command.replace(/^save the (?:checklist|draft) /iu, "save it "));
  if (!match || (!match[2] && (generation || !/ as a (?:text |markdown )?file (?:called|named) /iu.test(command)))) return;

  let name = match[1]!.trim();
  if (/^"[^"]+"$/u.test(name) || /^“[^”]+”$/u.test(name)) name = name.slice(1, -1).trim();
  if (!/^[\p{L}\p{N}][^"“”\\/<>]*$/u.test(name) || name.length > 120) return;
  return { name, generate: Boolean(generation) };
}

export function suggestedWorkFileName(content: string) {
  const heading = /^\s*#{1,6}[ \t]+([^\n]+)\s*(?:\n|$)/u.exec(content)?.[1];
  return heading?.replace(/\s+#+$/u, "").trim().slice(0, 120) || "Expert reply";
}
