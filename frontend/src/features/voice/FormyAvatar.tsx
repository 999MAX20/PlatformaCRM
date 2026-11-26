import "./formy.css";

export type FormyState = "idle" | "listening" | "thinking" | "replying";

export function FormyAvatar({ state = "idle", portrait = false }: { state?: FormyState; portrait?: boolean }) {
  return <span aria-hidden="true" className={portrait ? "formy-portrait" : "formy-avatar"}>
    {!portrait && <span className="formy-robot" data-state={state}>{state === "idle" && <span className="formy-blink" />}</span>}
  </span>;
}
