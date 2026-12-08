import { MarkdownView } from "@desk/markdown/render";
import { useHost } from "@desk/module-sdk/web";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Switch } from "@desk/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileArchiveIcon } from "lucide-react";
import { useRef, useState } from "react";
import { agentApi, errorMessage } from "./api.ts";

// 스킬 관리 (T6.38): 목록/켜기·끄기/보기/가려진 스킬/로드 거부 이유, zip 가져오기(재인증, 기본 꺼짐)

const SOURCE_LABEL = { user: "사용자", module: "모듈", bundled: "번들" } as const;

export function SkillsPanel() {
  const host = useHost();
  const qc = useQueryClient();
  const skills = useQuery({ queryKey: ["agent", "skills"], queryFn: agentApi.skills });
  const [view, setView] = useState<string | null>(null);
  const body = useQuery({
    queryKey: ["agent", "skill", view],
    queryFn: () => agentApi.skill(view ?? ""),
    enabled: view !== null,
  });
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toggle = useMutation({
    mutationFn: (v: { name: string; enabled: boolean }) => agentApi.setSkill(v.name, v.enabled),
    onSuccess: (data) => qc.setQueryData(["agent", "skills"], data),
  });
  const importZip = useMutation({
    mutationFn: (f: File) => host.withReauth(() => agentApi.importSkill(f)),
    onSuccess: async (r) => {
      setMsg(`'${r.name}' 스킬을 가져왔습니다. 내용을 확인한 뒤 켜세요.`);
      await qc.invalidateQueries({ queryKey: ["agent", "skills"] });
    },
    onError: (err) => setMsg(errorMessage(err)),
  });

  return (
    <div className="flex flex-col gap-4 p-4 text-sm" data-testid="skills-panel">
      <div className="flex items-center gap-2">
        <p className="text-muted-foreground">
          켜진 스킬의 이름과 설명만 에이전트에 보이고, 필요할 때 본문을 읽습니다. 스킬은 도구 권한을
          바꾸지 못합니다. 사용자 스킬은 파일 볼륨의 <code>/.agent/skills</code>에 있습니다.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          aria-label="스킬 zip 파일"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f !== undefined) importZip.mutate(f);
            e.target.value = "";
          }}
        />
        <Button
          size="sm"
          variant="outline"
          className="ml-auto shrink-0"
          onClick={() => fileRef.current?.click()}
        >
          <FileArchiveIcon />
          zip 가져오기
        </Button>
      </div>
      {msg !== null && <p className="text-xs text-muted-foreground">{msg}</p>}
      <div className="divide-y rounded-md border">
        {(skills.data?.skills ?? []).map((s) => (
          <div key={s.name} className="flex items-start gap-3 p-3" data-testid="skill-row">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="font-medium hover:underline"
                  onClick={() => setView(s.name)}
                >
                  {s.name}
                </button>
                <Badge variant="secondary">{SOURCE_LABEL[s.source]}</Badge>
                {s.license !== null && <Badge variant="outline">{s.license}</Badge>}
                {s.metadata?.["source"] !== undefined && (
                  <span className="truncate text-xs text-muted-foreground">
                    출처: {s.metadata["source"].split(":")[0]}
                  </span>
                )}
              </div>
              <p className="mt-1 text-muted-foreground">{s.description}</p>
              {s.allowedTools !== null && (
                <p className="mt-1 text-xs text-muted-foreground">
                  allowed-tools는 무시합니다: {s.allowedTools}
                </p>
              )}
            </div>
            <Switch
              aria-label={`${s.name} 켜기`}
              checked={s.enabled}
              onCheckedChange={(enabled) => toggle.mutate({ name: s.name, enabled })}
            />
          </div>
        ))}
      </div>
      {(skills.data?.shadowed.length ?? 0) > 0 && (
        <div>
          <h3 className="mb-1 font-medium">가려진 스킬</h3>
          <p className="mb-2 text-xs text-muted-foreground">
            같은 이름의 우선순위 높은 스킬(사용자 &gt; 모듈 &gt; 번들) 때문에 쓰이지 않습니다.
          </p>
          {skills.data?.shadowed.map((s) => (
            <div key={`${s.source}-${s.name}`} className="text-xs text-muted-foreground">
              {s.name} ({SOURCE_LABEL[s.source]})
            </div>
          ))}
        </div>
      )}
      {(skills.data?.problems.length ?? 0) > 0 && (
        <Alert variant="destructive">
          <AlertTitle>불러오지 못한 스킬</AlertTitle>
          <AlertDescription>
            {skills.data?.problems.map((p) => (
              <div key={`${p.source}-${p.dir}`}>
                {p.dir} ({p.source}): {p.reason}
              </div>
            ))}
          </AlertDescription>
        </Alert>
      )}
      <Dialog open={view !== null} onOpenChange={(o) => !o && setView(null)}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{view}</DialogTitle>
            <DialogDescription>
              SKILL.md 본문{" "}
              {body.data !== undefined && body.data.files.length > 0
                ? `· 부속 파일 ${body.data.files.length}개`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {body.data !== undefined && (
            <MarkdownView
              source={body.data.body}
              className="desk-markdown desk-markdown-compact text-sm"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
