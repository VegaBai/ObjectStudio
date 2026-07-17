import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

const FALLBACK_ORIGIN = "https://object-studio-3d.vegabeyond.chatgpt.site";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = (requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "")
    .split(",")[0]
    .trim();
  const forwardedProtocol = requestHeaders.get("x-forwarded-proto")?.split(",")[0].trim();
  const protocol = forwardedProtocol || (host.startsWith("localhost") ? "http" : "https");
  let origin = FALLBACK_ORIGIN;
  try {
    if (host) origin = new URL(`${protocol}://${host}`).origin;
  } catch {
    origin = FALLBACK_ORIGIN;
  }
  const socialImage = new URL("/og-interactions.png", `${origin}/`).toString();

  return {
    title: {
      default: "Object Studio — 三维生活场景编辑器",
      template: "%s · Object Studio",
    },
    description:
      "浏览 200 件温馨风格生活小物，在 10 个房间中编辑场景，或用聚焦、传送门与自动导览进行互动展示。",
    icons: {
      icon: "/favicon.svg",
      shortcut: "/favicon.svg",
    },
    openGraph: {
      title: "Object Studio — 编辑与互动展示你的三维房屋",
      description: "Blender 5.2 生活小物、Three.js 多房间编辑、物件聚焦与互动传送门。",
      images: [
        {
          url: socialImage,
          width: 1728,
          height: 910,
          alt: "Object Studio 温馨多房间三维房屋、聚焦物件与发光传送门",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Object Studio — 编辑与互动展示你的三维房屋",
      description: "在 10 个 Three.js 房间中编辑生活小物，点击聚焦并通过传送门参观。",
      images: [socialImage],
    },
  };
}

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
