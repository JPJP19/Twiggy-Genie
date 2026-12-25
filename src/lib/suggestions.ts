export interface MealWindowSuggestion {
  period: string;
  greeting: string;
  recommendedCuisines: string[];
  prompts: string[];
}

export function getTimeOfDaySuggestion(now = new Date()): MealWindowSuggestion {
  // Convert to IST (UTC+5:30)
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const istHour = new Date(istMs).getUTCHours();

  if (istHour >= 6 && istHour < 11) {
    return {
      period: "Breakfast",
      greeting: "Good morning! Light South Indian tiffins and healthy bowls are popular right now.",
      recommendedCuisines: ["South Indian", "Healthy"],
      prompts: [
        "Light South Indian breakfast under ₹250",
        "Healthy breakfast option that arrives fast",
      ],
    };
  }
  if (istHour >= 11 && istHour < 16) {
    return {
      period: "Lunch",
      greeting: "Lunchtime! Fast meals, biryani combos, and thalis deliver quickest right now.",
      recommendedCuisines: ["North Indian", "Biryani", "South Indian"],
      prompts: [
        "Order something spicy under ₹300 that arrives in 30 minutes",
        "Quick lunch meal under ₹350",
      ],
    };
  }
  if (istHour >= 16 && istHour < 19) {
    return {
      period: "Evening Snacks",
      greeting: "Chai-time cravings! Street food and desserts are trending this evening.",
      recommendedCuisines: ["Street Food", "Desserts", "Chinese"],
      prompts: [
        "Evening street food snack under ₹200",
        "Sweet dessert under ₹180",
      ],
    };
  }
  if (istHour >= 19 && istHour < 23) {
    return {
      period: "Dinner",
      greeting: "Dinner hours! North Indian curries, biryani, and Chinese favourites are open.",
      recommendedCuisines: ["North Indian", "Biryani", "Chinese"],
      prompts: [
        "Dinner under ₹350 that arrives fast",
        "Spicy dinner option under ₹300",
      ],
    };
  }
  return {
    period: "Late Night",
    greeting: "Late-night cravings! Let's check which kitchens are still open near you.",
    recommendedCuisines: ["Biryani", "Desserts", "Street Food"],
    prompts: [
      "What open restaurants are delivering right now?",
      "Late-night dessert spot that is open",
    ],
  };
}
