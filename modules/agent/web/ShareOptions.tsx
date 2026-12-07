import type { ShareOptionsProps } from "@desk/module-sdk/web";
import { Label } from "@desk/ui/components/label";
import { Textarea } from "@desk/ui/components/textarea";

// 공유 받기 "에이전트" 저장 옵션 (T13.10): 에이전트에게 할 요청. 공유한 내용은 서버가 외부 콘텐츠로 감싼다

export default function AgentShareOptions({ value, onChange }: ShareOptionsProps) {
  const instruction = typeof value["instruction"] === "string" ? value["instruction"] : "";
  return (
    <div className="grid gap-1.5 text-sm" data-testid="share-options-agent">
      <Label htmlFor="share-agent-instruction">요청</Label>
      <Textarea
        id="share-agent-instruction"
        rows={3}
        maxLength={4000}
        value={instruction}
        placeholder="예: 이 기사를 세 줄로 요약해 줘 (비우면 핵심 정리)"
        onChange={(e) => onChange({ ...value, instruction: e.target.value })}
      />
    </div>
  );
}
