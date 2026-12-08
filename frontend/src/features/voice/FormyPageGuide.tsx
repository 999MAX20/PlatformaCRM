import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { LocateFixed } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";
import { isCurrentGuideTarget, type PageGuide } from "./pageGuideContext";
import "./formy-page-guide.css";

export function FormyPageGuideCard({ guide, active, onPoint }: {
  guide: PageGuide; active: HTMLElement | null; onPoint: (element: HTMLElement) => void;
}) {
  const { t } = useI18n();
  return <section className="space-y-2" aria-label={t("voice.pageGuide.label")}>
    <p role="status" className="text-sm leading-6">{t(`voice.pageGuide.${guide.kind}`, { page: guide.title })}</p>
    {guide.notice && <p className="break-words text-sm text-platforma-subtle">{guide.notice}</p>}
    {!!guide.targets.length && <ul className="space-y-2">
      {guide.targets.map((target, index) => <li key={index} className="min-w-0 border-s-2 border-platforma-border ps-3">
        <p className="break-words text-sm font-semibold text-platforma-text">{target.label}</p>
        {(target.issue !== undefined || target.required) && <p className="break-words text-sm text-platforma-subtle">
          {target.issue || t(target.required ? "voice.pageGuide.required" : "voice.pageGuide.invalid")}
        </p>}
        <Button type="button" variant="ghost" size="sm" aria-pressed={active === target.element}
          className="min-h-9 px-1 text-start [@media(pointer:coarse)]:min-h-11"
          aria-label={t(active === target.element ? "voice.pageGuide.hideNamed" : "voice.pageGuide.showNamed", { name: target.label })}
          onClick={() => onPoint(target.element)}>
          <LocateFixed size={15} aria-hidden="true" />
          {t(active === target.element ? "voice.pageGuide.hide" : "voice.pageGuide.show")}
        </Button>
      </li>)}
    </ul>}
  </section>;
}

export function FormyGuideMarker({ target }: { target: HTMLElement }) {
  const marker = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const art = marker.current;
    if (!art || !isCurrentGuideTarget(target)) return;
    const origin = document.querySelector(".formy-drawer-mascot, .formy-pet")?.getBoundingClientRect();
    let frame = 0;
    let placed = false;
    function place() {
      if (!art) return;
      const box = target.getBoundingClientRect();
      if (!isCurrentGuideTarget(target) || box.bottom <= 0 || box.top >= window.innerHeight) {
        art.hidden = true;
        return;
      }
      const rightLimit = document.querySelector('.formy-dock[data-placement="drawer"] .formy-dock-panel:not([hidden])')
        ?.getBoundingClientRect().left ?? window.innerWidth;
      const width = art.offsetWidth || 44;
      const height = art.offsetHeight || 44;
      const fitsRight = box.right + width + 6 < rightLimit;
      const fitsLeft = box.left - width - 6 >= 8;
      const left = fitsRight ? box.right + 6 : fitsLeft ? box.left - width - 6 : box.right - width;
      const top = fitsRight || fitsLeft ? box.top + (box.height - height) / 2 : box.top - height - 3;
      const x = Math.max(8, Math.min(Math.max(8, rightLimit - width - 8), left));
      const y = Math.max(8, Math.min(window.innerHeight - height - 8, top));
      if (!placed && origin?.width) {
        art.style.setProperty("--formy-guide-from-x", origin.left - x + "px");
        art.style.setProperty("--formy-guide-from-y", origin.top - y + "px");
      }
      art.style.setProperty("--formy-guide-x", x + "px");
      art.style.setProperty("--formy-guide-y", y + "px");
      art.hidden = false;
      placed = true;
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    }
    target.dataset.formyPageTarget = "";
    const observer = new ResizeObserver(schedule);
    observer.observe(target);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    place();
    return () => {
      delete target.dataset.formyPageTarget;
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [target]);

  return createPortal(<div ref={marker} className="formy-page-marker" aria-hidden="true" hidden />, document.body);
}
