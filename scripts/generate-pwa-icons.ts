// PWA 아이콘 PNG 생성 (T9.1). 원본은 apps/web/public/icons/*.svg이고, 결과 PNG도 레포에 넣는다.
// 아이콘을 바꿨을 때만 다시 실행한다: node scripts/generate-pwa-icons.ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const dir = fileURLToPath(new URL("../apps/web/public/icons/", import.meta.url));

const targets = [
  { src: "icon.svg", out: "icon-192.png", size: 192, transparent: true },
  { src: "icon.svg", out: "icon-512.png", size: 512, transparent: true },
  { src: "icon-maskable.svg", out: "icon-maskable-512.png", size: 512, transparent: false },
  // iOS 홈 화면은 투명 영역을 검게 칠하고 모서리를 직접 둥글린다
  { src: "icon-maskable.svg", out: "apple-touch-icon.png", size: 180, transparent: false },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const t of targets) {
    const svg = await readFile(`${dir}${t.src}`, "utf8");
    await page.setViewportSize({ width: t.size, height: t.size });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${t.size}" height="${t.size}" `)}</body></html>`,
    );
    await page.screenshot({ path: `${dir}${t.out}`, omitBackground: t.transparent });
    console.log(`wrote ${t.out}`);
  }
} finally {
  await browser.close();
}
