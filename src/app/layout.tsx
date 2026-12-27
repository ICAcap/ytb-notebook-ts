import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { Toaster } from "react-hot-toast";
import "./globals.css";
import { ThemeProviders } from "./themeProvider";
import { NetworkStatusProvider } from "../_components/NetworkStatusProvider";

const geistSans = Geist({
	variable: "--font-geist-sans",
	subsets: ["latin"],
});

const geistMono = Geist_Mono({
	variable: "--font-geist-mono",
	subsets: ["latin"],
});

export const metadata: Metadata = {
	title: "YTB Notebook",
	description:
		"Organize YouTube videos into collections and attach timestamped, rich-text notes you can search and export.",
};

export default function RootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html
			lang="en"
			className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
			suppressHydrationWarning
		>
			<body className="min-h-full flex flex-col" suppressHydrationWarning>
				<ThemeProviders>
					<NetworkStatusProvider>{children}</NetworkStatusProvider>
					{/* default toaster */}
					<Toaster />
				</ThemeProviders>
				<Analytics />
				<SpeedInsights />
			</body>
		</html>
	);
}
