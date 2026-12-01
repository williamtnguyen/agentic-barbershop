import * as path from "node:path";
import { App } from "aws-cdk-lib";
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

new ShopStack(app, `Shop-${stage.name}`, {
  env,
  stage,
  apiBundle: app.node.tryGetContext("apiBundle") ?? path.join(root, "build/api"),
  webDist: app.node.tryGetContext("webDist") ?? path.join(root, "../apps/web/dist"),
  buildDir: path.join(root, "build"),
});

new GithubDeployStack(app, "GithubDeploy", {
  env,
  stage,
  repo: app.node.tryGetContext("githubRepo"),
});
