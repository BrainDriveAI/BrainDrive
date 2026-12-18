import { expertWorkFileCommand, suggestedWorkFileName } from "./expert-work-file-command";

it.each([
  ["Save this reply as a file called Week One in Your Files.", "Week One", false],
  ["Save this as “Week One” in Your Files.", "Week One", false],
  ["Could you save it as a Markdown file named Week One?", "Week One", false],
  ["Make my first week care checklist and save it as a file called Week One in Your Files.", "Week One", true],
  ["Draft a checklist, then save the checklist as Week One in Your Files", "Week One", true],
])("recognizes an explicit file request %s", (message, name, generate) => {
  expect(expertWorkFileCommand(message, false)).toEqual({ name, generate });
  expect(expertWorkFileCommand(message, true)).toBeUndefined();
});

it.each([
  "How do I save this as Week One in Your Files?",
  "Don’t save this as Week One in Your Files.",
  "Make a checklist and save it as my plan.",
  "> Save this as a file called Week One in Your Files.",
  '“Save this as a file called Week One in Your Files.”',
  "Save this as a file called ../notes in Your Files.",
  "Write an example of this request:\nSave it as a file called Week One in Your Files.",
])("leaves ordinary, quoted or unsafe text in chat %s", (message) => {
  expect(expertWorkFileCommand(message, false)).toBeUndefined();
});

it("uses an opening Markdown heading when suggesting a filename", () => {
  expect(suggestedWorkFileName("# Week One\n\n- Check both pots.")).toBe("Week One");
  expect(suggestedWorkFileName("A plain reply.\n\n# Other material")).toBe("Expert reply");
});
