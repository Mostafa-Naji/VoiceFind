import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "VoiceFind | Where's the Voice?",
  description: "Search inside WhatsApp voice notes by word, with cloud indexing and results saved on your device.",
  applicationName: "VoiceFind",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "VoiceFind | Where's the Voice?",
  },
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
    apple: "/favicon.svg",
  },
  openGraph: {
    title: "VoiceFind | Where's the Voice?",
    description: "Search inside WhatsApp voice notes by word",
    type: "website",
    locale: "en_US",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "VoiceFind | Where's the Voice?" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "VoiceFind | Where's the Voice?",
    description: "Search inside WhatsApp voice notes by word",
    images: ["/og.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#081816",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" dir="ltr">
      <body>{children}</body>
    </html>
  );
}
