"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useChat, type Message } from "ai/react";
import ReactMarkdown from "react-markdown";
import {
  Send,
  UtensilsCrossed,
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
} from "lucide-react";
import type { SafeUser } from "@/lib/auth";
import {
  getRegionalLanguageForCity,
  getSpeechLocaleForPreference,
  type LanguagePreference,
} from "@/lib/languages";
import { getTimeOfDaySuggestion } from "@/lib/suggestions";
import { AuthPanel } from "./AuthPanel";
import { CartSidebar, type CartData, type OrderSummary } from "./CartSidebar";
import { InteractiveToolCards } from "./InteractiveToolCards";
import { ProfileModal } from "./ProfileModal";
import { ToolCallTrace } from "./ToolCallTrace";

interface ConversationItem {
  id: string;
  title: string;
  updatedAt: string;
}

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
  "Order something spicy under ₹300 that arrives in 30 minutes",
  "Show me top rated restaurants near me",
  "Make it two",
  "Track my latest order",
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
  const [user, setUser] = useState<SafeUser | null>(initialUser);
  const [cart, setCart] = useState<CartData>(EMPTY_CART);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [favoriteRestaurants, setFavoriteRestaurants] = useState<string[]>([]);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [language, setLanguage] = useState<LanguagePreference>("english");
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const mealSuggestion = getTimeOfDaySuggestion();
  const regionalInfo = getRegionalLanguageForCity(user?.city);

  const refreshSideState = useCallback(async () => {
    if (!user) return;
    try {
      const [cartRes, ordersRes] = await Promise.all([
        fetch("/api/cart"),
        fetch("/api/orders"),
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
  }, [user]);

  const refreshConversationsList = useCallback(async () => {
    if (!user) return;
    try {
      const res = await fetch("/api/conversations");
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
  }, [user]);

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
    id: "twiggy-genie-chat",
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
        utter.lang = getSpeechLocaleForPreference(language, user?.city);
        window.speechSynthesis.speak(utter);
      }
    },
  });

  useEffect(() => {
    if (!user) return;
    refreshSideState();
    refreshConversationsList().then((data) => {
      if (data?.active_conversation_id) {
        setActiveConvId(data.active_conversation_id);
        setMessages(data.messages ?? []);
      }
    });
  }, [user, refreshSideState, refreshConversationsList, setMessages]);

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
  }, [messages]);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setCart(EMPTY_CART);
    setOrders([]);
    setConversations([]);
    setActiveConvId(null);
    setMessages([]);
  }

  if (!user) {
    return (
      <AuthPanel
        onAuthenticated={(nextUser) => {
          setUser(nextUser);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen flex-col bg-slate-50">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-white">
            <UtensilsCrossed className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-slate-900">
                Twiggy Genie
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200">
                <ShieldCheck className="h-3 w-3" />
                {user.diet.toUpperCase()}
                {user.allergens.length > 0
                  ? ` • No ${user.allergens.join(", ")}`
                  : ""}
              </span>
            </div>
            <div className="flex items-center gap-1 text-[11px] text-slate-500">
              <MapPin className="h-3 w-3" />
              <span>
                {user.city} — {user.address}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={startNewConversation}
            className="inline-flex items-center gap-1.5 rounded-lg bg-orange-50 border border-orange-200 px-2.5 py-1.5 text-xs font-semibold text-orange-700 hover:bg-orange-100"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>New Chat</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5" />
              <span>Chats ({conversations.length})</span>
            </button>

            {historyOpen && (
              <div className="absolute right-0 z-50 mt-1.5 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  <span>Saved Conversations</span>
                  <button
                    type="button"
                    onClick={startNewConversation}
                    className="text-orange-600 hover:underline normal-case"
                  >
                    + New
                  </button>
                </div>
                {conversations.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-slate-400">
                    No saved chats yet.
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {conversations.map((c) => (
                      <div
                        key={c.id}
                        className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                          c.id === activeConvId
                            ? "bg-orange-50 text-orange-900 font-semibold"
                            : "hover:bg-slate-50 text-slate-700"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => switchConversation(c.id)}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          {c.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteConversation(c.id)}
                          title="Delete conversation"
                          className="shrink-0 rounded p-1 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700">
            <Globe className="h-3.5 w-3.5 text-slate-500" />
            <select
              aria-label="Response language"
              value={language}
              onChange={(e) =>
                setLanguage(e.target.value as LanguagePreference)
              }
              className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
            >
              <option value="english">English (Default)</option>
              <option value="regional">
                {regionalInfo.languageName} ({regionalInfo.nativeLabel})
              </option>
              <option value="hinglish">Hinglish</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => setMobileCartOpen((v) => !v)}
            className="inline-flex lg:hidden items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
          >
            <ShoppingBag className="h-3.5 w-3.5 text-orange-600" />
            <span>{cart.item_count}</span>
          </button>

          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <User className="h-3.5 w-3.5" />
            <span>{user.name}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-[11px] text-slate-600">
        <span className="font-semibold text-slate-700">Active Preferences:</span>
        <span className="rounded bg-white px-2 py-0.5 border border-slate-200">
          Diet: <strong>{user.diet}</strong>
        </span>
        <span className="rounded bg-white px-2 py-0.5 border border-slate-200">
          Allergens:{" "}
          <strong>
            {user.allergens.length > 0 ? user.allergens.join(", ") : "none"}
          </strong>
        </span>
        <span className="rounded bg-white px-2 py-0.5 border border-slate-200">
          Budget: <strong>₹{user.budget}</strong>
        </span>
        <span className="rounded bg-white px-2 py-0.5 border border-slate-200">
          City: <strong>{user.city}</strong>
        </span>
      </div>

      <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12">
        <main className="flex min-h-0 flex-col lg:col-span-8">
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 && (
              <div className="mx-auto max-w-xl pt-8 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h1 className="mt-3 text-lg font-bold text-slate-900">
                  What are you craving, {user.name.split(" ")[0]}?
                </h1>
                <p className="mt-1 text-xs font-medium text-orange-700">
                  {mealSuggestion.period}: {mealSuggestion.greeting}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {user.diet === "nonveg"
                    ? "Your profile shows veg, egg, and non-veg dishes"
                    : `Strictly filtered for your ${user.diet} profile (no non-veg dishes)`}
                  {user.allergens.length > 0
                    ? ` and blocks ${user.allergens.join(", ")}`
                    : ""}
                  . Orders are always previewed before placing.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {[
                    ...(favoriteRestaurants[0]
                      ? [`Order my usual from ${favoriteRestaurants[0]}`]
                      : []),
                    ...mealSuggestion.prompts,
                    ...QUICK_PROMPTS,
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() =>
                        append({ role: "user", content: prompt })
                      }
                      className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:border-orange-300 hover:bg-orange-50/50 transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => {
              const isUser = m.role === "user";
              const invocations = m.toolInvocations ?? [];

              return (
                <div
                  key={m.id}
                  className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-2.5 text-sm ${
                      isUser
                        ? "bg-orange-600 text-white"
                        : "border border-slate-200 bg-white text-slate-800 shadow-2xs"
                    }`}
                  >
                    {!isUser && invocations.length > 0 && (
                      <ToolCallTrace invocations={invocations} />
                    )}

                    {m.content &&
                      (isUser ? (
                        <div className="whitespace-pre-wrap leading-relaxed">
                          {m.content}
                        </div>
                      ) : (
                        <div className="space-y-2 leading-relaxed">
                          <ReactMarkdown
                            components={{
                              p: ({ children }) => (
                                <p className="leading-relaxed">{children}</p>
                              ),
                              strong: ({ children }) => (
                                <strong className="font-semibold text-slate-900">
                                  {children}
                                </strong>
                              ),
                              em: ({ children }) => (
                                <em className="italic text-slate-800">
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
                                <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-xs text-slate-800">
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
                        onAskGenie={(prompt) =>
                          append({ role: "user", content: prompt })
                        }
                      />
                    )}
                  </div>
                </div>
              );
            })}

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
                {error.message || "Something went wrong talking to Genie."}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          <form
            onSubmit={handleSubmit}
            className="border-t border-slate-200 bg-white p-3"
          >
            <div className="flex items-center gap-2">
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
                title="Photo-to-Cart: upload dish or menu photo"
                className="rounded-xl border border-slate-300 bg-white p-2.5 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? "Stop listening" : "Voice input"}
                className={`rounded-xl border p-2.5 transition-colors ${
                  listening
                    ? "border-rose-500 bg-rose-50 text-rose-600"
                    : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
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
                    ? "border-orange-500 bg-orange-50 text-orange-600"
                    : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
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
                      : "Ask Genie to find dishes, edit your cart, or track an order..."
                }
                disabled={isLoading}
                className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:outline-none disabled:bg-slate-50"
              />
              <button
                type="submit"
                disabled={isLoading || !input.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50 transition-colors"
              >
                <Send className="h-4 w-4" />
                <span>{isLoading ? "Thinking..." : "Send"}</span>
              </button>
            </div>
          </form>
        </main>

        <div
          className={`${
            mobileCartOpen ? "fixed inset-0 z-40 bg-white lg:static" : "hidden"
          } lg:block lg:col-span-4 min-h-0`}
        >
          {mobileCartOpen && (
            <div className="flex justify-end border-b border-slate-200 px-4 py-2 lg:hidden">
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="text-xs font-semibold text-orange-600"
              >
                Close Cart
              </button>
            </div>
          )}
          <CartSidebar
            cart={cart}
            orders={orders}
            onCartUpdated={setCart}
            onOrderPlaced={refreshSideState}
            onRefresh={refreshSideState}
          />
        </div>
      </div>

      {profileOpen && (
        <ProfileModal
          user={user}
          onClose={() => setProfileOpen(false)}
          onSaved={(nextUser) => {
            setUser(nextUser);
            refreshSideState();
          }}
        />
      )}
    </div>
  );
}
