const DISH_IMAGE_RULES: { keywords: string[]; image: string }[] = [
  { keywords: ["biryani"], image: "/images/food/biryani.jpg" },
  { keywords: ["dosa"], image: "/images/food/dosa.jpg" },
  { keywords: ["idli", "vada", "upma"], image: "/images/food/idli.jpg" },
  { keywords: ["noodles", "hakka"], image: "/images/food/noodles.jpg" },
  {
    keywords: ["fried rice", "lemon rice", "jeera rice"],
    image: "/images/food/fried_rice.jpg",
  },
  {
    keywords: ["manchurian", "chilli paneer", "kung pao"],
    image: "/images/food/manchurian.jpg",
  },
  {
    keywords: ["paneer butter", "kadai paneer", "paneer tikka masala"],
    image: "/images/food/paneer.jpg",
  },
  {
    keywords: ["butter chicken", "chettinad chicken", "rogan josh"],
    image: "/images/food/butter_chicken.jpg",
  },
  { keywords: ["thali"], image: "/images/food/thali.jpg" },
  { keywords: ["chole"], image: "/images/food/chole.jpg" },
  { keywords: ["dal"], image: "/images/food/dal.jpg" },
  { keywords: ["paratha"], image: "/images/food/paratha.jpg" },
  { keywords: ["pav bhaji"], image: "/images/food/pav_bhaji.jpg" },
  { keywords: ["vada pav", "dabeli"], image: "/images/food/vada_pav.jpg" },
  {
    keywords: ["pani puri", "bhel puri", "sprouts chaat"],
    image: "/images/food/chaat.jpg",
  },
  { keywords: ["kathi roll"], image: "/images/food/kathi_roll.jpg" },
  {
    keywords: ["salad", "quinoa", "khichdi", "chicken bowl"],
    image: "/images/food/salad.jpg",
  },
  {
    keywords: ["gulab jamun", "peanut chikki"],
    image: "/images/food/gulab_jamun.jpg",
  },
  {
    keywords: ["rasmalai", "custard"],
    image: "/images/food/rasmalai.jpg",
  },
  { keywords: ["brownie"], image: "/images/food/brownie.jpg" },
  { keywords: ["fish fry"], image: "/images/food/fish_fry.jpg" },
  {
    keywords: ["prawn", "crab", "seafood"],
    image: "/images/food/seafood.jpg",
  },
];

const CUISINE_IMAGE_MAP: Record<string, string> = {
  "south indian": "/images/food/dosa.jpg",
  chinese: "/images/food/noodles.jpg",
  biryani: "/images/food/biryani.jpg",
  "street food": "/images/food/pav_bhaji.jpg",
  healthy: "/images/food/salad.jpg",
  desserts: "/images/food/gulab_jamun.jpg",
  "north indian": "/images/food/paneer.jpg",
  seafood: "/images/food/seafood.jpg",
};

export function getDishImageUrl(dishName: string, cuisine?: string): string {
  const lower = dishName.toLowerCase();
  for (const rule of DISH_IMAGE_RULES) {
    if (rule.keywords.some((kw) => lower.includes(kw))) {
      return rule.image;
    }
  }
  if (cuisine) {
    const c = CUISINE_IMAGE_MAP[cuisine.trim().toLowerCase()];
    if (c) return c;
  }
  return "/images/food/thali.jpg";
}

export function getRestaurantImageUrl(
  cuisine: string,
  restaurantName = ""
): string {
  const c = CUISINE_IMAGE_MAP[cuisine.trim().toLowerCase()];
  if (c) return c;
  const lower = restaurantName.toLowerCase();
  for (const rule of DISH_IMAGE_RULES) {
    if (rule.keywords.some((kw) => lower.includes(kw))) {
      return rule.image;
    }
  }
  return "/images/food/thali.jpg";
}
