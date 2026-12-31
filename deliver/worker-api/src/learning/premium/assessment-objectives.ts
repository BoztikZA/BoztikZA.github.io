/**
 * Public-safe Course 1 assessment sampling metadata.
 * This contains question-to-objective IDs only: never answer keys, prompts or explanations.
 * Keep aligned with the approved private assessment blueprint (version 2.6.0).
 */
export const COURSE1_ASSESSMENT_OBJECTIVES = [
  { id: "m01-authority-law-scope", module: "m01", questionIds: ["q01", "q02", "q05", "q49", "q53"] },
  { id: "m01-scope-documentation", module: "m01", questionIds: ["q01", "q03", "q04", "q05", "q49", "q53"] },
  { id: "m01-assessment-phases-evidence", module: "m01", questionIds: ["q08", "q09", "q10", "q11", "q12", "q53"] },
  { id: "m01-isolated-lab", module: "m01", questionIds: ["q06", "q07", "q54"] },
  { id: "m02-network-reachability", module: "m02", questionIds: ["q13", "q14", "q18", "q21", "q24", "q50", "q55"] },
  { id: "m02-bounded-discovery", module: "m02", questionIds: ["q15", "q16", "q17", "q23", "q55"] },
  { id: "m02-attack-surface-inventory", module: "m02", questionIds: ["q19", "q20", "q21", "q22", "q24", "q50", "q56"] },
  { id: "m03-owasp-taxonomy", module: "m03", questionIds: ["q25", "q26", "q27", "q32", "q35", "q51", "q57"] },
  { id: "m03-recognise-web-weakness-signals", module: "m03", questionIds: ["q27", "q28", "q30", "q31", "q58"] },
  { id: "m03-authorised-session-testing", module: "m03", questionIds: ["q29", "q30", "q31", "q32", "q33", "q34", "q35", "q36", "q51", "q57", "q58"] },
  { id: "m04-findings-and-remediation", module: "m04", questionIds: ["q37", "q38", "q40", "q44", "q48", "q60"] },
  { id: "m04-cvss-and-prioritisation", module: "m04", questionIds: ["q39", "q40", "q41", "q47", "q52", "q59"] },
  { id: "m04-defender-visibility", module: "m04", questionIds: ["q42", "q43", "q45", "q46"] },
  { id: "m04-portfolio-report", module: "m04", questionIds: ["q37", "q38", "q39", "q40", "q44", "q47", "q48", "q52", "q59", "q60"] },
] as const;

export type AssessmentObjective = typeof COURSE1_ASSESSMENT_OBJECTIVES[number];
