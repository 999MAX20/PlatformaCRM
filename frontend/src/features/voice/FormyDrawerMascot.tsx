import { useEffect, useRef, type RefObject } from "react";
import "./formy-drawer-mascot.css";

type MascotPose = "listening" | "thinking" | "ready";

export function FormyDrawerMascot({ panel, pose }: { panel: RefObject<HTMLElement | null>; pose?: MascotPose }) {
  const mascot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const art = mascot.current;
    const drawer = panel.current;
    if (!art || !drawer || pose) return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let returnToIdle = 0;
    function idle() {
      window.clearTimeout(returnToIdle);
      delete art!.dataset.attention;
      art!.style.removeProperty("--formy-pointer-x");
      art!.style.removeProperty("--formy-pointer-y");
    }
    function lookAt(attention: "composer" | "thread" | "pointer", duration: number) {
      art!.dataset.attention = attention;
      window.clearTimeout(returnToIdle);
      returnToIdle = window.setTimeout(idle, duration);
    }
    function attendToChat(event: Event) {
      const target = event.target;
      if (motion.matches || !(target instanceof Element)) return;
      if (target.matches(".formy-live-composer textarea")) lookAt("composer", 1250);
      else if (event.type !== "input" && target.closest(".formy-chat-scroll")) lookAt("thread", 950);
    }
    function followPointer(event: PointerEvent) {
      if (motion.matches || event.pointerType !== "mouse" ||
          art!.dataset.attention === "composer" || art!.dataset.attention === "thread") return;
      const box = art!.getBoundingClientRect();
      const x = event.clientX - box.left - box.width / 2;
      const y = event.clientY - box.top - box.height / 2;
      if (Math.hypot(x, y) > 260) {
        if (art!.dataset.attention === "pointer") idle();
        return;
      }
      const offset = (distance: number) => `${Math.max(-5, Math.min(5, distance / 27))}px`;
      art!.style.setProperty("--formy-pointer-x", offset(x));
      art!.style.setProperty("--formy-pointer-y", offset(y));
      lookAt("pointer", 950);
    }

    drawer.addEventListener("input", attendToChat);
    drawer.addEventListener("focusin", attendToChat);
    drawer.addEventListener("wheel", attendToChat, { passive: true });
    document.addEventListener("pointermove", followPointer, { passive: true });
    window.addEventListener("blur", idle);
    motion.addEventListener("change", idle);
    return () => {
      drawer.removeEventListener("input", attendToChat);
      drawer.removeEventListener("focusin", attendToChat);
      drawer.removeEventListener("wheel", attendToChat);
      document.removeEventListener("pointermove", followPointer);
      window.removeEventListener("blur", idle);
      motion.removeEventListener("change", idle);
      idle();
    };
  }, [panel, pose]);

  return <div ref={mascot} className="formy-drawer-mascot" data-pose={pose} aria-hidden="true">
    <div className="formy-drawer-mascot-body"><span className="formy-drawer-mascot-eyes" /></div>
  </div>;
}
