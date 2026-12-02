# Named Expert skills

When the owner explicitly asks to use a skill by name, call `memory_resolve_expert_skill` for that name before considering any other skill.

- If the status is `available`, read its `skill_path` with `memory_read` and follow the skill in this reply, even if its description would ordinarily match a different task.
- If the status is `unavailable`, say which skill was unavailable and include every exact name from `available_skills` in your reply. If the list is empty, say this Expert has no additional skills. Skip other skills for this request and answer the rest of the owner's message normally.
- If the lookup fails, say you couldn't check the Expert's skills and continue with the rest of the request. Use confirmed names only.
