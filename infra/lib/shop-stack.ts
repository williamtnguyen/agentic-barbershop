import * as fs from "node:fs";
import * as path from "node:path";
import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import type * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as route53Targets from "aws-cdk-lib/aws-route53-targets";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import type { Construct } from "constructs";
import { hostedZone, type SiteDomain } from "./domain";
import { compressEngine } from "./engine";
import { SETTINGS_PARAMETER_PATH, type StageConfig } from "./stages";

export interface ShopStackProps extends StackProps {
  readonly stage: StageConfig;
  /** Directory with the agent service's Lambda bundle (scripts/bundle-api.sh). */
  readonly apiBundle: string;
  /** Directory with the built web app (apps/web/dist). */
  readonly webDist: string;
  /** Where to stage generated files, such as the compressed engine. Defaults next to webDist. */
  readonly buildDir?: string;
  /** The shop's own domain and its certificate (CertificateStack). Without it the site
   * is served at its CloudFront address only. */
  readonly domain?: { readonly site: SiteDomain; readonly certificate: acm.ICertificate };
  /** Where alarms email (AWS sends a confirmation link first). Without it they still pause
   * AI features but tell no one. */
  readonly alertEmail?: string;
}

/**
 * AI calls (chat turns, reply suggestions, photo reads) that trip the pause, well above a
 * one-chair shop's real use. Each costs a few cents of model time, so the day's cap bounds
 * a runaway bill to tens of dollars.
 */
export const MODEL_CALL_LIMITS = { perHour: 200, perDay: 1000 };

/**
 * One environment of the shop: the agent service on Lambda behind an HTTP API, and the
 * web app on S3 behind CloudFront, which also routes /api/* to the API so the browser
 * talks to a single origin.
 */
/** CloudFront Function (viewer request): /admin, /chat or /consult -> /index.html. */
export const APP_PAGES_CODE = `function handler(event) {
  var request = event.request;
  var last = request.uri.split("/").pop();
  if (last.indexOf(".") === -1) {
    request.uri = "/index.html";
  }
  return request;
}`;

export class ShopStack extends Stack {
  constructor(scope: Construct, id: string, props: ShopStackProps) {
    // The certificate lives in us-east-1 (CloudFront's rule), so this stack reads it across regions.
    super(scope, id, { ...props, crossRegionReferences: props.domain !== undefined });
    const { stage, domain } = props;

    // --- Agent service -------------------------------------------------------------
    const logGroup = new logs.LogGroup(this, "ApiLogs", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    for (const [dir, how] of [
      [props.apiBundle, "npm run build:api"],
      [props.webDist, "npm run build:web"],
    ]) {
      if (!fs.existsSync(dir)) throw new Error(`${dir} doesn't exist yet. Run \`${how}\` in infra first.`);
    }

    const fn = new lambda.Function(this, "Api", {
      runtime: lambda.Runtime.PYTHON_3_13,
      architecture: lambda.Architecture.ARM_64,
      code: lambda.Code.fromAsset(path.resolve(props.apiBundle)),
      handler: "agent_service.aws_lambda.handler",
      memorySize: 1024,
      // API Gateway gives up at 30 seconds, so finish (or fail) just before it.
      timeout: Duration.seconds(29),
      logGroup,
      environment: {
        SETTINGS_PARAMETER_PATH,
        SQUARE_MODE: "live",
        SQUARE_ENVIRONMENT: stage.squareEnvironment,
        MODEL_PROVIDER: "bedrock",
        // Texts clients about their bookings once SMS_ORIGINATION_IDENTITY is set.
        TEXTING_MODE: "aws",
      },
    });

    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParametersByPath"],
        resources: [
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: SETTINGS_PARAMETER_PATH.slice(1) }),
        ],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [
          // Cross-region and global inference profiles route to models in any region.
          "arn:aws:bedrock:*::foundation-model/anthropic.*",
          `arn:aws:bedrock:*:${this.account}:inference-profile/*`,
        ],
      }),
    );

    // --- Texts --------------------------------------------------------------------------
    // The shop's number lives in AWS End User Messaging SMS. It's requested and registered
    // in the console (docs/TEXTING.md), then named in Parameter Store
    // (SMS_ORIGINATION_IDENTITY); until then texting stays off. The API texts booking
    // confirmations; replies to the number arrive on this topic and a small function
    // forwards them to the owner's phone; another sends the day-before reminders.
    const inboundTexts = new sns.Topic(this, "InboundTexts", { displayName: "Texts to the shop number" });
    inboundTexts.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("sms-voice.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [inboundTexts.topicArn],
      }),
    );

    /** A small function from the same code that reads settings and texts. */
    const textsWorker = (id: string, handler: string, timeout: Duration) => {
      const worker = new lambda.Function(this, id, {
        runtime: lambda.Runtime.PYTHON_3_13,
        architecture: lambda.Architecture.ARM_64,
        code: lambda.Code.fromAsset(path.resolve(props.apiBundle)),
        handler,
        memorySize: 256,
        timeout,
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          retention: logs.RetentionDays.TWO_WEEKS,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
        environment: {
          SETTINGS_PARAMETER_PATH,
          SQUARE_MODE: "live",
          SQUARE_ENVIRONMENT: stage.squareEnvironment,
          TEXTING_MODE: "aws",
          // Tells the shared entry module not to build the web API on cold start.
          LAMBDA_ROLE: "texts",
        },
      });
      worker.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParametersByPath"],
          resources: [
            this.formatArn({ service: "ssm", resource: "parameter", resourceName: SETTINGS_PARAMETER_PATH.slice(1) }),
          ],
        }),
      );
      return worker;
    };

    const textsFn = textsWorker("Texts", "agent_service.aws_lambda.inbound_text_handler", Duration.seconds(30));
    inboundTexts.addSubscription(new subscriptions.LambdaSubscription(textsFn));

    // Hourly; the function sends only at REMINDER_HOUR in the shop's time zone, so the
    // time zone and hour live in settings, and daylight saving takes care of itself.
    const remindersFn = textsWorker("Reminders", "agent_service.aws_lambda.reminder_handler", Duration.minutes(2));
    new events.Rule(this, "HourlyReminders", {
      schedule: events.Schedule.cron({ minute: "0" }),
      targets: [new targets.LambdaFunction(remindersFn, { retryAttempts: 2 })],
    });

    // Every five minutes, a ping that keeps one API server loaded, so most visitors don't
    // wait for a cold start (loading the app and its settings takes a few seconds). The
    // handler answers it at once (aws_lambda.is_warm_ping): about 9,000 tiny calls a
    // month, inside Lambda's free tier. Unlike provisioned concurrency it keeps one server
    // warm, not a promise of one, which is plenty for a solo shop.
    new events.Rule(this, "KeepWarm", {
      schedule: events.Schedule.rate(Duration.minutes(5)),
      targets: [
        new targets.LambdaFunction(fn, { event: events.RuleTargetInput.fromObject({ warm: true }), retryAttempts: 0 }),
      ],
    });

    // --- Saved data ---------------------------------------------------------------------
    // Small files the app keeps for itself, such as the leaderboard's counts for months
    // that have settled (leaderboard.py). Private; Square stays the record, so any file
    // here can be rebuilt from it. Kept if the stack is deleted.
    const data = new s3.Bucket(this, "Data", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      // The admin page sends style videos straight here, on short-lived signed links
      // (style_photos.py): too big to pass through the API. A link allows one PUT to one
      // key; this only lets a browser on another origin make it.
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT],
          allowedOrigins: ["*"],
          allowedHeaders: ["content-type", "cache-control"],
          maxAge: 3600,
        },
      ],
    });

    // Daily, in the small hours: saves the counts for any month that has settled. The admin
    // page's rebuild runs it too. Ten minutes covers a first count of years of bookings.
    const leaderboardFn = textsWorker(
      "Leaderboard",
      "agent_service.aws_lambda.leaderboard_handler",
      Duration.minutes(10),
    );
    leaderboardFn.addEnvironment("DATA_BUCKET", data.bucketName);
    new events.Rule(this, "DailyLeaderboard", {
      schedule: events.Schedule.cron({ minute: "17", hour: "11" }), // about 3 AM Pacific
      targets: [new targets.LambdaFunction(leaderboardFn, { retryAttempts: 2 })],
    });
    data.grantReadWrite(leaderboardFn);
    data.grantRead(fn);
    // The owner's style photos (style_photos.py): the pictures, and the list of them.
    data.grantReadWrite(fn, "style-photos/*");
    data.grantReadWrite(fn, "styles/*");
    // Cuts the owner adds by hand (leaderboard.py): the one leaderboard file the API writes.
    data.grantReadWrite(fn, "leaderboard/added.json");
    // The Instagram connection (instagram.py), saved when the owner connects.
    data.grantReadWrite(fn, "instagram/*");
    // The hash of the owner's assistant's payments API key (payments_api.py).
    data.grantReadWrite(fn, "payments-api/*");
    fn.addEnvironment("DATA_BUCKET", data.bucketName);
    fn.addEnvironment("LEADERBOARD_JOB_FUNCTION", leaderboardFn.functionName);
    leaderboardFn.grantInvoke(fn);

    const sendTexts = new iam.PolicyStatement({
      actions: ["sms-voice:SendTextMessage"],
      // Only this account's numbers, pools, configuration sets and opt-out lists.
      resources: [this.formatArn({ service: "sms-voice", resource: "*" })],
    });
    for (const texting of [fn, textsFn, remindersFn]) texting.addToRolePolicy(sendTexts);

    // --- Guardrails ---------------------------------------------------------------------
    // Alarms email the owner. The usage ones also pause AI features: the app counts each
    // model call as Shop/ModelCalls (usage.py), and past a limit a small function sets
    // AI_PAUSED and reloads the API, so chat and photo reads answer "paused" while booking
    // keeps working. Turning AI back on is the owner's call (docs/AWS.md).
    const alerts = new sns.Topic(this, "Alerts", { displayName: "Shop alerts" });
    if (props.alertEmail) alerts.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
    const email = new cwActions.SnsAction(alerts);

    const pauseAi = textsWorker("PauseAi", "agent_service.aws_lambda.pause_ai_handler", Duration.seconds(30));
    pauseAi.addEnvironment("API_FUNCTION_NAME", fn.functionName);
    pauseAi.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:PutParameter"],
        resources: [
          this.formatArn({
            service: "ssm",
            resource: "parameter",
            resourceName: `${SETTINGS_PARAMETER_PATH.slice(1)}/AI_PAUSED`,
          }),
        ],
      }),
    );
    pauseAi.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["lambda:UpdateFunctionConfiguration"], resources: [fn.functionArn] }),
    );

    const alarm = (id: string, description: string, metric: cloudwatch.IMetric, threshold: number) =>
      new cloudwatch.Alarm(this, id, {
        alarmName: `${this.stackName}-${id}`,
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    const modelCalls = (period: Duration) =>
      new cloudwatch.Metric({ namespace: "Shop", metricName: "ModelCalls", statistic: "Sum", period });

    for (const [id, period, limit, span] of [
      ["ModelCallsPerHour", Duration.hours(1), MODEL_CALL_LIMITS.perHour, "an hour"],
      ["ModelCallsPerDay", Duration.days(1), MODEL_CALL_LIMITS.perDay, "a day"],
    ] as const) {
      alarm(
        id,
        `${limit}+ AI calls in ${span}: chat, suggestions and photo reads are now paused. ` +
          "Booking still works. To turn AI back on, delete the AI_PAUSED parameter and reload (docs/AWS.md).",
        modelCalls(period),
        limit,
      ).addAlarmAction(email, new cwActions.LambdaAction(pauseAi, { useUniquePermissionId: true }));
    }
    alarm(
      "ApiCrashes",
      "The API crashed or timed out 5+ times in 5 minutes. Check its logs (docs/AWS.md).",
      fn.metricErrors({ period: Duration.minutes(5), statistic: "Sum" }),
      5,
    ).addAlarmAction(email);
    alarm(
      "RemindersFailed",
      "The reminders run failed, so some day-before or payment reminders may not have gone out.",
      remindersFn.metricErrors({ period: Duration.hours(1), statistic: "Sum" }),
      1,
    ).addAlarmAction(email);
    alarm(
      "LeaderboardFailed",
      "Saving the leaderboard's counts failed; the board shows recent months until it works again.",
      leaderboardFn.metricErrors({ period: Duration.days(1), statistic: "Sum" }),
      1,
    ).addAlarmAction(email);
    alarm(
      "ReplyForwardingFailed",
      "Forwarding a client's text to your phone failed. Check the shop number's texts in the console.",
      textsFn.metricErrors({ period: Duration.hours(1), statistic: "Sum" }),
      1,
    ).addAlarmAction(email);

    const api = new HttpApi(this, "HttpApi", { createDefaultStage: false });
    api.addStage("Stage", {
      stageName: "$default",
      autoDeploy: true,
      // Every chat turn costs model time; cap traffic well above one shop's needs.
      throttle: { rateLimit: 5, burstLimit: 10 },
    });
    api.addRoutes({
      path: "/api/{proxy+}",
      methods: [HttpMethod.ANY],
      integration: new HttpLambdaIntegration("ApiIntegration", fn),
    });

    // --- Web app ---------------------------------------------------------------------
    const site = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      // Built from the repo on every deploy, so nothing here needs keeping.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // The app's pages are plain paths (/admin, /chat): a path whose last part has no file
    // extension gets the app, which reads the path. Files and /api are untouched.
    const appPages = new cloudfront.Function(this, "AppPages", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: "Serve the web app for its page paths",
      code: cloudfront.FunctionCode.fromInline(APP_PAGES_CODE),
    });

    const apiDomain = Fn.select(2, Fn.split("/", api.apiEndpoint));
    const distribution = new cloudfront.Distribution(this, "Cdn", {
      comment: `agentic-barbershop ${stage.name}`,
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      ...(domain && {
        domainNames: [domain.site.name, `www.${domain.site.name}`],
        certificate: domain.certificate,
      }),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [{ function: appPages, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        // The owner's style photos, straight from the data bucket and cached at the edge.
        // Only this path reaches the bucket, so nothing else in it can be read this way.
        "/style-photos/*": {
          origin: origins.S3BucketOrigin.withOriginAccessControl(data),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        },
        "/api/*": {
          origin: new origins.HttpOrigin(apiDomain),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
      // No error-page rewrites: they would also replace the API's own 404 and 403 replies.
      // Page paths are handled by the AppPages function instead.
    });

    new s3deploy.BucketDeployment(this, "SiteFiles", {
      sources: [s3deploy.Source.asset(path.resolve(props.webDist))],
      destinationBucket: site,
      // The face-tracking engine is uploaded pre-compressed below, and its models with a year
      // of caching; excluded paths are also left alone when this deployment prunes old files.
      exclude: ["mediapipe/*.wasm", "models/*"],
      distribution,
      distributionPaths: ["/*"],
    });

    const engineDir = path.join(props.buildDir ?? path.join(path.resolve(props.webDist), "..", ".engine"), "engine");
    if (compressEngine(path.resolve(props.webDist), engineDir)) {
      new s3deploy.BucketDeployment(this, "FaceTrackingEngine", {
        sources: [s3deploy.Source.asset(engineDir)],
        destinationBucket: site,
        destinationKeyPrefix: "mediapipe/",
        contentType: "application/wasm",
        contentEncoding: "gzip",
        // The path has the MediaPipe version in it, so a new version is a new file.
        cacheControl: [s3deploy.CacheControl.fromString("public, max-age=31536000, immutable")],
        // Old versions stay until the bucket is cleaned; the site files must not be pruned.
        prune: false,
      });
    }

    // Face tracking's models, when the build could fetch them (apps/web/face-models.ts). The
    // path has the file's hash in it, so a new model is a new file.
    const modelsDir = path.join(path.resolve(props.webDist), "models");
    if (fs.existsSync(modelsDir)) {
      new s3deploy.BucketDeployment(this, "FaceTrackingModels", {
        sources: [s3deploy.Source.asset(modelsDir)],
        destinationBucket: site,
        destinationKeyPrefix: "models/",
        contentType: "application/octet-stream",
        cacheControl: [s3deploy.CacheControl.fromString("public, max-age=31536000, immutable")],
        prune: false,
      });
    }

    if (domain) {
      // The domain and www both point at the site, over IPv4 and IPv6.
      const zone = hostedZone(this, domain.site);
      const target = route53.RecordTarget.fromAlias(new route53Targets.CloudFrontTarget(distribution));
      for (const [id, recordName] of [
        ["Apex", domain.site.name],
        ["Www", `www.${domain.site.name}`],
      ]) {
        new route53.ARecord(this, `${id}A`, { zone, recordName, target });
        new route53.AaaaRecord(this, `${id}Aaaa`, { zone, recordName, target });
      }
    }

    new CfnOutput(this, "SiteUrl", {
      value: domain ? `https://${domain.site.name}` : `https://${distribution.distributionDomainName}`,
    });
    new CfnOutput(this, "ApiUrl", { value: `${api.apiEndpoint}/api` });
    new CfnOutput(this, "InboundTextsTopic", {
      value: inboundTexts.topicArn,
      description: "Choose this topic for two-way texts on the shop's number (docs/TEXTING.md)",
    });
  }
}
