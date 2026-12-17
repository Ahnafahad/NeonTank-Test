import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toasts } from "@/components/Toasts";
import { Analytics } from "@vercel/analytics/next";
import { RegisterSW } from "@/components/RegisterSW";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = { themeColor: "#00ffff", viewportFit: "cover" };

export const metadata: Metadata = {
  title: "Neon Tank Duel",
  description: "Fast neon tank duels in your browser. Play a friend online, vs the CPU, or on one screen.",
  openGraph: {
    title: "Neon Tank Duel",
    description: "Fast neon tank duels in your browser. Play a friend online, vs the CPU, or on one screen.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
        <Toasts />
        <RegisterSW />
        <Analytics />
      </body>
    </html>
  );
}
