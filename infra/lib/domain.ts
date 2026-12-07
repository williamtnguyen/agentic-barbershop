import { Stack, type StackProps } from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as route53 from "aws-cdk-lib/aws-route53";
import type { Construct } from "constructs";

/** The shop's own domain, from `-c domain=<name> -c hostedZoneId=<id>`. */
export interface SiteDomain {
  /** The bare domain, such as example.com. www.<name> is served too. */
  readonly name: string;
  /** The Route 53 hosted zone for it, in the same account. */
  readonly hostedZoneId: string;
}

/** Reads the domain from CDK context; neither set means the CloudFront address only. */
export function domainFrom(name: unknown, hostedZoneId: unknown): SiteDomain | undefined {
  if (!name && !hostedZoneId) return undefined;
  if (typeof name !== "string" || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) {
    throw new Error("Pass the bare domain, lower case: -c domain=example.com");
  }
  if (typeof hostedZoneId !== "string" || !/^Z[A-Z0-9]+$/.test(hostedZoneId)) {
    throw new Error(
      "Pass the domain's Route 53 hosted zone too: -c hostedZoneId=Z... (Route 53 → Hosted zones → Hosted zone ID)",
    );
  }
  return { name, hostedZoneId };
}

export function hostedZone(scope: Construct, domain: SiteDomain): route53.IHostedZone {
  return route53.HostedZone.fromHostedZoneAttributes(scope, "Zone", {
    hostedZoneId: domain.hostedZoneId,
    zoneName: domain.name,
  });
}

export interface CertificateStackProps extends StackProps {
  readonly domain: SiteDomain;
}

/**
 * The HTTPS certificate for the shop's domain and its www. CloudFront only takes
 * certificates from us-east-1, so this small stack lives there and the shop stack
 * (in its own region) references it. Validated by DNS records in the hosted zone, so it
 * issues and renews by itself.
 */
export class CertificateStack extends Stack {
  readonly certificate: acm.ICertificate;

  constructor(scope: Construct, id: string, props: CertificateStackProps) {
    super(scope, id, { ...props, crossRegionReferences: true });
    const { domain } = props;
    this.certificate = new acm.Certificate(this, "Certificate", {
      domainName: domain.name,
      subjectAlternativeNames: [`www.${domain.name}`],
      validation: acm.CertificateValidation.fromDns(hostedZone(this, domain)),
    });
  }
}
