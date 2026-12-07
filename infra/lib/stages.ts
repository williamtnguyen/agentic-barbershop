/**
 * The two stacks, named for the Square environment they use. One per AWS account: both read
 * the same settings path. The live shop runs prod in the beta account for now (docs/AWS.md).
 */
export interface StageConfig {
  readonly name: "beta" | "prod";
  /** Which Square environment the agent service talks to. */
  readonly squareEnvironment: "sandbox" | "production";
}

export const STAGES: Record<StageConfig["name"], StageConfig> = {
  beta: { name: "beta", squareEnvironment: "sandbox" },
  prod: { name: "prod", squareEnvironment: "production" },
};

/** SSM Parameter Store path for app settings and secrets, the same in every account. */
export const SETTINGS_PARAMETER_PATH = "/agentic-barbershop";

export function stageFrom(value: unknown): StageConfig {
  if (value === "beta" || value === "prod") return STAGES[value];
  throw new Error('Pass the stage to deploy: -c stage=beta or -c stage=prod');
}
