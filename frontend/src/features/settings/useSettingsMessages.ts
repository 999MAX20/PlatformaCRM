import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { appointmentMessageSettingsApi } from "../../api/appointments";

import { useActiveBusiness } from "../../hooks/useBusiness";

import type { AppointmentMessageSetting } from "../../types";

type Context = {
  business: NonNullable<ReturnType<typeof useActiveBusiness>["business"]>;
  userId: number;
  queryClient: ReturnType<typeof useQueryClient>;
};

export function useSettingsMessages({ business, userId, queryClient }: Context) {
  const queryKey = ["appointment-message-settings", business.id, userId];
  const [appointmentMessageDrafts, setAppointmentMessageDrafts] = useState<
    Record<number, Partial<AppointmentMessageSetting>>
  >({});

  const appointmentMessageSettings = useQuery({
    queryKey,
    queryFn: () => appointmentMessageSettingsApi.listWithAccess(business.id),
  });

  const createScenarioDraft = useMutation({
    mutationFn: (draft: Pick<AppointmentMessageSetting, "label" | "scenario" | "offset_minutes" | "channel_policy" | "template_text">) =>
      appointmentMessageSettingsApi.create({ ...draft, business: business.id }),
    onSuccess: saved => {
      queryClient.setQueryData(queryKey, (current: typeof appointmentMessageSettings.data) =>
        current && { ...current, results: [...current.results, saved] });
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const appointmentMessageMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: number;
      payload: Partial<AppointmentMessageSetting>;
    }) => appointmentMessageSettingsApi.update({ id, payload }),
    onSuccess: (saved, { id, payload }) => {
      queryClient.setQueryData(queryKey, (current: typeof appointmentMessageSettings.data) =>
        current && { ...current, results: current.results.map(row => Number(row.id) === id ? saved : row) });
      setAppointmentMessageDrafts((current) => {
        const remaining = { ...current[id] };
        for (const key of Object.keys(payload) as Array<keyof AppointmentMessageSetting>) {
          if (remaining[key] === payload[key]) delete remaining[key];
        }
        const next = { ...current };
        if (Object.keys(remaining).length) next[id] = remaining;
        else delete next[id];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const appointmentMessages = appointmentMessageSettings.data?.results || [];

  const appointmentMessageValue = <K extends keyof AppointmentMessageSetting>(
    setting: AppointmentMessageSetting,
    key: K,
  ): AppointmentMessageSetting[K] => {
    return (
      (appointmentMessageDrafts[Number(setting.id)]?.[key] as
        AppointmentMessageSetting[K] | undefined) ?? setting[key]
    );
  };
  return { createScenarioDraft, appointmentMessageDrafts, setAppointmentMessageDrafts, appointmentMessageSettings, appointmentMessageMutation, appointmentMessages, appointmentMessageValue };
}
