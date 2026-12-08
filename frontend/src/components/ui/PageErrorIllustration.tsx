import { CalendarDays, Check, CloudOff, LockKeyhole, Search, Server, Wifi } from "lucide-react";
import "./page-errors.css";

export type PageErrorScene = "404" | "403" | "503";

const symbols = { "404": Search, "403": LockKeyhole, "503": CloudOff };

export function PageErrorIllustration({ scenario, resolved = false }: { scenario: PageErrorScene; resolved?: boolean }) {
  const Symbol = resolved ? Check : symbols[scenario];
  return <div className="error-art" aria-hidden="true" data-scenario={scenario}>
    <div className="error-art-orbit" />
    {scenario === "404" ? <div className="error-art-sheet">
      <div className="error-art-toolbar"><CalendarDays size={19} /><i /><i /><i /></div>
      <div className="error-art-row"><b /><span /><span /></div>
      <div className="error-art-row"><Search size={16} /></div>
      <div className="error-art-row"><b /><span /><span /></div>
    </div> : scenario === "403" ? <div className="error-art-door">
      <div className="error-art-door-panel"><LockKeyhole /></div>
      <div className="error-art-door-reader" />
      <div className="error-art-pass"><b /><i /><i /></div>
    </div> : <div className="error-art-network" data-resolved={resolved}>
      <div className="error-art-server"><Server /></div>
      <div className="error-art-signal"><i /><i /><i /></div>
      <div className="error-art-cloud">{resolved ? <Wifi /> : <CloudOff />}</div>
    </div>}
    <div className="error-art-mascot">
      <div className="error-art-antenna" />
      <div className="error-art-face"><b /><b /></div>
      <div className="error-art-badge"><Symbol strokeWidth={2.2} /></div>
    </div>
    <div className="error-art-trail"><i /><i /><i /></div>
  </div>;
}
