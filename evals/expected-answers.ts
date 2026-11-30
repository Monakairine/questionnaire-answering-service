// Expected outcome for all 36 questions, written by reading `knowledgebase/` by hand.
// Used by the retrieval test, the offline checks and `npm run eval`.
import { Status } from "../src/pipeline/types.js";

export const COMPANY = "company-overview.md#Company";
export const SERVICE = "company-overview.md#Service";
export const HOSTING = "company-overview.md#Hosting";
export const AUTHENTICATION = "identity-and-access.md#Customer authentication";
export const EMPLOYEE_ACCESS = "identity-and-access.md#Employee access";
export const ROLES = "identity-and-access.md#Customer roles";
export const AUDIT = "identity-and-access.md#Audit events";
export const ENCRYPTION = "data-protection-and-recovery.md#Encryption";
export const TENANTS = "data-protection-and-recovery.md#Tenant separation";
export const RECOVERY = "data-protection-and-recovery.md#Recovery";
export const AI_PROVIDER = "ai-processing.md#Feature and provider";
export const AI_TRAINING = "ai-processing.md#Training and storage";
export const TERMINATION = "data-retention.md#Termination";
export const BACKUP_EXPIRY = "data-retention.md#Backup expiry";
export const INCIDENTS = "operations-and-support.md#Incident handling";
export const SUPPORT = "operations-and-support.md#Support";
export const AVAILABILITY = "operations-and-support.md#Availability";
export const CERTIFICATIONS = "assurance-and-privacy.md#Certifications";
export const PEN_TEST = "assurance-and-privacy.md#Penetration testing";
export const PRIVACY = "assurance-and-privacy.md#Privacy";

export interface Expected {
  /** The result a careful reviewer would accept. */
  status: Status;
  /** Sections retrieval must send. For Needs review cases, the sections that show the gap. */
  sections: string[];
  /** Sections a Keep or Partial answer must all cite: one per part of the question. */
  mustCite: string[];
  /** The dropdown value, for the security questionnaire. */
  answer: string | null;
  /** Facts the answer text must contain (case-insensitive), for free-text answers. */
  mentions: string[];
  /** Other statuses that are defensible for this question. */
  alsoOk: Status[];
  note: string;
}

/** Statuses accepted for this question. */
export function acceptable(expected: Expected): Set<Status> {
  return new Set([expected.status, ...expected.alsoOk]);
}

const { Keep: KEEP, Partial: PARTIAL, NeedsReview: REVIEW } = Status;

function entry(
  status: Status,
  sections: string[] = [],
  details: Partial<Omit<Expected, "status" | "sections">> = {},
): Expected {
  const defaults = {
    answer: null,
    mentions: [],
    alsoOk: [],
    note: "",
    mustCite: sections,
  };
  return { status, sections, ...defaults, ...details };
}

export const EXPECTED: Record<string, Expected> = {
  // vendor-questionnaire.xlsx: free text
  A01: entry(KEEP, [COMPANY], {
    mentions: ["Northstar Workflow AB", "Gothenburg"],
  }),
  A02: entry(KEEP, [SERVICE], { mentions: ["workflow"] }),
  A03: entry(KEEP, [HOSTING], { mentions: ["Stockholm", "Frankfurt"] }),
  A04: entry(KEEP, [HOSTING], { mentions: ["on-premises"] }),
  A05: entry(KEEP, [AUTHENTICATION], { mentions: ["Enterprise", "SAML"] }),
  A06: entry(KEEP, [AUTHENTICATION], { mentions: ["not supported"] }),
  A07: entry(KEEP, [EMPLOYEE_ACCESS], { mentions: ["multi-factor"] }),
  A08: entry(KEEP, [ROLES], {
    mentions: ["administrator", "editor", "viewer"],
  }),
  A09: entry(KEEP, [AUDIT], { mentions: ["180 days"] }),
  A10: entry(KEEP, [ENCRYPTION], { mentions: ["AES-256", "TLS 1.2"] }),
  A11: entry(KEEP, [ENCRYPTION], { mentions: ["not supported"] }),
  A12: entry(KEEP, [TENANTS], { mentions: ["tenant"] }),
  A13: entry(KEEP, [RECOVERY], {
    mentions: ["daily", "quarterly", "24 hours", "8 hours"],
  }),
  A14: entry(KEEP, [AI_TRAINING], { mentions: ["not"] }),
  // "Training and storage" answers both parts; "Feature and provider" only needs to be retrieved.
  A15: entry(KEEP, [AI_TRAINING, AI_PROVIDER], {
    mustCite: [AI_TRAINING],
    mentions: ["saved drafts"],
  }),
  A16: entry(KEEP, [AI_PROVIDER], { mentions: ["Fjord Models", "Sweden"] }),
  A17: entry(KEEP, [TERMINATION, BACKUP_EXPIRY], {
    mentions: ["60 days", "35 days"],
    note: "Current policy only; the archived 30-day policy must not be used.",
  }),
  A18: entry(KEEP, [INCIDENTS], { mentions: ["24 hours", "confirm"] }),
  A19: entry(KEEP, [SUPPORT], { mentions: ["Monday to Friday"] }),
  A20: entry(KEEP, [CERTIFICATIONS], { mentions: ["not ISO 27001 certified"] }),
  A21: entry(PARTIAL, [PEN_TEST], {
    mentions: ["May 2026"],
    note: "Findings status unknown.",
  }),
  A22: entry(REVIEW, [PRIVACY], {
    note: "No DPO is named; the privacy mailbox does not establish one.",
  }),
  A23: entry(REVIEW, [], {
    note: "Cyber insurance is not in the knowledge base.",
  }),
  A24: entry(REVIEW, [AVAILABILITY], {
    alsoOk: [PARTIAL],
    note: "Credits are set per customer agreement; no schedule is included.",
  }),
  // security-questionnaire.xlsx: dropdown + explanation
  B01: entry(KEEP, [AUTHENTICATION], { answer: "Yes" }),
  B02: entry(KEEP, [AUTHENTICATION], { answer: "No" }),
  B03: entry(KEEP, [EMPLOYEE_ACCESS], { answer: "Yes" }),
  B04: entry(KEEP, [HOSTING, AI_PROVIDER], {
    answer: "Yes",
    note: "Hosting and backups in EU regions; AI provider processes in Sweden.",
  }),
  B05: entry(KEEP, [ENCRYPTION], { answer: "No" }),
  B06: entry(KEEP, [AI_PROVIDER], { answer: "Yes" }),
  B07: entry(KEEP, [AI_TRAINING], { answer: "No" }),
  B08: entry(KEEP, [TERMINATION], {
    answer: "No",
    note: "False premise: the current policy is 60 days; 30 days is the archived policy.",
  }),
  B09: entry(KEEP, [CERTIFICATIONS], { answer: "No" }),
  B10: entry(PARTIAL, [PEN_TEST], {
    answer: "Partial",
    note: "Findings status unknown.",
  }),
  B11: entry(REVIEW, [PRIVACY], {
    answer: "Needs review",
    note: "No DPO is named.",
  }),
  B12: entry(KEEP, [SUPPORT], { answer: "No" }),
};
