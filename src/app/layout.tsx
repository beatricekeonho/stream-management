import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Stream Panel — Manage Streaming Accounts",
  description: "Cookie-based streaming account & device manager",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body className="antialiased">{children}</body>
    </html>
  );
}
