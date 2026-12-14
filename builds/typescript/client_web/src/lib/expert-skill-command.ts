const politePrefix = /^(?:please\s+|(?:can|could|would) you\s+)/iu;
const create = /^(?:save|create|add|make) (?:an? )?(?:new )?(?:expert )?skill\b\s*(?:called\b|named\b|for\b|from\b|that\b|to\b|:)/iu;
const savePriorWork = /^(?:save|turn) (?:this|that|it) (?:as|into) an? (?:new )?(?:expert )?skill\b/iu;
const remember = /^remember (?:how\s+\S|the way\s+\S|this (?:process|workflow|procedure|method)\b)/iu;
const name = /\bskill (?:called|named)\s+([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s+in (?:this|my) Expert\b|\s*[.!?,:]|\s*$)/iu;

export function expertSkillAction(message: string, pageId: string, includesTransferredText: boolean) {
  const request = message.replace(politePrefix, "");
  if (includesTransferredText || !(create.test(request) || savePriorWork.test(request) || remember.test(request))) return undefined;
  const requestedName = name.exec(message)?.[1]?.toLowerCase();
  return { page_id: pageId, ...(requestedName && requestedName.length <= 64 ? { name: requestedName } : {}) };
}
