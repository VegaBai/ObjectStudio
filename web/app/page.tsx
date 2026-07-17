"use client";

import dynamic from "next/dynamic";

const HousePlannerClient = dynamic(
  () => import("./HousePlannerClient").then((module) => module.HousePlannerClient),
  {
    ssr: false,
    loading: () => (
      <main className="studio-loading" aria-busy="true" aria-label="正在载入 Object Studio 户型规划器">
        <div className="studio-loading-mark">O</div>
        <div>
          <strong>Object Studio</strong>
          <span>FLOOR PLAN → BLENDER 5.2 → THREE.JS</span>
        </div>
      </main>
    ),
  },
);

export default function Home() {
  return <HousePlannerClient />;
}
