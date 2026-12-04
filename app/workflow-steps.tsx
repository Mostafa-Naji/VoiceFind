import type { ReactNode } from "react";

export type WorkflowStep = {
  label: string;
  status: "waiting" | "active" | "done" | "paused" | "error" | "skipped";
  detail: string;
  progress?: number;
};

type Language = "ar" | "en";
const WORKFLOW_COPY = {
  ar: {
    aria: "مراحل تجهيز المحادثة",
    kicker: "خطوة بخطوة",
    stage: (current: number, total: number) => `المرحلة ${current} من ${total}`,
    statuses: { waiting: "بانتظار دورها", active: "قيد العمل", done: "اكتملت", paused: "متوقفة مؤقتاً", error: "تحتاج متابعة", skipped: "اختيارية / مؤجلة" },
    progress: (label: string) => `تقدم ${label}`,
    note: "نتائج البحث تظهر مع أول فويس مكتمل، دون انتظار الجميع.",
  },
  en: {
    aria: "Chat preparation stages",
    kicker: "Step by step",
    stage: (current: number, total: number) => `Stage ${current} of ${total}`,
    statuses: { waiting: "Waiting", active: "Working", done: "Done", paused: "Paused", error: "Needs attention", skipped: "Optional / skipped" },
    progress: (label: string) => `${label} progress`,
    note: "Search results appear as soon as the first voice note is ready.",
  },
} as const;

export default function WorkflowSteps({ name, steps, current, children, language = "ar" }: {
  name: string; steps: WorkflowStep[]; current: number; children?: ReactNode; language?: Language;
}) {
  const text = WORKFLOW_COPY[language];
  const step = steps[current];
  return <section className="workflow-card" aria-label={text.aria}>
    <header className="workflow-heading"><div><small>{text.kicker}</small><h2>{name}</h2></div><span>{text.stage(current + 1, steps.length)}</span></header>
    <ol className="workflow-rail">
      {steps.map((item, index) => <li key={item.label} className={`step-${item.status}`} data-stage={index + 1} data-status={item.status} aria-current={index === current ? "step" : undefined}>
        <span className="step-number" aria-hidden="true">{item.status === "done" ? "✓" : item.status === "skipped" ? "−" : index + 1}</span>
        <b>{item.label}</b>
        <small>{text.statuses[item.status]}</small>
      </li>)}
    </ol>
    <div className={`workflow-detail step-${step.status}`} role="status">
      <div className="workflow-detail-title"><strong>{step.label}</strong>{step.status === "active" && <span className="spinner mint" />}</div>
      <p>{step.detail}</p>
      {step.progress !== undefined && <progress aria-label={text.progress(step.label)} value={Math.max(0, Math.min(100, step.progress))} max={100} />}
    </div>
    {children && <div className="workflow-actions">{children}</div>}
    <small className="workflow-note">{text.note}</small>
  </section>;
}
