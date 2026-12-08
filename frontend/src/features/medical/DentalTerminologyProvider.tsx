import type { ReactNode } from "react";

import { TerminologyProvider } from "../../lib/i18n";
import { patientTemplate } from "./patientTerminology";

export default function DentalTerminologyProvider({ children }: { children: ReactNode }) {
  return <TerminologyProvider transform={patientTemplate}>{children}</TerminologyProvider>;
}
