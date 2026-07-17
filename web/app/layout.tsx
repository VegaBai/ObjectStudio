import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Object Studio — 三维生活场景编辑器",
    template: "%s · Object Studio",
  },
  description:
    "浏览 200 件温馨风格生活小物，在 10 个房间中布置、编辑并导出 Three.js 三维场景。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  openGraph: {
    title: "Object Studio — 三维生活场景编辑器",
    description: "200 件 Blender 5.2 生活小物，10 个可编辑的 Three.js 房间。",
    images: [
      {
        url: "/objectstudio-social-card.png",
        width: 1737,
        height: 909,
        alt: "Object Studio 温馨生活小物与多房间三维场景",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Object Studio — 三维生活场景编辑器",
    description: "200 件 Blender 5.2 生活小物，10 个可编辑的 Three.js 房间。",
    images: ["/objectstudio-social-card.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
