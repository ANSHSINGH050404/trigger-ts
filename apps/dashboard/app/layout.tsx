import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Stepwise",
  description:
    "Code-first durable TypeScript workflows — you run the worker, we remember every step.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
