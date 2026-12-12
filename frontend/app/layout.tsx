import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocChat: ask your documents",
  description: "Upload your documents and ask questions. Every answer shows its source.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full bg-slate-50 text-slate-900">{children}</body>
    </html>
  );
}