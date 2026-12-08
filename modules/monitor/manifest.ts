import { defineModule } from "@desk/module-sdk";

// monitor (SPEC 7.14, T7.8~T7.12, ADR 039). 데이터는 gateway 코어(`/api/monitor`, `/api/modules/health`)에 있다.
export const manifest = defineModule({
  id: "monitor",
  name: "모니터",
  version: "0.1.0",
  icon: "📊",
  description: "컨테이너 상태와 로그, 호스트 지표, 디스크, LLM 비용, 모듈 상태",
  app: {
    defaultSize: { w: 1080, h: 720 },
    minSize: { w: 640, h: 420 },
    singleton: true,
    mobile: "full",
  },
  widgets: [
    {
      id: "monitor.system",
      name: "시스템 자원",
      description: "CPU, 메모리, 디스크, 컨테이너",
      size: { w: 4, h: 3, minW: 3, minH: 2 },
      refreshSec: 30,
      link: "/app/monitor",
    },
    {
      id: "monitor.backup",
      name: "백업 상태",
      description: "마지막 백업 결과와 크기, 실패 메시지",
      size: { w: 3, h: 2, minW: 2, minH: 2 },
      refreshSec: 300,
      link: "/app/backup",
    },
  ],
  actions: [
    {
      id: "monitor.open",
      title: "모니터 열기",
      keywords: [
        "monitor",
        "docker",
        "container",
        "status",
        "모니터",
        "컨테이너",
        "상태",
        "디스크",
      ],
      run: { type: "open-app", appId: "monitor" },
    },
  ],
});
