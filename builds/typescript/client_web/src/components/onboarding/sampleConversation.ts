export type SampleTurn = { text: string; reply: string };

// Local review scripts only. The preview never sends a message or saves an Expert.
export function sampleReply(page: "agent" | "expert", history: SampleTurn[], text: string) {
  const first = history[0]?.text ?? text;
  const food = /fridge|refrigerator|ingredient|meals?|dinner|cook|recipe|pantry/i.test(first);
  const answers = [...history.map((turn) => turn.text), text];
  const short = (answer: string) => answer.length > 160 ? answer.slice(0, 157) + "…" : answer;

  if (page === "agent") {
    if (food && !history.length) return "What ingredients do you have on hand, and how much time do you have?";
    if (!history.length) return "What would you like the finished result to look like?";
    if (history.length === 1) return food
      ? "One quick option is a skillet meal. Start with the ingredients that take longest to cook, then add anything delicate at the end. Are there any foods you want to avoid?"
      : "What constraints should I keep in mind for this task?";
    if (history.length === 2) return "Here’s a sample brief for this chat.\n\nGoal — " + short(first)
      + "\nDetails — " + short(answers[1]) + "\nConstraints — " + short(text) + "\n\nWhat would you change?";
    return "One more detail for the sample brief — " + short(text) + "\n\nWhat should we work through next?";
  }

  if (!history.length) return food
    ? "Let’s make a meal-planning Expert. Besides what’s in your fridge, what should it ask about before suggesting a meal?"
    : "What would you like your Expert to ask you before it gets started?";
  if (history.length === 1) return food
    ? "Should it offer a few meal ideas to choose from or give you one recipe with step-by-step instructions?"
    : "What should your Expert give you at the end? You can describe the format or share an example.";
  if (history.length === 2) return food
    ? "Should it stick to ingredients you already have, or can it suggest a short shopping list?"
    : "Are there any rules your Expert should always follow?";
  const lines = [
    "Goal — " + short(first),
    (food ? "Ask about fridge ingredients and these details — " : "Ask about — ") + short(answers[1]),
    "Result — " + short(answers[2]),
    "Rules — " + short(answers[3]),
    ...answers.slice(4).map((change) => "Refinement — " + short(change)),
  ];
  return "Here’s a sample instruction draft.\n\n" + lines.join("\n")
    + "\n\nWhat would you change? This preview keeps the draft in this chat only.";
}
