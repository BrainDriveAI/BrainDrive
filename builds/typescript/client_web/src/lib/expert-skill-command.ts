const request = /^(?:please\s+|(?:can|could|would) you\s+)?(?:(?:save|create|add|make) (?:an? )?(?:new )?(?:expert )?skill\b\s*(?:called\b|named\b|for\b|from\b|that\b|to\b|:)|remember (?:how\s+\S|the way\s+\S|this (?:process|workflow|procedure|method)\b))/iu;
const name = /\bskill (?:called|named)\s+([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s+in (?:this|my) Expert\b|\s*[.!?,:]|\s*$)/iu;

export function expertSkillAction(message: string, pageId: string, includesTransferredText: boolean) {
  if (includesTransferredText || !request.test(message)) return undefined;
  const requestedName = name.exec(message)?.[1]?.toLowerCase();
  return { page_id: pageId, ...(requestedName && requestedName.length <= 64 ? { name: requestedName } : {}) };
}
