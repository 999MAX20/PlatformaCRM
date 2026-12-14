// Generic UI labels must not inherit the pilot industry's vocabulary.
// Industry selectors and safety language are distinct from generic entity names.
const explicitIndustryKeys = new Set(["businessType.dentistry", "businessType.medical"]);
for (const field of ["name", "role_description", "system_prompt"]) {
  explicitIndustryKeys.add(`aiAgents.templates.clinic.${field}`);
}
const medicalModuleKeys = new Set(["medical.fullName", "medical.create", "medical.clinical.verifyFirst", "medical.tooth.title", "medical.tooth.orientation", "medical.participation.invite", "medical.participation.doctor", "medical.participation.workDirectionHint",
  "medical.fields.clinicName", "medical.fields.clinicLegalName", "medical.fields.clinicTaxId",
  "medical.fields.clinicAddress", "medical.fields.clinicPhone", "medical.fields.doctorName",
  "medical.credentials.clinic", "medical.credentials.license", "medical.credentials.specialty",
  "medical.credentials.position", "medical.credentials.qualification", "medical.credentials.internal"]);
medicalModuleKeys.add("medical.pageAdministration");
medicalModuleKeys.add("medical.formy.bookingHelp");
for (const key of ["form057", "form058Guide", "form058Source", "form058Draft", "form058Ready", "form058Missing", "openPatientDocuments", "previsitProfile"]) {
  medicalModuleKeys.add(`medical.formy.${key}`);
}
medicalModuleKeys.add("medical.pagePatientData");
for (const key of ["enterData", "waitForProfile", "waitForIdentity", "waitForClinician", "profileNeeded", "identityNeeded", "recordNeeded", "readyToStart", "patientReady"]) {
  medicalModuleKeys.add(`medical.preparation.${key}`);
}
// PatientPage and VisitPage render only in the dental workspace.
for (const key of [
  "cardAfterVerification", "cardHint", "checkProfile", "doctor", "examRestricted", "examSearch",
  "fixProfile", "needExam", "nextPlan", "noChart", "noExamsHint", "notAttended", "openPatient", "openProfile",
  "othersDocs", "patientActions", "patientBalance", "patientCRM", "patientData", "patientDocs", "patientSections",
  "patientTasks", "personal", "profileTitle", "role.patient", "side", "teeth", "toDocuments", "toOverview",
  "toPeople", "toVisits", "waitDoctor",
]) {
  medicalModuleKeys.add(`dental.page.${key}`);
}
// Only DentalCalendarHome uses these filters.
medicalModuleKeys.add("calendar.doctorFilter");
medicalModuleKeys.add("calendar.allDoctors");
medicalModuleKeys.add("medical.page.patientCard");
medicalModuleKeys.add("medical.roles.kind.doctor");
medicalModuleKeys.add("medical.roles.resource.medical_patients");
for (const key of ["grant", "grantHelp", "search", "noDoctors", "chartRequirement"]) {
  medicalModuleKeys.add(`medical.colleagues.${key}`);
}
medicalModuleKeys.add("medical.templates.draftStatus");
medicalModuleKeys.add("medical.templates.common");
// Patient and visit fields are confined to informed consent and the medical editor.
for (const key of ["fields.patientPhone", "fields.carePlan", "editor.sample.booking",
  "editor.sample.orthodontics.finding",
  "catalog.consentHint", "documents.consentAdvice", "documents.consentReview"]) {
  medicalModuleKeys.add(`medical.${key}`);
}
// Only the medical template editor renders these source names and fictional examples.
for (const key of ["missingName", "sourcePatient", "sourceClinic", "sample.clinic", "sample.specialty",
  "sample.position", "sample.anamnesis", "sample.contraindications"]) {
  medicalModuleKeys.add(`medical.editor.${key}`);
}
for (const key of ["archiveEmpty", "activeClinicEmpty", "group.clinical", "name.history_adult", "name.dental_form_058",
  "reference.dental_form_058", "reference.dental_form_057", "section.questions", "section.decision", "section.comments",
  "recordPatient", "recordExam", "recordRoute", "section.experience", "libraryHelp", "readHelp", "createCommon", "viewOnly"]) {
  medicalModuleKeys.add(`medical.catalog.${key}`);
}
for (const key of ["help", "implantation", "prosthetics", "section.patientDecision"]) {
  medicalModuleKeys.add(`medical.templateStarters.${key}`);
}
medicalModuleKeys.add("medical.plan.steps");
medicalModuleKeys.add("medical.overview.clinician");
medicalModuleKeys.add("medical.search.title");
medicalModuleKeys.add("medical.search.empty");
medicalModuleKeys.add("medical.registration.title");
medicalModuleKeys.add("medical.registration.create");
medicalModuleKeys.add("medical.booking.contactRole.patient");
medicalModuleKeys.add("medical.booking.patientStatus");
medicalModuleKeys.add("medical.booking.secondValidation");
medicalModuleKeys.add("medical.booking.saveReminder");
for (const key of ["forPatient", "profileFailed", "aboutPatient", "createPatient", "recent", "change",
  "changePrompt", "byPatient", "account", "pick", "noAccount", "noMatches", "patientTasks", "lookup", "clearDetails"]) {
  medicalModuleKeys.add(`medical.booking.surface.${key}`);
}
for (const key of ["patientDocuments", "choosePatientForDocuments", "patientDocumentsUnavailable", "printChart", "reconciliation"]) {
  medicalModuleKeys.add(`medical.booking.${key}`);
}
for (const key of ["phoneHint", "doctor", "templates", "dentalForm", "relatedPatients", "identityTitle", "registeredPatient", "patientLookup"]) {
  medicalModuleKeys.add(`medical.booking.draft.${key}`);
}
medicalModuleKeys.add("medical.booking.draft.childIdentityAccess");
medicalModuleKeys.add("medical.booking.draft.childIdentityRequired");
medicalModuleKeys.add("medical.booking.draft.localIinLookup");
// Clinical result sources and shift hints are specific to the dental appointment dialog.
for (const key of ["schedule.shiftHint", "probe.patient", "probe.clinic", "probe.prepareCard"]) {
  medicalModuleKeys.add(`medical.booking.${key}`);
}
// Doctor assignments and patient plans are scoped to the dental booking dialog.
for (const key of ["team.second", "team.main", "team.choose", "plan.full", "plan.separate"]) {
  medicalModuleKeys.add(`medical.booking.${key}`);
}
for (const key of ["choose", "pick", "forPatient", "other", "chart"]) {
  medicalModuleKeys.add(`medical.booking.docs.${key}`);
}
medicalModuleKeys.add("medical.documents.patientSection");
medicalModuleKeys.add("medical.registry.search");
medicalModuleKeys.add("medical.registry.form057UnverifiedVisits");
medicalModuleKeys.add("medical.form057OrthoCompletion.anomaly.dental_arches");
medicalModuleKeys.add("medical.form057Prosthetics.residence.local");
medicalModuleKeys.add("medical.form057Prosthetics.residence.out_of_town");
medicalModuleKeys.add("medical.form057Prosthetics.review");
medicalModuleKeys.add("medical.form058.child.group.dental");
medicalModuleKeys.add("medical.form058.child.field.dental_arch_shape");
medicalModuleKeys.add("medical.form058.child.field.dental_followup_group");
medicalModuleKeys.add("medical.form058.child.field.health_group");
medicalModuleKeys.add("medical.documents.clinicSection");
medicalModuleKeys.add("medical.documents.reviewed");
medicalModuleKeys.add("medical.documents.reviewConfirmed");
medicalModuleKeys.add("medical.assistants.saved");
medicalModuleKeys.add("medical.assistants.waitingEncounter");
medicalModuleKeys.add("medical.assistants.noApprovedSource");
medicalModuleKeys.add("medical.reception.notBooking");
medicalModuleKeys.add("medical.reception.onsite");
medicalModuleKeys.add("medical.reception.state.booked");
medicalModuleKeys.add("medical.reception.state.declined");
medicalModuleKeys.add("medical.rules.role.primary_clinician");
medicalModuleKeys.add("medical.rules.role.patient_or_representative");
medicalModuleKeys.add("medical.signing.synthetic");
for (const key of ["state.invited", "state.pending", "state.signed", "invite", "patientLink"]) {
  medicalModuleKeys.add(`medical.egov.${key}`);
}
medicalModuleKeys.add("medical.issue.corrected");
medicalModuleKeys.add("medical.issue.codeHint");
medicalModuleKeys.add("medical.issue.unavailable");
medicalModuleKeys.add("medical.issue.patient");
medicalModuleKeys.add("medical.history.accessRequired");
medicalModuleKeys.add("visitCalculation.consent");
medicalModuleKeys.add("medical.reception.notice.new");
medicalModuleKeys.add("medical.reception.notice.new.onsite");
medicalModuleKeys.add("medical.reception.notice.changed");
medicalModuleKeys.add("medical.reception.notice.escalated");
for (const key of ["add", "queue", "empty", "emptyOpenings", "anyDoctor", "awaiting", "contactMethod", "patientAgreed", "closeEntry"]) {
  medicalModuleKeys.add(`dental.waitlist.${key}`);
}
medicalModuleKeys.add("procurement.prompt.body");
medicalModuleKeys.add("settings.dentalAccess.help.clients");
medicalModuleKeys.add("settings.table.filter.doctor");
medicalModuleKeys.add("settings.table.position.doctor");
medicalModuleKeys.add("settings.table.group.clinic");
// These rows and invitation hints are exclusive to the dental staff editor.
medicalModuleKeys.add("settings.table.group.medical_patients");
medicalModuleKeys.add("settings.table.accountingArea");
for (const permission of [
  "cash_accounting_reports.view",
  "medical_patients.view", "medical_patients.create", "medical_patients.update", "medical_patients.approve",
  "medical_records.view", "medical_documents.issue", "medical_documents.print_ready",
]) {
  medicalModuleKeys.add(`settings.table.permission.${permission}`);
}
medicalModuleKeys.add("settings.dentalAccess.help.conversations");
medicalModuleKeys.add("settings.employeeMatrix.documents");
medicalModuleKeys.add("settings.employeeMatrix.ownerAccess");
for (const action of ["view", "create", "update", "delete"]) {
  medicalModuleKeys.add(`settings.employeeMatrix.action.clients.${action}`);
}
for (const resource of ["clinic_schedule", "clinic_services", "clinic_messages"]) {
  medicalModuleKeys.add(`settings.dentalAccess.${resource}`);
  medicalModuleKeys.add(`permissions.resource.${resource}`);
}
const industryEntity = /(?:^|[^\p{L}])(?:клиник[\p{L}]*|пациент[\p{L}]*|врач[\p{L}]*|кресл[\p{L}]*|стоматолог[\p{L}]*|емхана[\p{L}]*|дәрігер[\p{L}]*|орындық[\p{L}]*|clinics?|patients?|doctors?|dentists?|dentistry|dental|chairs?)(?=$|[^\p{L}])/iu;

export function industryTermViolations(entries) {
  return entries
    .filter(([key, value]) => !explicitIndustryKeys.has(key) && !medicalModuleKeys.has(key) && industryEntity.test(value))
    .map(([key]) => key);
}
