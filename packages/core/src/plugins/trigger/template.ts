function localDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function localTime(): string {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${min}`;
}

function localWeekday(locale?: string): string {
  const now = new Date();
  if (locale) {
    try {
      return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(now);
    } catch {
      return new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(now);
    }
  }
  return new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(now);
}

export interface TemplateContext {
  agentName: string;
  payload: string;
  locale?: string;
}

export function resolveTemplateVars(message: string, ctx: TemplateContext): string {
  return message.replace(/{{(\w+)}}/g, (_match, key: string) => {
    if (key === "agent_name" || key === "agentName") return ctx.agentName;
    if (key === "payload") return ctx.payload;
    if (key === "date") return localDate();
    if (key === "time") return localTime();
    if (key === "datetime") return `${localDate()} ${localTime()}`;
    if (key === "weekday") return localWeekday(ctx.locale);
    return `{{${key}}}`;
  });
}
