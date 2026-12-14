import { createContext, useContext } from "react";
import type { PatientPageProps } from "./PatientPage";

type PatientContext = PatientPageProps & {
  profileActions: HTMLElement | null; cardNumber?: string | null; reservation?: string | null;
  go: (section: string, extra?: Record<string, string | number>) => void;
  openVisit: (item: NonNullable<PatientPageProps["selected"]["visit"]>) => void;
};

export const PatientScope = createContext<PatientContext | null>(null);
export function usePatientPage() {
  const page = useContext(PatientScope);
  if (!page) throw new Error("Patient page scope missing");
  return page;
}
