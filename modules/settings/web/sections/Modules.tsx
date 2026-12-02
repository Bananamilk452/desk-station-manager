import { serializedModuleSchema, type SerializedModule } from "@desk/module-sdk";
import { apiRequest, useHost } from "@desk/module-sdk/web";
import { DEVICE_ID_HEADER, settingsResponseSchema } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import Form from "@rjsf/core";
import type { RJSFSchema, UiSchema } from "@rjsf/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeIcon, KeyRoundIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { CspSafeValidator } from "../csp-validator.ts";
import { errorMessage, SectionHeader } from "./common.tsx";

// 모듈별 설정 (T1.41): 매니페스트의 JSON Schema로 폼을 자동 생성한다 (rjsf + CSP 안전 검증기, ADR 010).
// 시크릿 필드는 폼에서 빼고 별도 입력란으로 다룬다. 저장된 값 조회는 재인증이 필요하다 (T1.39).

const validator = new CspSafeValidator();
const listSchema = z.object({ items: z.array(serializedModuleSchema) });
const secretValue = z.object({ value: z.string().nullable() });

export function ModulesSection() {
  const modules = useQuery({
    queryKey: ["modules"],
    queryFn: () => apiRequest("/api/modules", { schema: listSchema }),
  });
  const withSettings = (modules.data?.items ?? []).filter((m) => m.settings !== undefined);
  return (
    <>
      <SectionHeader
        title="앱 설정"
        description="각 앱이 매니페스트로 선언한 설정입니다. 폼은 설정 스키마에서 자동으로 만들어집니다."
      />
      <div className="flex flex-col gap-4">
        {withSettings.map((m) => (
          <ModuleSettingsCard key={m.id} mod={m} />
        ))}
        {modules.isSuccess && withSettings.length === 0 && (
          <p className="text-sm text-muted-foreground">설정이 있는 앱이 없습니다.</p>
        )}
      </div>
    </>
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 서버가 만든 JSON Schema(zod.toJSONSchema)를 rjsf 스키마로 쓴다 */
function isRjsfSchema(v: unknown): v is RJSFSchema {
  return isRecord(v);
}

function stripSecrets(schema: Record<string, unknown>, secrets: string[]): RJSFSchema {
  const props = isRecord(schema["properties"]) ? { ...schema["properties"] } : {};
  for (const s of secrets) delete props[s];
  const required = Array.isArray(schema["required"])
    ? schema["required"].filter((r) => typeof r === "string" && !secrets.includes(r))
    : [];
  const { $schema: _ignored, ...rest } = schema;
  const out: unknown = { ...rest, properties: props, required };
  return isRjsfSchema(out) ? out : {};
}

function ModuleSettingsCard({ mod }: { mod: SerializedModule }) {
  const host = useHost();
  const queryClient = useQueryClient();
  const settings = mod.settings;
  const scope = settings?.scope ?? "system";
  const headers = scope === "device" ? { [DEVICE_ID_HEADER]: host.deviceId } : undefined;
  const key = ["settings", mod.id];
  const current = useQuery({
    queryKey: key,
    queryFn: () =>
      apiRequest(`/api/settings/${mod.id}`, {
        schema: settingsResponseSchema,
        ...(headers === undefined ? {} : { headers }),
      }),
  });
  const schema = useMemo(
    () => stripSecrets(settings?.jsonSchema ?? {}, settings?.secrets ?? []),
    [settings],
  );
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, string | null>>({});

  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      apiRequest(`/api/settings/${mod.id}`, {
        method: "PUT",
        body: { values },
        schema: settingsResponseSchema,
        ...(headers === undefined ? {} : { headers }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      setSecretInputs({});
      host.toast({ title: `${mod.name} 설정을 저장했습니다`, severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const reveal = async (field: string) => {
    try {
      const r = await host.withReauth(() =>
        apiRequest(`/api/settings/${mod.id}/secrets/${field}`, { schema: secretValue }),
      );
      setRevealed((s) => ({ ...s, [field]: r.value }));
    } catch (err) {
      host.toast({ title: "시크릿을 볼 수 없습니다", body: errorMessage(err), severity: "error" });
    }
  };

  if (settings === undefined) return null;
  return (
    <Card data-testid={`module-settings-${mod.id}`}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span>{mod.icon}</span> {mod.name}
          <Badge variant="secondary">{scope === "device" ? "이 기기" : "시스템"}</Badge>
        </CardTitle>
        {mod.description !== undefined && <CardDescription>{mod.description}</CardDescription>}
      </CardHeader>
      <CardContent>
        {current.data !== undefined && (
          <Form
            className="desk-rjsf"
            schema={schema}
            uiSchema={(settings.uiSchema ?? {}) as UiSchema}
            validator={validator}
            formData={current.data.values}
            showErrorList={false}
            liveValidate={false}
            onSubmit={({ formData }) => {
              const values: Record<string, unknown> = { ...formData };
              for (const [k, v] of Object.entries(secretInputs)) if (v !== "") values[k] = v;
              save.mutate(values);
            }}
          >
            {settings.secrets.map((field) => (
              <div key={field} className="mt-4 flex flex-col gap-1.5">
                <Label htmlFor={`${mod.id}-${field}`}>
                  <KeyRoundIcon className="size-3.5" /> {field}
                  <Badge variant={current.data.secrets[field] === true ? "default" : "outline"}>
                    {current.data.secrets[field] === true ? "저장됨" : "없음"}
                  </Badge>
                </Label>
                <div className="flex gap-2">
                  <Input
                    id={`${mod.id}-${field}`}
                    type="password"
                    autoComplete="off"
                    placeholder={
                      current.data.secrets[field] === true ? "바꾸려면 새 값을 입력" : "값 입력"
                    }
                    value={secretInputs[field] ?? ""}
                    onChange={(e) => setSecretInputs((s) => ({ ...s, [field]: e.target.value }))}
                  />
                  {current.data.secrets[field] === true && (
                    <Button type="button" variant="outline" onClick={() => void reveal(field)}>
                      <EyeIcon /> 보기
                    </Button>
                  )}
                </div>
                {revealed[field] !== undefined && (
                  <code className="rounded bg-muted px-2 py-1 text-xs break-all">
                    {revealed[field] ?? "(없음)"}
                  </code>
                )}
              </div>
            ))}
            <div className="mt-4 flex justify-end">
              <Button type="submit" disabled={save.isPending}>
                저장
              </Button>
            </div>
          </Form>
        )}
      </CardContent>
    </Card>
  );
}
