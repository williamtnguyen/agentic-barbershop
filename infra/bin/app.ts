import * as path from "node:path";
import { App } from "aws-cdk-lib";
import { CertificateStack, domainFrom } from "../lib/domain";
import { GithubDeployStack } from "../lib/github-deploy-stack";
import { ShopStack } from "../lib/shop-stack";
import { stageFrom } from "../lib/stages";

const app = new App();
const stage = stageFrom(app.node.tryGetContext("stage"));
// The account comes from whichever credentials run the deploy (profile or GitHub role).
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? "us-west-2",
};
const root = path.resolve(__dirname, "..");

// Optional: serve the site at the shop's own domain (-c domain=… -c hostedZoneId=…).
const site = domainFrom(app.node.tryGetContext("domain"), app.node.tryGetContext("hostedZoneId"));
const certificate =
  site &&
  new CertificateStack(app, `ShopCertificate-${stage.name}`, {
    env: { account: env.account, region: "us-east-1" },
    domain: site,
  }).certificate;

new ShopStack(app, `Shop-${stage.name}`, {
  env,
  stage,
  apiBundle: app.node.tryGetContext("apiBundle") ?? path.join(root, "build/api"),
  webDist: app.node.tryGetContext("webDist") ?? path.join(root, "../apps/web/dist"),
  buildDir: path.join(root, "build"),
  domain: site && certificate && { site, certificate },
  alertEmail: app.node.tryGetContext("alertEmail") || undefined,
});

new GithubDeployStack(app, "GithubDeploy", {
  env,
  stage,
  repo: app.node.tryGetContext("githubRepo"),
});
