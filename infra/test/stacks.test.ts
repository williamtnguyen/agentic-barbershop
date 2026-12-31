import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync } from "node:zlib";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { CertificateStack, domainFrom } from "../lib/domain";
import { GithubDeployStack } from "../lib/github-deploy-stack";
import { APP_PAGES_CODE, MODEL_CALL_LIMITS, ShopStack } from "../lib/shop-stack";
import { STAGES, stageFrom } from "../lib/stages";

const env = { account: "111111111111", region: "us-west-2" };
let apiBundle: string;
let webDist: string;
let buildDir: string;

beforeAll(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "infra-test-"));
  apiBundle = path.join(dir, "api");
  webDist = path.join(dir, "web");
  fs.mkdirSync(path.join(apiBundle, "agent_service"), { recursive: true });
  fs.writeFileSync(path.join(apiBundle, "agent_service", "aws_lambda.py"), "handler = None\n");
  fs.mkdirSync(path.join(webDist, "mediapipe", "1.2.3"), { recursive: true });
  fs.writeFileSync(path.join(webDist, "index.html"), "<!doctype html>");
  fs.writeFileSync(path.join(webDist, "mediapipe", "1.2.3", "vision_wasm_internal.js"), "engine();");
  fs.writeFileSync(path.join(webDist, "mediapipe", "1.2.3", "vision_wasm_internal.wasm"), "\0asm".repeat(1000));
  fs.mkdirSync(path.join(webDist, "models", "0123456789ab"), { recursive: true });
  fs.writeFileSync(path.join(webDist, "models", "0123456789ab", "face_landmarker.task"), "model");
  buildDir = path.join(dir, "build");
});

function shop(stage: "beta" | "prod", alertEmail?: string) {
  const app = new App();
  const props = { env, stage: STAGES[stage], apiBundle, webDist, buildDir, alertEmail };
  return Template.fromStack(new ShopStack(app, `Shop-${stage}`, props));
}

describe("ShopStack", () => {
  it("pauses AI features and emails when AI calls run away", () => {
    const template = shop("prod", "owner@example.com");
    for (const [name, period, limit] of [
      ["Shop-prod-ModelCallsPerHour", 3600, MODEL_CALL_LIMITS.perHour],
      ["Shop-prod-ModelCallsPerDay", 86400, MODEL_CALL_LIMITS.perDay],
    ] as const) {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: name,
        Namespace: "Shop",
        MetricName: "ModelCalls",
        Statistic: "Sum",
        Period: period,
        Threshold: limit,
        TreatMissingData: "notBreaching",
        // Email, then the function that sets AI_PAUSED.
        AlarmActions: [Match.objectLike({ Ref: Match.stringLikeRegexp("Alerts") }), Match.anyValue()],
      });
    }
    template.hasResourceProperties("AWS::SNS::Subscription", { Protocol: "email", Endpoint: "owner@example.com" });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "agent_service.aws_lambda.pause_ai_handler",
      Environment: { Variables: Match.objectLike({ API_FUNCTION_NAME: Match.anyValue() }) },
    });
    // It can write only the pause switch, and change only the API function.
    const pauseSwitch = Match.arrayWith([Match.stringLikeRegexp(":parameter/agentic-barbershop/AI_PAUSED$")]);
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: "ssm:PutParameter", Resource: { "Fn::Join": ["", pauseSwitch] } }),
          Match.objectLike({
            Action: "lambda:UpdateFunctionConfiguration",
            Resource: { "Fn::GetAtt": [Match.stringLikeRegexp("^Api"), "Arn"] },
          }),
        ]),
      },
    });
  });

  it("emails when the API crashes or reminders, the leaderboard or reply forwarding fail", () => {
    const template = shop("prod", "owner@example.com");
    for (const name of ["ApiCrashes", "RemindersFailed", "LeaderboardFailed", "ReplyForwardingFailed"]) {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: `Shop-prod-${name}`,
        MetricName: "Errors",
        Namespace: "AWS/Lambda",
        AlarmActions: [Match.objectLike({ Ref: Match.stringLikeRegexp("Alerts") })],
      });
    }
  });

  it("subscribes no email without an address", () => {
    shop("prod").resourceCountIs("AWS::SNS::Subscription", 1); // the inbound texts function only
  });

  it("serves the web app for its page paths, and files as they are", () => {
    const handler = new Function(`${APP_PAGES_CODE}; return handler;`)() as (event: { request: { uri: string } }) => {
      uri: string;
    };
    const served = (uri: string) => handler({ request: { uri } }).uri;
    expect(served("/")).toBe("/index.html");
    expect(served("/admin")).toBe("/index.html");
    expect(served("/chat/")).toBe("/index.html");
    expect(served("/consult")).toBe("/index.html");
    expect(served("/privacy.html")).toBe("/privacy.html");
    expect(served("/assets/index-abc123.js")).toBe("/assets/index-abc123.js");
    expect(served("/mediapipe/1.2.3/vision_wasm_internal.wasm")).toBe("/mediapipe/1.2.3/vision_wasm_internal.wasm");

    const template = shop("prod");
    template.hasResourceProperties("AWS::CloudFront::Function", {
      FunctionConfig: Match.objectLike({ Runtime: "cloudfront-js-2.0" }),
    });
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          FunctionAssociations: [Match.objectLike({ EventType: "viewer-request" })],
        }),
        // The API's behavior has no rewrite: its 404s stay its own.
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({ PathPattern: "/api/*", FunctionAssociations: Match.absent() }),
        ]),
      }),
    });
  });

  it("runs the agent service on arm64 Python with settings from Parameter Store", () => {
    shop("beta").hasResourceProperties("AWS::Lambda::Function", {
      Runtime: "python3.13",
      Architectures: ["arm64"],
      Handler: "agent_service.aws_lambda.handler",
      Timeout: 29,
      Environment: {
        Variables: {
          SETTINGS_PARAMETER_PATH: "/agentic-barbershop",
          SQUARE_MODE: "live",
          SQUARE_ENVIRONMENT: "sandbox",
          MODEL_PROVIDER: "bedrock",
        },
      },
    });
  });

  it("points prod at Square production", () => {
    shop("prod").hasResourceProperties("AWS::Lambda::Function", {
      Environment: { Variables: Match.objectLike({ SQUARE_ENVIRONMENT: "production" }) },
    });
  });

  it("lets the API read its parameters and call Claude, nothing broader", () => {
    const statements = Object.values(shop("beta").findResources("AWS::IAM::Policy")).flatMap(
      (policy) => policy.Properties.PolicyDocument.Statement,
    );
    const ssm = statements.find((s) => s.Action === "ssm:GetParametersByPath");
    expect(JSON.stringify(ssm.Resource)).toContain("parameter/agentic-barbershop");
    const bedrock = statements.find((s) => JSON.stringify(s.Action).includes("bedrock:InvokeModel"));
    expect(bedrock.Resource).toContain("arn:aws:bedrock:*::foundation-model/anthropic.*");
  });

  it("forwards texts to the shop number from an SNS topic AWS can publish to", () => {
    const template = shop("beta");
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "agent_service.aws_lambda.inbound_text_handler",
      Environment: { Variables: Match.objectLike({ TEXTING_MODE: "aws", LAMBDA_ROLE: "texts" }) },
    });
    template.hasResourceProperties("AWS::SNS::Subscription", { Protocol: "lambda" });
    template.hasResourceProperties("AWS::SNS::TopicPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: "sns:Publish", Principal: { Service: "sms-voice.amazonaws.com" } }),
        ]),
      },
    });
    template.hasOutput("InboundTextsTopic", {});
  });

  it("sends texts from the API and the texts functions, from this account's numbers", () => {
    const template = shop("beta");
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const senders = policies.filter((p) =>
      p.Properties.PolicyDocument.Statement.some((s: { Action: unknown }) => s.Action === "sms-voice:SendTextMessage"),
    );
    const roles = JSON.stringify(senders.map((p) => p.Properties.Roles));
    expect(senders).toHaveLength(3);
    for (const fn of ["Api", "Texts", "Reminders"]) expect(roles).toContain(fn);
    expect(JSON.stringify(senders[0].Properties.PolicyDocument)).toContain(":sms-voice:");
  });

  it("runs the reminder function every hour", () => {
    const template = shop("beta");
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "agent_service.aws_lambda.reminder_handler",
    });
    template.hasResourceProperties("AWS::Events::Rule", { ScheduleExpression: "cron(0 * * * ? *)" });
  });

  it("pings the API every five minutes to keep a server warm", () => {
    const template = shop("beta");
    const rules = template.findResources("AWS::Events::Rule", {
      Properties: { ScheduleExpression: "rate(5 minutes)" },
    });
    const targets = Object.values(rules).flatMap((r) => r.Properties.Targets);
    expect(targets).toHaveLength(1);
    expect(JSON.parse(targets[0].Input)).toEqual({ warm: true });
    expect(JSON.stringify(targets[0].Arn)).toContain("Api");
  });

  it("saves the leaderboard's counts daily in a private bucket the API can only read", () => {
    // (The API writes style photos to the same bucket, only under their own prefixes.)
    const template = shop("beta");
    template.hasResourceProperties("AWS::S3::Bucket", {
      BucketEncryption: Match.objectLike({}),
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    template.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Retain" });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "agent_service.aws_lambda.leaderboard_handler",
      Timeout: 600,
      Environment: { Variables: Match.objectLike({ DATA_BUCKET: Match.anyValue() }) },
    });
    template.hasResourceProperties("AWS::Events::Rule", { ScheduleExpression: "cron(17 11 * * ? *)" });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "agent_service.aws_lambda.handler",
      Environment: {
        Variables: Match.objectLike({ DATA_BUCKET: Match.anyValue(), LEADERBOARD_JOB_FUNCTION: Match.anyValue() }),
      },
    });
    const policies = Object.values(template.findResources("AWS::IAM::Policy"));
    const api = policies.find((p) => JSON.stringify(p.Properties.Roles).includes("ApiServiceRole"))!;
    const apiActions = JSON.stringify(
      api.Properties.PolicyDocument.Statement.map((s: { Action: unknown }) => s.Action),
    );
    expect(apiActions).toContain("s3:GetObject");
    // Only the daily job writes the counts: the API writes the photo prefixes and the cuts
    // added by hand, nothing else.
    const writes = api.Properties.PolicyDocument.Statement.filter((st: { Action: unknown }) =>
      JSON.stringify(st.Action).includes("s3:PutObject"),
    );
    expect(writes.length).toBeGreaterThan(0);
    for (const st of writes) {
      const resources = JSON.stringify(st.Resource);
      expect(resources).toMatch(/style-photos\/\*|styles\/\*|leaderboard\/added\.json|instagram\/\*|payments-api\/\*/);
      expect(resources).not.toContain("counts.json");
      expect(resources).not.toContain("leaderboard/*");
      expect(resources).not.toMatch(/"\/\*"/); // never the whole bucket
    }
    expect(apiActions).toContain("lambda:InvokeFunction"); // the admin page's rebuild
  });

  it("throttles the API and routes /api/* to the function", () => {
    const template = shop("beta");
    template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      StageName: "$default",
      DefaultRouteSettings: { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 10 },
    });
    template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "ANY /api/{proxy+}" });
  });

  it("serves the web app privately from S3 and sends /api/* uncached to the API", () => {
    const template = shop("beta");
    template.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }),
    });
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: "index.html",
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: "/api/*",
            CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // CachingDisabled
            AllowedMethods: Match.arrayWith(["POST"]),
          }),
        ]),
      }),
    });
    const distribution = Object.values(template.findResources("AWS::CloudFront::Distribution"))[0];
    expect(distribution.Properties.DistributionConfig.CustomErrorResponses).toBeUndefined();
  });
});

describe("style photos", () => {
  it("serves only /style-photos/* from the data bucket, cached, and lets the API write there alone", () => {
    const template = shop("beta");
    const config = Object.values(template.findResources("AWS::CloudFront::Distribution"))[0].Properties
      .DistributionConfig;
    const photos = config.CacheBehaviors.find((b: { PathPattern: string }) => b.PathPattern === "/style-photos/*");
    expect(photos.CachePolicyId).toBe("658327ea-f89d-4fab-a63d-7e88639e58f6"); // CachingOptimized
    expect(photos.AllowedMethods ?? ["GET", "HEAD"]).toEqual(["GET", "HEAD"]); // the default: read only
    expect(photos.TargetOriginId).not.toBe(config.DefaultCacheBehavior.TargetOriginId);

    const policies = JSON.stringify(template.findResources("AWS::IAM::Policy"));
    expect(policies).toContain("/style-photos/*");
    expect(policies).toContain("/styles/*");
    expect(policies).toContain("/instagram/*");
    expect(policies).toContain("/payments-api/*");
  });

  it("lets a browser PUT a video to the data bucket on a signed link, and nothing else", () => {
    const template = shop("beta");
    const buckets = Object.values(template.findResources("AWS::S3::Bucket")).map((b) => b.Properties);
    const rules = buckets.flatMap((b) => b.CorsConfiguration?.CorsRules ?? []);
    expect(rules).toEqual([
      {
        AllowedMethods: ["PUT"],
        AllowedOrigins: ["*"],
        AllowedHeaders: ["content-type", "cache-control"],
        MaxAge: 3600,
      },
    ]);
  });
});

describe("face-tracking engine", () => {
  it("is uploaded gzipped with a year of caching, apart from the site files", () => {
    const template = shop("beta");
    const deployments = Object.values(template.findResources("Custom::CDKBucketDeployment")).map((r) => r.Properties);
    const site = deployments.find((d) => d.Exclude);
    const engine = deployments.find((d) => d.DestinationBucketKeyPrefix === "mediapipe/");

    expect(site.Exclude).toEqual(["mediapipe/*.wasm", "models/*"]);
    expect(engine.Prune).toBe(false);
    expect(engine.SystemMetadata).toEqual({
      "content-type": "application/wasm",
      "content-encoding": "gzip",
      "cache-control": "public, max-age=31536000, immutable",
    });
  });

  it("uploads the models apart too, with a year of caching (their paths carry their hash)", () => {
    const template = shop("beta");
    const deployments = Object.values(template.findResources("Custom::CDKBucketDeployment")).map((r) => r.Properties);
    const models = deployments.find((d) => d.DestinationBucketKeyPrefix === "models/");
    expect(models.Prune).toBe(false);
    expect(models.SystemMetadata).toEqual({
      "content-type": "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
    });
  });

  it("compresses the engine without changing it", () => {
    shop("beta");
    const original = fs.readFileSync(path.join(webDist, "mediapipe", "1.2.3", "vision_wasm_internal.wasm"));
    const compressed = fs.readFileSync(path.join(buildDir, "engine", "1.2.3", "vision_wasm_internal.wasm"));
    expect(compressed.length).toBeLessThan(original.length / 10);
    expect(gunzipSync(compressed).equals(original)).toBe(true);
  });
});

describe("GithubDeployStack", () => {
  it("trusts only this repo's GitHub environment for the stage", () => {
    const app = new App();
    const template = Template.fromStack(
      new GithubDeployStack(app, "GithubDeploy", { env, stage: STAGES.prod, repo: "owner/repo" }),
    );
    template.hasResourceProperties("AWS::IAM::OIDCProvider", {
      Url: "https://token.actions.githubusercontent.com",
      ClientIdList: ["sts.amazonaws.com"],
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "github-deploy",
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Condition: {
              StringEquals: {
                "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                "token.actions.githubusercontent.com:sub": "repo:owner/repo:environment:prod",
              },
            },
          }),
        ],
      },
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: [{ Action: "sts:AssumeRole", Effect: "Allow", Resource: "arn:aws:iam::111111111111:role/cdk-*" }],
      },
    });
  });
});

describe("missing bundles", () => {
  it("says which build to run", () => {
    const app = new App();
    expect(() => new ShopStack(app, "Shop-beta", { env, stage: STAGES.beta, apiBundle: "/nope/api", webDist })).toThrow(
      "npm run build:api",
    );
  });
});

describe("stageFrom", () => {
  it("rejects a missing stage with the fix", () => {
    expect(() => stageFrom(undefined)).toThrow("-c stage=beta");
  });
});

describe("custom domain", () => {
  const site = { name: "shop.example", hostedZoneId: "Z0123456789ABC" };

  function withDomain() {
    const app = new App();
    const certs = new CertificateStack(app, "ShopCertificate-prod", {
      env: { account: env.account, region: "us-east-1" },
      domain: site,
    });
    const stack = new ShopStack(app, "Shop-prod", {
      env,
      stage: STAGES.prod,
      apiBundle,
      webDist,
      buildDir,
      domain: { site, certificate: certs.certificate },
    });
    return { certs: Template.fromStack(certs), shop: Template.fromStack(stack) };
  }

  it("gets a DNS-validated certificate for the domain and www in us-east-1", () => {
    withDomain().certs.hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "shop.example",
      SubjectAlternativeNames: ["www.shop.example"],
      ValidationMethod: "DNS",
      DomainValidationOptions: Match.arrayWith([{ DomainName: "shop.example", HostedZoneId: "Z0123456789ABC" }]),
    });
  });

  it("serves the site at the domain and www, and points both at it", () => {
    const { shop: template } = withDomain();
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        Aliases: ["shop.example", "www.shop.example"],
        ViewerCertificate: Match.objectLike({ SslSupportMethod: "sni-only" }),
      }),
    });
    for (const type of ["A", "AAAA"]) {
      for (const name of ["shop.example.", "www.shop.example."]) {
        template.hasResourceProperties("AWS::Route53::RecordSet", {
          Name: name,
          Type: type,
          HostedZoneId: "Z0123456789ABC",
        });
      }
    }
    template.hasOutput("SiteUrl", { Value: "https://shop.example" });
  });

  it("is optional: without it the site has no aliases or records", () => {
    const template = shop("prod");
    template.resourceCountIs("AWS::Route53::RecordSet", 0);
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({ Aliases: Match.absent() }),
    });
  });

  it("needs a bare domain and its hosted zone", () => {
    expect(domainFrom(undefined, undefined)).toBeUndefined();
    expect(domainFrom("shop.example", "Z0123456789ABC")).toEqual(site);
    expect(() => domainFrom("shop.example", undefined)).toThrow(/hostedZoneId=Z/);
    expect(() => domainFrom("https://shop.example", "Z0123456789ABC")).toThrow(/bare domain/);
  });
});

describe("GithubDeployStack with GitHub's immutable subject", () => {
  it("trusts the owner and repository IDs, so a recreated repo with the same name can't deploy", () => {
    const app = new App();
    const template = Template.fromStack(
      new GithubDeployStack(app, "GithubDeploy", {
        env,
        stage: STAGES.prod,
        repo: "owner@123/repo@456",
      }),
    );
    template.hasResourceProperties("AWS::IAM::Role", {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Condition: {
              StringEquals: Match.objectLike({
                "token.actions.githubusercontent.com:sub": "repo:owner@123/repo@456:environment:prod",
              }),
            },
          }),
        ],
      },
    });
  });
});
