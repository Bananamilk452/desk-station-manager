import { DEVICE_ID_HEADER, settingsResponseSchema } from "@desk/shared";
import { apiRequest, useHost, type AppProps } from "@desk/module-sdk/web";
import { useEffect, useState } from "react";

const storageKey = (windowId: string) => `desk.demo-notepad.${windowId}`;

export default function NotepadApp({ windowId }: AppProps) {
  const host = useHost();
  const [text, setText] = useState(() => localStorage.getItem(storageKey(windowId)) ?? "");
  const [fontSize, setFontSize] = useState(14);
  const [mono, setMono] = useState(false);

  useEffect(() => {
    apiRequest("/api/settings/demo-notepad", {
      schema: settingsResponseSchema,
      headers: { [DEVICE_ID_HEADER]: host.deviceId },
    })
      .then((s) => {
        if (typeof s.values["fontSize"] === "number") setFontSize(s.values["fontSize"]);
        setMono(s.values["monospace"] === true);
      })
      .catch(() => undefined);
  }, [host.deviceId]);

  useEffect(() => {
    localStorage.setItem(storageKey(windowId), text);
    const firstLine = text.split("\n")[0]?.trim() ?? "";
    host.setWindowTitle(windowId, firstLine === "" ? "메모장 (데모)" : `📝 ${firstLine.slice(0, 30)}`);
  }, [text, windowId, host]);

  return (
    <textarea
      className="h-full w-full resize-none bg-transparent p-3 outline-none"
      style={{ fontSize, fontFamily: mono ? "ui-monospace, monospace" : undefined }}
      value={text}
      placeholder="여기에 메모를 입력하세요. 첫 줄이 창 제목이 됩니다."
      onChange={(e) => setText(e.target.value)}
      aria-label="메모 내용"
    />
  );
}
