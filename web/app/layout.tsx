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
  const socialImage = new URL("/og.png", `${origin}/`).toString();

  return {
    title: {
      default: "Object Studio — 按真实户型规划三维家具",
      template: "%s · Object Studio",
    },
    description:
      "把米制户型图转成可编辑的三维房屋，自动识别房间、避开门窗布置家具，并按房间或全屋重新生成方案。",
    icons: {
      icon: "/favicon.svg",
      shortcut: "/favicon.svg",
    },
    openGraph: {
      title: "Object Studio — 从户型图到可换版的三维家具方案",
      description: "真实比例与门窗、Blender 5.2 家具、约束式自动布置，以及 Three.js 玩偶屋剖切预览。",
      images: [
        {
          url: socialImage,
          width: 1728,
          height: 910,
          alt: "Object Studio 将米制户型图转换为温馨三维房屋并自动布置家具",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Object Studio — 从户型图到三维家具方案",
      description: "自动识别房间、避开门窗合理布置，并按单个房间或全屋换一版。",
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
