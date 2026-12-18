// Transparent teaching rules, not an AI service or professional advice.
export function suggestStartingPoint(need) {
  const words = need.toLowerCase();
  if (words.includes("inventory") || words.includes("stock")) {
    return { title: "Shared inventory list", reason: "A shared list can show what is on hand and where it is kept.", tradeoff: "Someone must update the list each time an item comes in or goes out." };
  }
  if (words.includes("task") || words.includes("project")) {
    return { title: "Shared task board", reason: "A task board can show the work, the person doing it, and what comes next.", tradeoff: "If the team forgets to move a task, the board can show old news." };
  }
  if (words.includes("schedule") || words.includes("appointment") || /\bmeetings?\b/.test(words)) {
    return { title: "Shared calendar", reason: "A calendar can put dates and reminders in one place.", tradeoff: "A calendar shows when to meet. It does not track who has finished each task." };
  }
  return { title: "Short needs list", reason: "Write down the goal and must-have features before choosing a tool.", tradeoff: "Making the list takes time. You still need to test a tool before you choose it." };
}
