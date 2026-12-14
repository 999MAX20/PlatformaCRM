import { AgentBookingNotice } from "./AgentBookingNotice";
import { CRMAgentRuntime } from "./CRMAgentRuntime";
import { CRMAgentSettings } from "./CRMAgentSettings";
import { useEffect, useState, type ComponentProps, type Dispatch, type ReactNode, type SetStateAction } from "react";

import { getApiErrorMessage } from "../../../api/client";
import { CrmWorkspacePage } from "../../../components/crm";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { StatusNotice } from "../../../components/ui/StatusNotice";
import { useI18n } from "../../../lib/i18n";
import type {
  AgentProfile,
  Bot,
  BotChannel,
  BusinessKnowledgeItem,
  Id,
} from "../../../types";
import type { AgentFormState, AgentSection, BotDraftState } from "../aiAgentsTypes";
import { getOnboardingSteps } from "../aiAgentsUtils";
import { AIAgentEditorShell } from "./AIAgentEditorShell";
import { AgentPreviewPanel } from "./AgentPreviewPanel";
import { InstructionsSection, ModelsSection } from "./AIAgentConfigSection";
import { CustomerAgentOverview } from "./AIAgentRuntimeSection";
import { CreateAgentModal, UnsavedAgentChangesModal } from "./AIAgentModals";
import { AgentManagementData } from "./AIAgentKnowledgeSection";
import {
  AgentActionsSection,
  ChannelManagerSection,
  EmptyAgentsState,
  KnowledgeSection,
  ProfileManagerSection,
  TestAndLaunchSection,
} from "./AIAgentsSections";

type AddChannelMutation = ComponentProps<typeof ChannelManagerSection>["addChannel"];
type ToggleChannelMutation = ComponentProps<typeof ChannelManagerSection>["toggleChannel"];

export function AIAgentsWorkspace({
  activeSection,
  addChannel,
  botChannels,
  botDraft,
  businessId,
  canManage,
  canCreate,
  canManageChannels,
  canSuggest,
  canViewChannels,
  createAgentPending,
  createError,
  createOpen,
  dirty,
  hasUserEdits,
  navigation,
  isSaving,
  knowledgeItems,
  knowledgeDraftDirty,
  onKnowledgeDirtyChange,
  onDiscardKnowledgeNavigation,
  mutationError,
  navigationBlocked,
  newAgentName,
  onCloseCreate,
  onCloseNavigationGuard,
  onCreateAgent,
  onDiscardAndContinue,
  onSaveAndContinue,
  onNavigateSection,
  onOpenCreate,
  onReset,
  onRetry,
  onRetrySection,
  onSave,
  onSetNewAgentName,
  pageError,
  profileForm,
  saveError,
  saveState,
  sectionError,
  sectionLoading,
  selectedBot,
  selectedProfile,
  setBotDraft,
  setProfileForm,
  toggleChannel,
  deleteControl,
}: {
  activeSection: AgentSection;
  addChannel: AddChannelMutation;
  botChannels: BotChannel[];
  botDraft: BotDraftState;
  businessId: Id;
  canManage: boolean;
  canCreate: boolean;
  canManageChannels: boolean;
  canSuggest: boolean;
  canViewChannels: boolean;
  createAgentPending: boolean;
  createError: unknown;
  createOpen: boolean;
  dirty: boolean;
  hasUserEdits: boolean;
  navigation: ReactNode;
  isSaving: boolean;
  knowledgeItems: BusinessKnowledgeItem[];
  knowledgeDraftDirty: boolean;
  onKnowledgeDirtyChange: (dirty: boolean) => void;
  onDiscardKnowledgeNavigation: () => void;
  mutationError: unknown;
  navigationBlocked: boolean;
  newAgentName: string;
  onCloseCreate: () => void;
  onCloseNavigationGuard: () => void;
  onCreateAgent: () => void;
  onDiscardAndContinue: () => void;
  onSaveAndContinue: () => void;
  onNavigateSection: (section: AgentSection) => void;
  onOpenCreate: () => void;
  onReset: () => void;
  onRetry: () => void;
  onRetrySection: () => void;
  onSave: () => void;
  onSetNewAgentName: Dispatch<SetStateAction<string>>;
  pageError: unknown;
  profileForm: AgentFormState;
  saveError: unknown;
  saveState: ComponentProps<typeof AIAgentEditorShell>["saveState"];
  sectionError: unknown;
  sectionLoading: boolean;
  selectedBot: Bot | null;
  selectedProfile: AgentProfile | null;
  setBotDraft: Dispatch<SetStateAction<BotDraftState>>;
  setProfileForm: Dispatch<SetStateAction<AgentFormState>>;
  toggleChannel: ToggleChannelMutation;
  deleteControl?: ReactNode;
}) {
  const { t } = useI18n();
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => setPreviewOpen(false), [selectedBot?.id]);
  const showPreview = previewOpen && selectedBot?.scenario !== "crm" && activeSection !== "test";

  if (pageError) {
    return (
      <CrmWorkspacePage maxWidthClassName="max-w-[1520px]">
        <ErrorState
          error={pageError} message={getApiErrorMessage(pageError)}
          action={(
            <Button type="button" variant="secondary" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          )}
        />
      </CrmWorkspacePage>
    );
  }

  const channels = botChannels.filter((channel) => channel.bot === selectedBot?.id);
  const activeChannelsCount = channels.filter((channel) => channel.status === "active").length;
  const activeKnowledgeCount = knowledgeItems.filter((item) => item.is_active).length;
  const onboardingSteps = selectedBot
    ? getOnboardingSteps({
        botId: selectedBot.id,
        profileReady: selectedBot.readiness?.profile_ready ?? Boolean(selectedProfile?.is_active),
        hasActiveChannel: selectedBot.readiness?.channel_ready ?? activeChannelsCount > 0,
        hasKnowledge: selectedBot.readiness?.knowledge_ready ?? activeKnowledgeCount > 0,
        t,
      })
    : [];
  const channelByName = (name: BotChannel["channel"]) => channels.find((channel) => channel.channel === name);

  const showUnsavedDialog = navigationBlocked && !knowledgeDraftDirty;
  const saveErrorNotice = saveError ? <StatusNotice data-testid="agent-save-error" tone="danger" title={getApiErrorMessage(saveError)} /> : null;

  return (
    <CrmWorkspacePage
      edgeToEdge
      className={selectedBot ? "px-4 pt-5 pb-24 sm:px-6 sm:pt-6 lg:pb-6" : "px-4 py-6 sm:px-6"}
      heightClassName={selectedBot ? "h-auto min-h-0" : "h-auto min-h-[calc(100dvh-var(--app-header-height)-5.5rem-env(safe-area-inset-bottom))] lg:min-h-[calc(100dvh-var(--app-header-height))]"}
      maxWidthClassName="max-w-[1520px]"
      testId="ai-agents-workspace-ready"
    >
      <div className={selectedBot ? "min-w-0" : "grid min-w-0 flex-1 place-items-center"}>

        {selectedBot ? (
          <AIAgentEditorShell
            bot={selectedBot}
            activeSection={activeSection}
            canManage={canManage}
            dirty={dirty}
            hasUserEdits={hasUserEdits}
            profileExists={Boolean(selectedProfile)}
            navigation={navigation}
            previewOpen={showPreview}
            onOpenPreview={() => setPreviewOpen(!previewOpen)}
            preview={selectedBot.scenario !== "crm" && activeSection !== "test" ? <AgentPreviewPanel key={selectedBot.id} open={showPreview} onClose={() => setPreviewOpen(false)}>
              <TestAndLaunchSection bot={selectedBot} dirty={dirty || isSaving} canTest={canManage && canSuggest} fillHeight />
            </AgentPreviewPanel> : undefined}
            saveDisabled={!botDraft.name.trim()}
            isSaving={isSaving}
            saveState={saveState}
            saveError={showUnsavedDialog ? undefined : saveErrorNotice}
            onSectionChange={onNavigateSection}
            onReset={onReset}
            onSave={onSave}
            showFooter={hasUserEdits || ["profile", "instructions", "advanced", "actions"].includes(activeSection) || (selectedBot.scenario === "crm" && activeSection === "knowledge")}
            afterFooter={activeSection === "advanced" ? deleteControl : undefined}
          >
            {selectedBot.scenario === "inbox" && ["overview", "actions", "instructions", "knowledge"].includes(activeSection) &&
              <AgentBookingNotice form={profileForm} draft={botDraft} items={knowledgeItems}
                section={activeSection} navigate={onNavigateSection} />}
            {mutationError ? <ErrorState error={mutationError} message={getApiErrorMessage(mutationError)} /> : null}
            {activeSection === "channels" && !canViewChannels ? (
              <ErrorState message={t("aiAgents.channelsPermissionDenied")} />
            ) : sectionLoading ? (
              <LoadingState initial />
            ) : sectionError ? (
              <ErrorState
                error={sectionError} message={getApiErrorMessage(sectionError)}
                action={<Button type="button" variant="secondary" onClick={onRetrySection}>{t("common.retry")}</Button>}
              />
            ) : activeSection === "overview" ? (
              <CustomerAgentOverview key={selectedBot.id} bot={selectedBot} onboardingSteps={onboardingSteps} channels={channels}
                canManage={canManage} canViewChannels={canViewChannels} canManageChannels={canManageChannels} dirty={dirty || isSaving}
                onNavigateSection={onNavigateSection}
                bookingAllowed={Array.isArray(selectedProfile?.allowed_tools_json?.tools) && selectedProfile.allowed_tools_json.tools.includes("create_appointment")} />
            ) : activeSection === "instructions" ? (
              <InstructionsSection key={selectedBot.id} botId={selectedBot.id} scenario={selectedBot.scenario} botDraft={botDraft} setBotDraft={setBotDraft} form={profileForm} setForm={setProfileForm} canManage={canManage} />
            ) : activeSection === "advanced" ? (
              <ModelsSection draft={botDraft} setDraft={setBotDraft} canManage={canManage} readiness={selectedBot.readiness} />
            ) : activeSection === "profile" ? (
              <ProfileManagerSection
                scenario={selectedBot.scenario}
                botDraft={botDraft}
                setBotDraft={setBotDraft}
                form={profileForm}
                setForm={setProfileForm}
                canManage={canManage}
                readiness={selectedBot.readiness}
              />
            ) : activeSection === "channels" ? (
              <ChannelManagerSection
                key={selectedBot.id}
                businessId={businessId}
                bot={selectedBot}
                canManage={canManageChannels}
                channelByName={channelByName}
                addChannel={addChannel}
                toggleChannel={toggleChannel}
              />
            ) : activeSection === "knowledge" ? (
              <>{selectedBot.scenario === "crm" && <CRMAgentSettings section="sources" form={profileForm} setForm={setProfileForm} canManage={canManage} />}
                {selectedBot.scenario === "inbox" && <AgentManagementData botId={selectedBot.id} businessId={businessId}
                  canManage={canManage} enabled={botDraft.settings_json.use_management_data !== false}
                  onChange={enabled => setBotDraft(current => ({ ...current, settings_json: { ...current.settings_json, use_management_data: enabled } }))} />}
                <KnowledgeSection key={selectedBot.id} agentId={selectedBot.id} businessId={businessId} items={knowledgeItems} canManage={canManage} customerAgent={selectedBot.scenario === "inbox"}
                sourceEnabled={selectedBot.scenario !== "crm" || !Array.isArray(selectedProfile?.rules_json?.sources) || selectedProfile.rules_json.sources.includes("knowledge")}
                onDirtyChange={onKnowledgeDirtyChange} navigationBlocked={navigationBlocked && knowledgeDraftDirty}
                onCancelNavigation={onCloseNavigationGuard} onDiscardNavigation={onDiscardKnowledgeNavigation} /></>
            ) : activeSection === "work" || activeSection === "analytics" ? (
              <CRMAgentRuntime key={`${selectedBot.id}-${activeSection}`} bot={selectedBot} section={activeSection} dirty={dirty} />
            ) : activeSection === "actions" && selectedBot.scenario === "crm" ? (
              <CRMAgentSettings section="actions" form={profileForm} setForm={setProfileForm} canManage={canManage} />
            ) : activeSection === "actions" ? (
              <AgentActionsSection
                legacyChannelActions={selectedBot.readiness?.legacy_channel_actions ?? channels.some(channel => Boolean(channel.config_json?.auto_crm_pipeline))}
                botDraft={botDraft}
                setBotDraft={setBotDraft}
                form={profileForm}
                setForm={setProfileForm}
                canManage={canManage}
              />
            ) : (
              <TestAndLaunchSection
                bot={selectedBot}
                dirty={dirty}
                canTest={canManage && canSuggest}
              />
            )}
          </AIAgentEditorShell>
        ) : (
            <div className="min-w-0 w-full space-y-3">
              {mutationError ? <ErrorState error={mutationError} message={getApiErrorMessage(mutationError)} /> : null}
              <EmptyAgentsState canManage={canCreate} onCreate={onOpenCreate} />
            </div>
        )}
      </div>

      <CreateAgentModal
        open={createOpen}
        canManage={canCreate}
        error={createError}
        name={newAgentName}
        onNameChange={onSetNewAgentName}
        onClose={onCloseCreate}
        onSubmit={onCreateAgent}
        isCreating={createAgentPending}
      />
      <UnsavedAgentChangesModal
        open={showUnsavedDialog}
        isSaving={isSaving}
        saveError={showUnsavedDialog ? saveErrorNotice : undefined}
        onClose={onCloseNavigationGuard}
        onDiscard={onDiscardAndContinue}
        onSave={onSaveAndContinue}
      />
    </CrmWorkspacePage>
  );
}
