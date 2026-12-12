import { expect, it } from "vitest";
import { editableExpertDraft, parseExpertDraftReview } from "./ExpertDraftReview";

const review = {
  type: "expert-draft",
  name: "Shadow Atlas",
  instructions_path: "skills/shadow-atlas/SKILL.md",
  files: [
    { path: "plugin.json", content: "{}" },
    { path: "skills/shadow-atlas/SKILL.md", content: "---\nname: \"shadow-atlas\"\ndescription: \"Map everyday shadows.\"\n---\n\nAsk where the shadow fell.\n" },
    { path: "skills/observation-check/SKILL.md", content: "---\nname: \"observation-check\"\ndescription: \"Check each observation.\"\n---\n\nAsk when it happened.\n" },
    { path: "skills/shadow-atlas/assets/log.md", content: "# Observation log\n" },
    { path: "skills/shadow-atlas/references/guide.md", content: "Use the owner's observations.\n" },
  ],
  findings: [],
  work: { goal: "Track the changing light." },
  first_task: { message: "I saw a shadow on the steps.", expected: "A question about the observation." },
};

it("opens the complete draft from an older structured approval without editor fields", () => {
  const draftReview = parseExpertDraftReview(JSON.stringify(review));

  expect(draftReview && editableExpertDraft(draftReview)).toEqual({
    name: "Shadow Atlas",
    description: "Map everyday shadows.",
    instructions: "Ask where the shadow fell.",
    skills: [
      { name: "Observation check", description: "Check each observation.", instructions: "Ask when it happened." },
    ],
    templates: [{ name: "log.md", content: "# Observation log\n" }],
    references: [{ name: "guide.md", content: "Use the owner's observations.\n" }],
    work: review.work,
    first_task: review.first_task,
  });
});

it("keeps review-only access when the editor cannot preserve a file", () => {
  const draftReview = {
    ...review,
    files: [...review.files, { path: "skills/observation-check/assets/extra.md", content: "# Extra" }],
  };

  expect(editableExpertDraft(draftReview)).toBeNull();
});
