import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Auragram",
  description: "Drop a screenshot of your Instagram profile. Get judged on aesthetic and tuff.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
