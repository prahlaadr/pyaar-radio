import type { Metadata, Viewport } from "next";
import { Rajdhani, Geist_Mono, Karma } from "next/font/google";
import "./globals.css";

const rajdhani = Rajdhani({
  variable: "--font-rajdhani",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

// Cream theme's wordmark face (see globals.css)
const karma = Karma({
  variable: "--font-karma",
  subsets: ["latin"],
  weight: ["500", "600"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#000000",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://radio.pyaarproject.org"),   // link previews need full addresses
  title: "Pyaar Radio",
  description: "DJ set planning tool",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Pyaar Radio",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icon-192.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the saved theme before first paint (no flash). "dark" is the default. */}
        <script dangerouslySetInnerHTML={{ __html: `try{if(localStorage.getItem("pyaar-theme")==="cream")document.documentElement.dataset.theme="cream"}catch(e){}` }} />
        {/* General Sans (cream theme's text face) is served by Fontshare, not Google Fonts */}
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=general-sans@400,500,600&display=swap" />
        {/* Open connections to YouTube early: the player is created on page load */}
        <link rel="preconnect" href="https://www.youtube.com" />
        <link rel="preconnect" href="https://i.ytimg.com" />
      </head>
      <body
        className={`${rajdhani.variable} ${geistMono.variable} ${karma.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
