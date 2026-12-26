import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";
export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface QuoteItemSnapshot {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
}

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  diet: text("diet").$type<DietType>().notNull().default("veg"),
  allergens: jsonb("allergens").$type<string[]>().notNull().default([]),
  budget: integer("budget").notNull().default(500),
  phone: text("phone"),
  phoneVerified: boolean("phone_verified").notNull().default(false),
  emailVerified: boolean("email_verified").notNull().default(false),
  isEval: boolean("is_eval").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull().default("default"),
    scopes: jsonb("scopes")
      .$type<string[]>()
      .notNull()
      .default(["mcp:read", "mcp:write"]),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId)]
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (table) => [
    index("restaurants_city_idx").on(table.city),
    index("restaurants_cuisine_idx").on(table.cuisine),
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: text("veg_type").$type<VegType>().notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: jsonb("allergens").$type<string[]>().notNull().default([]),
    containsAllergens: jsonb("contains_allergens")
      .$type<string[]>()
      .notNull()
      .default([]),
    mayContainAllergens: jsonb("may_contain_allergens")
      .$type<string[]>()
      .notNull()
      .default([]),
    ingredientList: jsonb("ingredient_list")
      .$type<string[]>()
      .notNull()
      .default([]),
    sharedEquipment: boolean("shared_equipment").notNull().default(false),
    allergenVerifiedBy: text("allergen_verified_by"),
    lastVerifiedAt: timestamp("last_verified_at"),
    price: integer("price").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
  },
  (table) => [
    index("dishes_restaurant_idx").on(table.restaurantId),
    index("dishes_price_idx").on(table.price),
    index("dishes_veg_type_idx").on(table.vegType),
  ]
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("cart_user_dish_uniq").on(table.userId, table.dishId),
    index("cart_user_idx").on(table.userId),
  ]
);

export const allergenRiskAcknowledgements = pgTable(
  "allergen_risk_acknowledgements",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    allergensDigest: text("allergens_digest").notNull(),
    warningSnapshot: text("warning_snapshot").notNull(),
    acknowledgedAt: timestamp("acknowledged_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [
    index("allergen_ack_user_dish_idx").on(table.userId, table.dishId),
  ]
);

export const orderPreviews = pgTable(
  "order_previews",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").notNull().default(""),
    restaurantName: text("restaurant_name").notNull().default(""),
    itemsSnapshot: jsonb("items_snapshot")
      .$type<QuoteItemSnapshot[]>()
      .notNull()
      .default([]),
    deliveryAddress: text("delivery_address").notNull().default(""),
    cartHash: text("cart_hash").notNull(),
    subtotalAmount: integer("subtotal_amount").notNull().default(0),
    deliveryFee: integer("delivery_fee").notNull().default(0),
    platformFee: integer("platform_fee").notNull().default(0),
    gstAmount: integer("gst_amount").notNull().default(0),
    discountAmount: integer("discount_amount").notNull().default(0),
    totalAmount: integer("total_amount").notNull(),
    etaMinutes: integer("eta_minutes").notNull().default(0),
    requiresHighValueConfirm: boolean("requires_high_value_confirm").notNull(),
    userConfirmedAt: timestamp("user_confirmed_at"),
    highValueApprovedAt: timestamp("high_value_approved_at"),
    highValueApprovedAmount: integer("high_value_approved_amount"),
    safetyValidatedAt: timestamp("safety_validated_at").defaultNow().notNull(),
    used: boolean("used").notNull().default(false),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("previews_user_idx").on(table.userId)]
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    restaurantName: text("restaurant_name").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    subtotalAmount: integer("subtotal_amount").notNull().default(0),
    deliveryFee: integer("delivery_fee").notNull().default(0),
    platformFee: integer("platform_fee").notNull().default(0),
    gstAmount: integer("gst_amount").notNull().default(0),
    discountAmount: integer("discount_amount").notNull().default(0),
    totalAmount: integer("total_amount").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    status: text("status").$type<OrderStatus>().notNull().default("PLACED"),
    confirmationId: text("confirmation_id").notNull(),
    placedAt: timestamp("placed_at").defaultNow().notNull(),
    cancelledAt: timestamp("cancelled_at"),
  },
  (table) => [index("orders_user_idx").on(table.userId)]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id").notNull(),
    dishName: text("dish_name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (table) => [index("order_items_order_idx").on(table.orderId)]
);

export const groupOrders = pgTable("group_orders", {
  id: text("id").primaryKey(),
  hostUserId: text("host_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  hostName: text("host_name").notNull(),
  city: text("city").notNull(),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  inviteToken: text("invite_token").notNull().default(""),
  status: text("status").$type<"OPEN" | "IMPORTED" | "EXPIRED">().notNull().default("OPEN"),
  expiresAt: timestamp("expires_at"),
  deadlineAt: timestamp("deadline_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const groupOrderItems = pgTable(
  "group_order_items",
  {
    id: text("id").primaryKey(),
    groupOrderId: text("group_order_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    participantId: text("participant_id"),
    contributorName: text("contributor_name").notNull(),
    participantDiet: text("participant_diet").$type<DietType>().notNull().default("veg"),
    participantAllergens: jsonb("participant_allergens")
      .$type<string[]>()
      .notNull()
      .default([]),
    participantBudget: integer("participant_budget"),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("group_items_group_idx").on(table.groupOrderId)]
);

export const conversations = pgTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New Chat"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("conversations_user_idx").on(table.userId)]
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: text("content").notNull(),
    toolInvocations: jsonb("tool_invocations").$type<unknown[]>().notNull().default([]),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("chat_messages_conv_idx").on(table.conversationId)]
);

export interface SplitShareItem {
  id: string;
  name: string;
  amount: number;
  paid: boolean;
  paidAt: string | null;
  isHost?: boolean;
}

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(1),
  windowExpiresAt: timestamp("window_expires_at").notNull(),
});

export interface PendingSignupPayload {
  passwordHash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  phone?: string | null;
}

export const authOtpChallenges = pgTable(
  "auth_otp_challenges",
  {
    id: text("id").primaryKey(),
    purpose: text("purpose").$type<"login" | "signup">().notNull(),
    email: text("email").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    pendingSignup: jsonb("pending_signup").$type<PendingSignupPayload | null>(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("auth_otp_email_idx").on(table.email)]
);

export const splitLinks = pgTable(
  "split_links",
  {
    id: text("id").primaryKey(),
    creatorUserId: text("creator_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    creatorName: text("creator_name").notNull(),
    orderId: text("order_id").notNull(),
    restaurantName: text("restaurant_name").notNull(),
    itemsSummary: jsonb("items_summary")
      .$type<{ name: string; quantity: number; unit_price: number }[]>()
      .notNull()
      .default([]),
    totalAmount: integer("total_amount").notNull(),
    shares: jsonb("shares").$type<SplitShareItem[]>().notNull().default([]),
    shareToken: text("share_token").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("split_links_order_unique_idx").on(table.orderId)]
);

export const deliveryMessages = pgTable(
  "delivery_messages",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    senderRole: text("sender_role").$type<"customer" | "partner">().notNull(),
    senderName: text("sender_name").notNull(),
    message: text("message").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("delivery_messages_order_idx").on(table.orderId)]
);

export const orderRatings = pgTable(
  "order_ratings",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    foodRating: integer("food_rating").notNull(),
    deliveryRating: integer("delivery_rating").notNull(),
    reviewText: text("review_text").notNull().default(""),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("order_ratings_order_unique_idx").on(table.orderId)]
);

export const userAddresses = pgTable(
  "user_addresses",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("Home"),
    city: text("city").notNull(),
    address: text("address").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("user_addresses_user_idx").on(table.userId)]
);
