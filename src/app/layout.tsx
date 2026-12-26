import type { Metadata } from "next";
import { Fraunces, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const fraunces = Fraunces({
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Twiggy Genie — Curated Food Delivery & Safe Ordering",
  description:
    "Order safely across 6 Indian cities with dietary guardrails, live cart sync, group ordering, and MCP integration.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${plusJakarta.variable} ${fraunces.variable}`}>
      <body className="min-h-screen bg-[#FAF6F0] text-[#1C1917] antialiased selection:bg-[#FFE3D3] selection:text-[#9A3412]">
        {children}
      </body>
    </html>
  );
}
