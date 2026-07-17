"use client";

import dynamic from "next/dynamic";

const StudioClient = dynamic(
  () => import("./StudioClient").then((module) => module.StudioClient),
  {
    ssr: false,
    loading: () => (
      <main className="studio-loading" aria-busy="true" aria-label="正在载入 Object Studio">
        <div className="studio-loading-mark">O</div>
        <div>
          <strong>Object Studio</strong>
          <span>CODEX → BLENDER → THREE.JS</span>
        </div>
      </main>
    ),
  },
);

export default function Home() {
  return <StudioClient />;
}
