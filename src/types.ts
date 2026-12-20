// JSON shapes shared by the API, the database layer and the AI coach (snake_case on the wire).

export type Status = "DRAFT" | "LOCKED" | "PENDING_REVIEW" | "COMPLETED";
export const STATUSES: Status[] = ["DRAFT", "LOCKED", "PENDING_REVIEW", "COMPLETED"];

export type ImpactType = "hat" | "haircut" | "tattoo";

export const CATEGORIES = ["career", "finance", "product", "personal", "health", "relationships", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

export function normalizeCategory(raw: unknown): Category {
  const lower = String(raw ?? "").trim().toLowerCase();
  return (CATEGORIES as readonly string[]).includes(lower) ? (lower as Category) : "other";
}

export interface CustomQuestion {
  question: string;
  answer: string;
}

export interface Phase1 {
  decision_statement: string;
  options_considered: string[];
  chosen_option: string;
  reasoning_and_evidence: string;
  assumptions: string[];
  success_criteria: string;
  downside_or_regret_check: string;
  custom_questions: CustomQuestion[];
  /** YYYY-MM-DD */
  review_date: string | null;
}

export interface AssumptionCheck {
  assumption: string;
  held: boolean;
  note: string;
}

export interface Phase2 {
  actual_outcome: string;
  assumption_audit: AssumptionCheck[];
  blind_spots: string;
  process_improvements: string;
  would_decide_again: boolean;
  would_decide_again_note: string;
}

export interface Triage {
  impact_type: ImpactType;
  impact_reason: string;
  category: Category;
  false_binary: boolean;
  third_option_suggestion: string;
  advice: string;
  prompt_version: string;
}

export interface ChallengeQuestion {
  question: string;
  why_it_matters: string;
  targets: string;
}

export interface Challenge {
  questions: ChallengeQuestion[];
  prompt_version: string;
}

export interface Audit {
  process_quality: string;
  outcome_quality: string;
  quadrant: string;
  process_assessment: string;
  luck_assessment: string;
  resulting_flag: string;
  resulting_explanation: string;
  key_lessons: string[];
  wisdom_rule: string;
  wisdom_category: Category;
  prompt_version: string;
}

export interface Decision {
  id: string;
  title: string;
  description: string;
  category: string | null;
  impact_type: ImpactType | null;
  status: Status;
  is_private: boolean;
  created_at: string;
  updated_at: string;
  locked_at: string | null;
  review_date: string | null;
  completed_at: string | null;
  phase1: Phase1;
  phase2: Phase2 | null;
  triage: Triage | null;
  challenge: Challenge | null;
  audit: Audit | null;
  wisdom_rule: string | null;
  wisdom_category: string | null;
  has_embedding: boolean;
  /** Bumped by every saved draft edit; drafts are saved against the version they started from. */
  version: number;
}

export function emptyPhase1(statement = ""): Phase1 {
  return {
    decision_statement: statement,
    options_considered: [],
    chosen_option: "",
    reasoning_and_evidence: "",
    assumptions: [],
    success_criteria: "",
    downside_or_regret_check: "",
    custom_questions: [],
    review_date: null,
  };
}
