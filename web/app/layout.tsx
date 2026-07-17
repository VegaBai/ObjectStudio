import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Object Studio — 三维生活场景编辑器",
    template: "%s · Object Studio",
  },
  description:
    "导入 Blender 生成的 GLB 小物模型，在浏览器中布置、编辑并导出完整三维场景。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  openGraph: {
    title: "Object Studio — 三维生活场景编辑器",
    description: "从 Blender 模型库到可编辑的 Three.js 场景。",
    images: [
      {
        url: "/og.png",
        width: 1200,
        height: 630,
        alt: "Object Studio 编辑器",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Object Studio — 三维生活场景编辑器",
    description: "从 Blender 模型库到可编辑的 Three.js 场景。",
    images: ["/og.png"],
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
