import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// 파일 관리자 (SPEC 7.1, TASK 2단계)
export const manifest = defineModule({
  id: "files",
  name: "파일",
  version: "0.1.0",
  icon: "📁",
  description: "파일 볼륨(/data/files)을 탐색하고 관리한다. SMB로도 같은 파일을 볼 수 있다.",
  app: { defaultSize: { w: 980, h: 620 }, minSize: { w: 520, h: 320 }, mobile: "full" },
  // 모듈 SDK v10: PWA 공유 타깃 (ADR 052)
  shareTargets: [
    {
      id: "files.save",
      name: "파일",
      description: "폴더에 저장한다. 텍스트와 링크는 .md 파일로 저장한다",
      accepts: {
        text: true,
        url: true,
        files: { accept: ["*/*"], maxBytes: 100 * 1024 * 1024, maxCount: 10 },
      },
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      trashRetentionDays: z.number().int().min(0).max(3650).default(30).meta({
        title: "휴지통 보관 기간(일)",
        description:
          "이 기간이 지난 휴지통 항목은 자동으로 영구 삭제된다. 0이면 자동 삭제하지 않는다.",
      }),
      watch: z.boolean().default(true).meta({
        title: "변경 감지",
        description: "SMB나 터미널에서 바뀐 파일을 바로 반영한다 (chokidar)",
      }),
      watchPolling: z.boolean().default(false).meta({
        title: "폴링으로 감지",
        description:
          "네트워크 파일 시스템처럼 inotify가 동작하지 않는 볼륨에서만 켠다 (CPU 사용 증가)",
      }),
      smbPort: z.number().int().min(1).max(65535).default(445).meta({
        title: "SMB 포트 (표시용)",
        description: "compose의 SMB_PORT와 같게 맞춘다. 네트워크 드라이브 주소 안내에 쓴다.",
      }),
    }),
  },
  actions: [
    {
      id: "files.open",
      title: "파일 관리자 열기",
      keywords: ["files", "finder", "explorer", "파일"],
      run: { type: "open-app", appId: "files" },
    },
    {
      id: "files.trash",
      title: "휴지통 열기",
      keywords: ["trash", "휴지통"],
      run: { type: "open-app", appId: "files", params: { path: "trash:" } },
    },
  ],
});
