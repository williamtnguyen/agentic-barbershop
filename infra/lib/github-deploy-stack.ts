import { Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import type { StageConfig } from "./stages";

const GITHUB_OIDC = "token.actions.githubusercontent.com";

export interface GithubDeployStackProps extends StackProps {
  readonly stage: StageConfig;
  /**
   * The GitHub repository allowed to deploy, as it appears in the OIDC token's subject.
   * Repositories created after July 15, 2026 get GitHub's immutable form, with the owner's
   * and repository's numeric IDs: owner@OWNER_ID/repo@REPO_ID (`gh api repos/OWNER/REPO
   * --jq '.owner.id, .id'`). Older ones use plain owner/repo.
   */
  readonly repo: string;
}

/**
 * Lets GitHub Actions deploy to this account without stored keys. GitHub's OIDC token is
 * exchanged for a short-lived role, and only jobs that run in this repo's GitHub
 * environment of the same name (beta or prod) can assume it. The role can only hand off
 * to the CDK bootstrap roles, which do the actual deploying.
 *
 * Deployed once per account by hand: cdk deploy GithubDeploy -c stage=<stage>.
 */
export class GithubDeployStack extends Stack {
  readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: GithubDeployStackProps) {
    super(scope, id, props);

    const provider = new iam.OidcProviderNative(this, "GithubOidc", {
      url: `https://${GITHUB_OIDC}`,
      clientIds: ["sts.amazonaws.com"],
    });

    this.role = new iam.Role(this, "DeployRole", {
      roleName: "github-deploy",
      description: `GitHub Actions deploys from ${props.repo} (${props.stage.name} environment)`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB_OIDC}:aud`]: "sts.amazonaws.com",
          [`${GITHUB_OIDC}:sub`]: `repo:${props.repo}:environment:${props.stage.name}`,
        },
      }),
    });
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
      }),
    );
  }
}
