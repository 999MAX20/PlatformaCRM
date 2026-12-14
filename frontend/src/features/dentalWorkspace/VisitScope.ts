import { createContext, useContext, useEffect } from "react";
import type { AppointmentClinicalContext } from "../../api/medicalClinical";
import type { Appointment } from "../../types";

export type PageVisit = {
  visit: Appointment;
  zone: string;
  showDocuments: boolean;
  profile?: (tab: string, extra?: Record<string, string | number>) => void;
  templates?: () => void;
  busy?: boolean;
  canProfile: boolean;
  canChart: boolean;
  select: (tab: string) => void;
  prepare: (context: AppointmentClinicalContext | null) => void;
  completedChart: (value: { visit: number; business: number; number: string } | null) => void;
  edited: (value: boolean) => void;
  revision: (value: number | null) => void;
};

export const VisitScope = createContext<PageVisit | null>(null);

export function useVisitContext(context: AppointmentClinicalContext) {
  const page = useContext(VisitScope);
  const prepare = page?.prepare;
  useEffect(() => {
    prepare?.(context);
    return () => prepare?.(null);
  }, [context, prepare]);
  return page;
}
