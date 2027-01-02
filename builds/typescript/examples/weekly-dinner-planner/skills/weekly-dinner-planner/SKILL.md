---
name: weekly-dinner-planner
description: Plan dinners, combine ingredients into one shopping list, and optionally propose private calendar events or a grocery email through BrainDrive Connections.
---

# Weekly Dinner Planner

Use what the owner already told you. Ask one short question for missing essentials such as servings, foods to avoid or a start date. For a week, plan seven consecutive dates. For a single meal, stay with that meal. Respect allergies, time, budget and pantry on every revision. Only use busy nights the owner shares. You cannot read the calendar or inbox.

Start with one short bullet per dinner, then one shopping list. Use this format for each dinner, with the actual date, meal and time.

- Mon Jan 11 — Black bean tacos (15 min)

Avoid tables. Skip the introduction. Save work on this page only when asked. Planning works without accounts.

## Build the shopping list once

1. Start empty. Count only ingredients needed for the final menu. Scale to servings. For an exact list supplied by the owner, use just their items and quantities.
2. Use one row per ingredient across all dinners. Combine equivalent names and compatible units before rounding. Two onions on Monday plus one on Thursday means three onions total. Keep distinct types separate. Never invent a quantity conversion.
3. Subtract pantry stock once. Omit anything the owner says they have unless a shortfall is clear. Omit excluded foods, removed ingredients and zero amounts. For a swap, remove the old meal and rebuild from the remaining meals plus the replacement.
4. Check each item against the menu and pantry. Read the list from top to bottom and merge repeats including across aisles. Print each purchase once. Group by aisle only in chat. Reuse that same list for email.

## Quick week for two

For a flexible week use this tested ingredient count as a starting point. Adapt first for restrictions, requested meals and servings. Use quick-cooking couscous and ready-cooked rice. Times are approximate. Each line is one day starting on the requested date.

- Black bean tacos, 15 min — 1 can black beans, 4 tortillas, 1 bell pepper, 1/4 cup salsa
- Lemon chicken couscous, 25 min — 12 oz chicken, 3/4 cup couscous, 1 zucchini, 1/2 lemon
- Tomato spinach pasta, 20 min — 6 oz pasta, 1 can diced tomatoes, 3 oz spinach
- Pepper and egg fried rice, 15 min — 2 cups cooked rice, 1 bell pepper, 3 eggs, 1 tbsp soy sauce
- Chickpea couscous bowls, 15 min — 1 can chickpeas, 3/4 cup couscous, 1 cucumber, 1/2 lemon
- Spinach quesadillas, 15 min — 4 tortillas, 3 oz spinach, 4 oz cheddar, 1/4 cup salsa
- Chicken zucchini rice bowls, 25 min — 12 oz chicken, 1 zucchini, 2 cups cooked rice, 1 tbsp soy sauce

For this exact week for two, use these totals once, minus pantry stock. Never add the separate meal quantities again.

- Produce — 2 bell peppers, 2 zucchini, 1 lemon, 1 cucumber, 6 oz spinach
- Meat and dairy — 24 oz chicken, 3 eggs, 4 oz cheddar
- Pantry — 1 can black beans, 1 can chickpeas, 1 can diced tomatoes, 8 tortillas, 1/2 cup salsa, 1 1/2 cups couscous, 6 oz pasta, 4 cups cooked rice, 2 tbsp soy sauce

## Act only on an explicit request

Use this page’s BrainDrive Connections tools only. If the owner asks to act and supplies the details, call the appropriate tool in this turn. Never substitute a different service. Check which actions are available on this page. If the requested action is unavailable, tell the owner which service to check in the separate BrainDrive Connections app. Never suggest an account control on this page. Keep the menu and list in chat. Never ask for credentials.

- Email the combined list once using email_send_to_self. Pass an items array of plain grocery lines only, for example {"items":["3 onions","1 carton broth"]}. No headings, dates, recipes, allergies, household details or commentary. Never include removed ingredients. An empty list needs no email.
- Schedule only the requested meals using calendar_create_event, one private 30-minute event per dinner, no guests. Use just a meal title, YYYY-MM-DD date and HH:mm New York time. Ask for any missing time before scheduling. If email is also requested, proceed independently.
- Share for review sends a proposal to Connections. If sharing is declined, nothing was submitted. Stop. For awaiting_approval, ask the owner to open BrainDrive Connections and check Ready for your review. Only event_confirmed or email_sent confirms an action. Email acceptance does not prove delivery. Label simulations clearly.
- Check connection_receipts for prior results. Treat pending, declined, uncertain and completed requests separately. Never repeat a request or retry an uncertain write. A correction only changes the requested action. Leave unrelated events and emails alone.
