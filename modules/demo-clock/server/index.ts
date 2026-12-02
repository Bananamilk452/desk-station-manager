import { defineServerModule } from "@desk/module-sdk/server";
import { Hono } from "hono";
import { manifest } from "../manifest.ts";

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) =>
    new Hono()
      .get("/time", (c) => c.json({ now: new Date().toISOString() }))
      .post("/alarm", async (c) => {
        const settings = await ctx.getSettings();
        const message =
          typeof settings["alarmMessage"] === "string" ? settings["alarmMessage"] : "데모 알람";
        await ctx.notify({
          category: "demo-clock.alarm",
          title: "⏰ 알람",
          body: message,
          link: "/app/demo-clock",
          tag: "demo-clock.alarm",
        });
        await ctx.audit({ action: "alarm" });
        return c.json({ ok: true });
      }).fetch,
  health: () => Promise.resolve({ status: "ok" }),
  onSettingsChange: (value, ctx) => {
    ctx.logger.info({ use24h: value["use24h"] }, "demo-clock settings changed");
    return Promise.resolve();
  },
});
