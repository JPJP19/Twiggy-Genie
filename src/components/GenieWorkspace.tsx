"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useChat, type Message } from "ai/react";
import ReactMarkdown from "react-markdown";
import {
  Send,
  User,
  LogOut,
  MapPin,
  ShieldCheck,
  Sparkles,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Globe,
  ShoppingBag,
  MessageSquarePlus,
  History,
  Trash2,
  Camera,
  SlidersHorizontal,
  X,
  CloudSun,
} from "lucide-react";
import type { SafeUser } from "@/lib/auth";
import {
  getRegionalLanguageForCity,
  getSpeechLocaleForPreference,
  type LanguagePreference,
} from "@/lib/languages";
import {
  getTimeOfDaySuggestion,
  type WeatherContext,
} from "@/lib/suggestions";
import { AddressSwitcherModal } from "./AddressSwitcherModal";
import { AuthPanel } from "./AuthPanel";
import { CartSidebar, type CartData, type OrderSummary } from "./CartSidebar";
import { InteractiveToolCards } from "./InteractiveToolCards";
import { ProfileModal } from "./ProfileModal";
import { ToolCallTrace } from "./ToolCallTrace";
import { TwiggyLogo } from "./TwiggyLogo";

interface ConversationItem {
  id: string;
  title: string;
  updatedAt: string;
}

const DIET_LABELS: Record<string, string> = {
  veg: "Vegetarian",
  nonveg: "Non-Veg",
  eggetarian: "Eggetarian",
  jain: "Jain",
};

const EMPTY_CART: CartData = {
  restaurant: null,
  items: [],
  item_count: 0,
  subtotal_amount: 0,
  delivery_fee: 0,
  platform_fee: 0,
  gst_amount: 0,
  discount_amount: 0,
  total_amount: 0,
  eta_minutes: 0,
  user_budget: 500,
  over_budget: false,
  requires_high_value_confirm: false,
};

const QUICK_PROMPTS = [
  "Show me top rated restaurants near me",
  "Track my latest order",
];

const HERO_STRIP = [
  { src: "/images/food/biryani.jpg", label: "Biryani" },
  { src: "/images/food/dosa.jpg", label: "South Indian" },
  { src: "/images/food/paneer.jpg", label: "North Indian" },
  { src: "/images/food/gulab_jamun.jpg", label: "Desserts" },
];

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function GenieWorkspace({ initialUser }: { initialUser: SafeUser | null }) {
  const router = useRouter();
  const [user, setUser] = useState<SafeUser | null>(initialUser);

  useEffect(() => {
    setUser(initialUser);
  }, [initialUser]);

  if (!user) {
    return (
      <AuthPanel
        onAuthenticated={(nextUser) => {
          setUser(nextUser);
          router.refresh();
        }}
      />
    );
  }

  return (
    <AuthenticatedWorkspace
      key={user.id}
      user={user}
      onUserUpdated={setUser}
      onLoggedOut={() => {
        setUser(null);
        router.refresh();
      }}
    />
  );
}

function AuthenticatedWorkspace({
  user,
  onUserUpdated,
  onLoggedOut,
}: {
  user: SafeUser;
  onUserUpdated: (next: SafeUser) => void;
  onLoggedOut: () => void;
}) {
  const [cart, setCart] = useState<CartData>(EMPTY_CART);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [favoriteRestaurants, setFavoriteRestaurants] = useState<string[]>([]);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [addressSwitcherOpen, setAddressSwitcherOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [language, setLanguage] = useState<LanguagePreference>("english");
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [weather, setWeather] = useState<WeatherContext | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const hasSentMessageRef = useRef(false);
  const mealSuggestion = getTimeOfDaySuggestion();
  const regionalInfo = getRegionalLanguageForCity(user.city);

  const refreshSideState = useCallback(async () => {
    try {
      const [cartRes, ordersRes] = await Promise.all([
        fetch("/api/cart", { cache: "no-store" }),
        fetch("/api/orders", { cache: "no-store" }),
      ]);
      if (cartRes.ok) setCart(await cartRes.json());
      if (ordersRes.ok) {
        const data = await ordersRes.json();
        setOrders(data.orders ?? []);
        setFavoriteRestaurants(data.memory?.favorite_restaurants ?? []);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  const refreshConversationsList = useCallback(async () => {
    try {
      const res = await fetch("/api/conversations", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        conversations: ConversationItem[];
        active_conversation_id: string | null;
        messages: Message[];
      };
      setConversations(data.conversations ?? []);
      return data;
    } catch {
      return undefined;
    }
  }, []);

  const {
    messages,
    input,
    setInput,
    handleInputChange,
    handleSubmit,
    append,
    isLoading,
    setMessages,
    error,
  } = useChat({
    api: "/api/chat",
    id: `twiggy-genie-${user.id}`,
    body: { language, conversationId: activeConvId },
    onFinish: (message) => {
      refreshSideState();
      refreshConversationsList().then((data) => {
        if (!activeConvId && data?.active_conversation_id) {
          setActiveConvId(data.active_conversation_id);
        }
      });
      if (
        voiceReplyEnabled &&
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        message.content
      ) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(
          message.content.replace(/[*_`#]/g, "")
        );
        utter.lang = getSpeechLocaleForPreference(language, user.city);
        window.speechSynthesis.speak(utter);
      }
    },
  });

  useEffect(() => {
    let active = true;
    refreshSideState();
    refreshConversationsList().then((data) => {
      if (!active || hasSentMessageRef.current) return;
      setActiveConvId(data?.active_conversation_id ?? null);
      setMessages(data?.messages ?? []);
    });
    return () => {
      active = false;
    };
  }, [user.id, refreshSideState, refreshConversationsList, setMessages]);

  useEffect(() => {
    let active = true;
    fetch("/api/suggestions", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data?.weather) setWeather(data.weather);
      })
      .catch(() => {
        // weather suggestion is optional
      });
    return () => {
      active = false;
    };
  }, [user.city]);

  async function startNewConversation() {
    if (!user) return;
    const res = await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "New Chat" }),
    });
    if (res.ok) {
      const data = (await res.json()) as { conversation: ConversationItem };
      setActiveConvId(data.conversation.id);
      setMessages([]);
      setHistoryOpen(false);
      refreshConversationsList();
    }
  }

  async function switchConversation(convId: string) {
    const res = await fetch(`/api/conversations/${encodeURIComponent(convId)}`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      conversation: ConversationItem;
      messages: Message[];
    };
    setActiveConvId(data.conversation.id);
    setMessages(data.messages ?? []);
    setHistoryOpen(false);
  }

  async function deleteConversation(convId: string) {
    const res = await fetch(
      `/api/conversations/${encodeURIComponent(convId)}`,
      { method: "DELETE" }
    );
    if (!res.ok) return;
    const updated = await refreshConversationsList();
    if (convId === activeConvId) {
      if (updated?.active_conversation_id) {
        setActiveConvId(updated.active_conversation_id);
        setMessages(updated.messages ?? []);
      } else {
        setActiveConvId(null);
        setMessages([]);
      }
    }
  }

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const imageBase64 = btoa(binary);
      const mimeType =
        file.type === "image/png" || file.type === "image/webp"
          ? file.type
          : "image/jpeg";

      const res = await fetch("/api/chat/photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64,
          mimeType,
          fileName: file.name,
          conversationId: activeConvId,
        }),
      });
      const data = await res.json();
      if (!res.ok) return;

      if (data.conversationId && !activeConvId) {
        setActiveConvId(data.conversationId);
      }

      const userMsg: Message = {
        id: data.userMessageId || `photo_u_${Date.now()}`,
        role: "user",
        content: `[Uploaded photo: ${file.name}]`,
      };
      const assistantMsg: Message = {
        id: data.assistantMessageId || `photo_a_${Date.now()}`,
        role: "assistant",
        content: `${data.detected?.summary || "Found matching dishes from your photo:"} Select any safe dish below to add to your cart.`,
        toolInvocations: [
          {
            state: "result",
            toolCallId: `photo_call_${Date.now()}`,
            toolName: "search_restaurants",
            args: { query: data.detected?.dish_keywords?.[0] },
            result: data.search_result,
          },
        ],
      };
      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      refreshConversationsList();
    } finally {
      setPhotoBusy(false);
    }
  }

  function toggleVoiceInput() {
    if (typeof window === "undefined") return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      return;
    }

    const rec = new SpeechRec();
    rec.lang = getSpeechLocaleForPreference(language, user?.city);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading, photoBusy]);

  async function handleLogout() {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setMessages([]);
    setActiveConvId(null);
    setConversations([]);
    setCart(EMPTY_CART);
    setOrders([]);
    setFavoriteRestaurants([]);
    await fetch("/api/auth/logout", { method: "POST", cache: "no-store" });
    onLoggedOut();
  }

  return (
    <div className="flex h-screen flex-col bg-[#FAF6F0] text-[#1C1917]">
      {/* Top Navigation Header */}
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-3 border-b border-[#EADFD0] bg-[#FFFDF9]/95 px-4 py-2.5 backdrop-blur-sm shadow-2xs">
        <div className="flex items-center gap-3 min-w-0">
          <TwiggyLogo size="md" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-base font-bold tracking-tight text-[#1C1917]">
                Twiggy Genie
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#C8DDD4] bg-[#EAF3EF] px-2.5 py-0.5 text-[10.5px] font-bold text-[#1B4D3E]">
                <ShieldCheck className="h-3 w-3" />
                {user.diet.toUpperCase()}
                {user.allergens.length > 0
                  ? ` • No ${user.allergens.join(", ")}`
                  : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAddressSwitcherOpen(true)}
              className="mt-0.5 flex items-center gap-1 text-[11px] text-[#57534E] hover:text-[#E85A1B] transition-colors truncate"
              title="Switch or add delivery address"
            >
              <MapPin className="h-3 w-3 shrink-0 text-[#E85A1B]" />
              <span className="font-semibold text-[#1C1917]">{user.city}</span>
              <span className="truncate">— {user.address}</span>
              <span className="text-[10px] font-bold text-[#C9460E]">▾</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={startNewConversation}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#F3C8B2] bg-[#FFF2EB] px-3 py-1.5 text-xs font-bold text-[#C9460E] hover:bg-[#FFE6D8] transition-colors"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>New Chat</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EADFD0] bg-white px-3 py-1.5 text-xs font-semibold text-[#44403C] hover:bg-[#FAF6F0] transition-colors"
            >
              <History className="h-3.5 w-3.5 text-[#57534E]" />
              <span>Chats ({conversations.length})</span>
            </button>

            {historyOpen && (
              <div className="animate-card-in absolute right-0 z-50 mt-2 w-80 rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-2.5 shadow-xl">
                <div className="flex items-center justify-between px-2 py-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#8A8178]">
                  <span>Saved Conversations</span>
                  <button
                    type="button"
                    onClick={startNewConversation}
                    className="text-[#E85A1B] hover:underline normal-case font-bold"
                  >
                    + Start Fresh
                  </button>
                </div>
                {conversations.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-[#8A8178]">
                    No saved conversations yet.
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {conversations.map((c) => (
                      <div
                        key={c.id}
                        className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                          c.id === activeConvId
                            ? "bg-[#FFF2EB] text-[#C9460E] font-bold border border-[#F3C8B2]"
                            : "hover:bg-[#FAF6F0] text-[#44403C]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => switchConversation(c.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate">{c.title}</div>
                          {c.updatedAt && (
                            <div className="text-[10px] font-normal text-[#8A8178]">
                              {new Date(c.updatedAt).toLocaleDateString([], {
                                month: "short",
                                day: "numeric",
                              })}
                            </div>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteConversation(c.id)}
                          title="Delete conversation"
                          className="shrink-0 rounded-lg p-1 text-[#8A8178] hover:bg-rose-50 hover:text-rose-600 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-xl border border-[#EADFD0] bg-white px-2.5 py-1.5 text-xs text-[#44403C]">
            <Globe className="h-3.5 w-3.5 text-[#1B4D3E]" />
            <select
              aria-label="Response language"
              value={language}
              onChange={(e) =>
                setLanguage(e.target.value as LanguagePreference)
              }
              className="bg-transparent text-xs font-semibold text-[#1C1917] focus:outline-none cursor-pointer"
            >
              <option value="english">English</option>
              <option value="regional">
                {regionalInfo.languageName} ({regionalInfo.nativeLabel})
              </option>
              <option value="hinglish">Hinglish</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => setMobileCartOpen((v) => !v)}
            className="inline-flex lg:hidden items-center gap-1.5 rounded-xl border border-[#F3C8B2] bg-[#FFF2EB] px-2.5 py-1.5 text-xs font-bold text-[#C9460E]"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>
              {cart.item_count}
              {cart.total_amount > 0 ? ` • ₹${cart.total_amount}` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#EADFD0] bg-white px-3 py-1.5 text-xs font-semibold text-[#1C1917] hover:bg-[#FAF6F0] transition-colors"
          >
            <User className="h-3.5 w-3.5 text-[#1B4D3E]" />
            <span className="max-w-[7rem] truncate">{user.name}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="rounded-xl border border-[#EADFD0] bg-white p-1.5 text-[#57534E] hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-colors"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Dietary & Budget Preferences Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EADFD0] bg-[#F5EDE1]/70 px-4 py-1.5 text-[11px] text-[#57534E]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-[#1B4D3E]">Your Preferences:</span>
          <span className="rounded-full bg-[#FFFDF9] px-2.5 py-0.5 border border-[#EADFD0]">
            Diet:{" "}
            <strong className="text-[#1C1917]">
              {DIET_LABELS[user.diet] ?? user.diet}
            </strong>
          </span>
          <span className="rounded-full bg-[#FFFDF9] px-2.5 py-0.5 border border-[#EADFD0]">
            {user.allergens.length > 0 ? (
              <>
                Avoiding:{" "}
                <strong className="text-[#1C1917]">
                  {user.allergens.join(", ")}
                </strong>
              </>
            ) : (
              <>
                Allergies: <strong className="text-[#1C1917]">None listed</strong>
              </>
            )}
          </span>
          <span className="rounded-full bg-[#FFFDF9] px-2.5 py-0.5 border border-[#EADFD0]">
            Budget: Up to{" "}
            <strong className="text-[#1C1917]">₹{user.budget}</strong>
          </span>
          <span className="rounded-full bg-[#FFFDF9] px-2.5 py-0.5 border border-[#EADFD0]">
            Delivering in{" "}
            <strong className="text-[#1C1917]">{user.city}</strong>
          </span>
        </div>
        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C9460E] hover:underline"
        >
          <SlidersHorizontal className="h-3 w-3" />
          Edit Preferences
        </button>
      </div>

      {/* Main Split Workspace */}
      <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12">
        <main className="flex min-h-0 flex-col lg:col-span-8 bg-[#FAF6F0]">
          <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 space-y-5">
            {messages.length === 0 && (
              <div className="mx-auto max-w-2xl pt-4 pb-6 animate-card-in">
                <div className="overflow-hidden rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-sm">
                  <div className="grid grid-cols-4 gap-2 mb-5">
                    {HERO_STRIP.map((item) => (
                      <div
                        key={item.label}
                        className="relative h-20 sm:h-24 overflow-hidden rounded-2xl border border-[#EADFD0] bg-[#F5EDE1]"
                      >
                        <img
                          src={item.src}
                          alt={item.label}
                          className="h-full w-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent" />
                        <span className="absolute bottom-1.5 left-2 text-[10px] font-bold text-white drop-shadow-xs">
                          {item.label}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="text-center">
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F3C8B2] bg-[#FFF2EB] px-3 py-1 text-[11px] font-bold text-[#C9460E]">
                        <Sparkles className="h-3.5 w-3.5" />
                        {mealSuggestion.period} • {mealSuggestion.greeting}
                      </span>
                      {weather && (
                        <span
                          title={weather.headline}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-1 text-[11px] font-bold text-[#1B4D3E]"
                        >
                          <CloudSun className="h-3.5 w-3.5" />
                          {weather.city}: {weather.label}
                        </span>
                      )}
                    </div>

                    <h1 className="font-display mt-3 text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917]">
                      What&apos;s on your table tonight,{" "}
                      {user.name.split(" ")[0]}?
                    </h1>

                    <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-[#57534E]">
                      Curated dishes matched to your{" "}
                      {user.diet === "jain"
                        ? "Jain"
                        : (DIET_LABELS[user.diet] ?? user.diet).toLowerCase()}{" "}
                      preferences
                      {user.allergens.length > 0
                        ? ` with ${user.allergens.join(", ")} excluded`
                        : ""}
                      . Review every item and full price breakdown before you
                      confirm.
                    </p>

                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                      {[
                        ...new Set([
                          ...(favoriteRestaurants[0]
                            ? [`Order my usual from ${favoriteRestaurants[0]}`]
                            : []),
                          ...(weather?.prompts.slice(0, 1) ?? []),
                          ...mealSuggestion.prompts,
                          ...(cart.items.length > 0 ? ["Make it two"] : []),
                          ...QUICK_PROMPTS,
                        ]),
                      ].map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => {
                            hasSentMessageRef.current = true;
                            append({ role: "user", content: prompt });
                          }}
                          className="rounded-full border border-[#EADFD0] bg-[#FAF6F0] px-3.5 py-1.5 text-xs font-medium text-[#44403C] hover:border-[#E85A1B] hover:bg-[#FFF2EB] hover:text-[#C9460E] transition-all shadow-2xs"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {messages.map((m) => {
              const isUser = m.role === "user";
              const invocations = m.toolInvocations ?? [];

              return (
                <div
                  key={m.id}
                  className={`animate-card-in flex ${
                    isUser ? "justify-end" : "justify-start"
                  }`}
                >
                  <div
                    className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-sm ${
                      isUser
                        ? "rounded-tr-sm bg-gradient-to-br from-[#E85A1B] to-[#D1490F] text-white shadow-sm"
                        : "rounded-tl-sm border border-[#EADFD0] bg-[#FFFDF9] text-[#1C1917] shadow-xs"
                    }`}
                  >
                    {!isUser && (
                      <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#1B4D3E]">
                        <Sparkles className="h-3 w-3 text-[#E85A1B]" />
                        <span>Twiggy Genie</span>
                      </div>
                    )}

                    {!isUser && invocations.length > 0 && (
                      <ToolCallTrace invocations={invocations} />
                    )}

                    {m.content &&
                      (isUser ? (
                        <div className="whitespace-pre-wrap leading-relaxed font-medium">
                          {m.content}
                        </div>
                      ) : (
                        <div className="space-y-2 leading-relaxed text-[#292524]">
                          <ReactMarkdown
                            components={{
                              p: ({ children }) => (
                                <p className="leading-relaxed">{children}</p>
                              ),
                              strong: ({ children }) => (
                                <strong className="font-bold text-[#1C1917]">
                                  {children}
                                </strong>
                              ),
                              em: ({ children }) => (
                                <em className="italic text-[#44403C]">
                                  {children}
                                </em>
                              ),
                              ul: ({ children }) => (
                                <ul className="list-disc pl-5 space-y-1">
                                  {children}
                                </ul>
                              ),
                              ol: ({ children }) => (
                                <ol className="list-decimal pl-5 space-y-1">
                                  {children}
                                </ol>
                              ),
                              li: ({ children }) => <li>{children}</li>,
                              code: ({ children }) => (
                                <code className="rounded bg-[#FAF6F0] px-1.5 py-0.5 font-mono text-xs text-[#1C1917] border border-[#EADFD0]">
                                  {children}
                                </code>
                              ),
                            }}
                          >
                            {m.content}
                          </ReactMarkdown>
                        </div>
                      ))}

                    {!isUser && invocations.length > 0 && (
                      <InteractiveToolCards
                        invocations={invocations}
                        userDiet={user.diet}
                        cart={cart}
                        onCartUpdated={setCart}
                        onOrderPlaced={refreshSideState}
                        onAskGenie={(prompt) => {
                          hasSentMessageRef.current = true;
                          append({ role: "user", content: prompt });
                        }}
                      />
                    )}
                  </div>
                </div>
              );
            })}

            {(isLoading || photoBusy) && (
              <div className="flex justify-start animate-card-in">
                <div className="inline-flex items-center gap-2.5 rounded-2xl rounded-tl-sm border border-[#EADFD0] bg-[#FFFDF9] px-4 py-2.5 text-xs font-medium text-[#57534E] shadow-xs">
                  <span className="flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#E85A1B] animate-bounce [animation-delay:-0.3s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#E85A1B] animate-bounce [animation-delay:-0.15s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#E85A1B] animate-bounce" />
                  </span>
                  <span>
                    {photoBusy
                      ? "Scanning your photo and filtering safe dishes..."
                      : "Genie is checking kitchens, ETA & dietary safety..."}
                  </span>
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
                {error.message || "Something went wrong talking to Genie."}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Floating Input Dock */}
          <form
            onSubmit={(e) => {
              hasSentMessageRef.current = true;
              handleSubmit(e);
            }}
            className="border-t border-[#EADFD0] bg-[#FFFDF9] px-3 pt-2 pb-3 sm:px-5 sm:pt-2.5 sm:pb-3.5"
          >
            <p className="mx-auto mb-1.5 max-w-4xl text-center text-[11px] text-[#8A8178]">
              Genie is an automated chatbot and can make mistakes. Dish images are representative, allergen data is unverified, and order tracking/split payments are simulated demos—please review before confirming.
            </p>
            <div className="mx-auto flex max-w-4xl items-center gap-2 rounded-2xl border border-[#DFD2C0] bg-[#FAF6F0] p-1.5 shadow-xs focus-within:border-[#E85A1B] focus-within:ring-2 focus-within:ring-[#E85A1B]/15 transition-all">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={photoBusy || isLoading}
                onClick={() => photoInputRef.current?.click()}
                title="Photo discovery: upload a dish or menu photo"
                className="rounded-xl bg-white p-2.5 text-[#57534E] border border-[#EADFD0] hover:border-[#E85A1B] hover:text-[#E85A1B] disabled:opacity-50 transition-colors"
              >
                <Camera className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? "Stop listening" : "Voice input"}
                className={`rounded-xl border p-2.5 transition-all ${
                  listening
                    ? "border-rose-500 bg-rose-50 text-rose-600 ring-2 ring-rose-300"
                    : "border-[#EADFD0] bg-white text-[#57534E] hover:border-[#1B4D3E] hover:text-[#1B4D3E]"
                }`}
              >
                {listening ? (
                  <MicOff className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !voiceReplyEnabled;
                  setVoiceReplyEnabled(next);
                  if (
                    !next &&
                    typeof window !== "undefined" &&
                    "speechSynthesis" in window
                  ) {
                    window.speechSynthesis.cancel();
                  }
                }}
                title={
                  voiceReplyEnabled
                    ? "Mute spoken replies"
                    : "Speak Genie replies"
                }
                className={`rounded-xl border p-2.5 transition-colors ${
                  voiceReplyEnabled
                    ? "border-[#1B4D3E] bg-[#EAF3EF] text-[#1B4D3E]"
                    : "border-[#EADFD0] bg-white text-[#57534E] hover:border-[#1B4D3E] hover:text-[#1B4D3E]"
                }`}
              >
                {voiceReplyEnabled ? (
                  <Volume2 className="h-4 w-4" />
                ) : (
                  <VolumeX className="h-4 w-4" />
                )}
              </button>
              <input
                value={input}
                onChange={handleInputChange}
                placeholder={
                  language === "regional"
                    ? `Ask Genie in ${regionalInfo.languageName} or English...`
                    : language === "hinglish"
                      ? "Ask Genie in Hinglish or English..."
                      : "Search dishes, spice level, delivery under 30m, or track orders..."
                }
                disabled={isLoading}
                className="flex-1 bg-transparent px-2.5 py-2 text-sm text-[#1C1917] placeholder:text-[#8A8178] focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isLoading || !input.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50 transition-all"
              >
                <Send className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {isLoading ? "Sending..." : "Send"}
                </span>
              </button>
            </div>
          </form>
        </main>

        <div
          className={`${
            mobileCartOpen
              ? "fixed inset-0 z-40 flex flex-col bg-[#FFFDF9] lg:static"
              : "hidden"
          } lg:block lg:col-span-4 min-h-0`}
        >
          {mobileCartOpen && (
            <div className="flex items-center justify-between border-b border-[#EADFD0] bg-[#FFFDF9] px-4 py-3 lg:hidden">
              <span className="font-display text-sm font-bold text-[#1C1917]">
                Your Order &amp; History
              </span>
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#EADFD0] px-2.5 py-1 text-xs font-semibold text-[#C9460E]"
              >
                <X className="h-3.5 w-3.5" />
                Close
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1 h-full">
            <CartSidebar
              cart={cart}
              orders={orders}
              userPhone={user.phone}
              phoneVerified={user.phoneVerified}
              onOpenProfile={() => setProfileOpen(true)}
              onCartUpdated={setCart}
              onOrderPlaced={refreshSideState}
              onRefresh={refreshSideState}
            />
          </div>
        </div>
      </div>

      {addressSwitcherOpen && (
        <AddressSwitcherModal
          user={user}
          onClose={() => setAddressSwitcherOpen(false)}
          onAddressChanged={(nextUser) => {
            onUserUpdated(nextUser);
            refreshSideState();
          }}
        />
      )}

      {profileOpen && (
        <ProfileModal
          user={user}
          onClose={() => setProfileOpen(false)}
          onSaved={(nextUser) => {
            onUserUpdated(nextUser);
            refreshSideState();
          }}
        />
      )}
    </div>
  );
}
